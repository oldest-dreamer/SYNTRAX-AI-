import type { NextFunction, Request, Response } from 'express';
import { isVerifiedAdmin } from '../tierService.ts';
import type { AuthenticatedRequest } from './auth.ts';

export const BURST_RATE_LIMIT_CODE = 'BURST_RATE_LIMIT';
export const BURST_RATE_LIMIT_MESSAGE =
  "You're sending messages a bit too fast. Please wait a few seconds and try again.";

const WINDOW_MS = 60_000;
const PRUNE_INTERVAL_MS = 5 * 60_000;
const STALE_STREAM_LOCK_MS = 5 * 60_000;
const MAX_TRACKED_KEYS = 10_000;

interface BurstLimiterOptions {
  bucket: string;
  freeMaxRequests: number;
  adminMaxRequests: number;
  windowMs?: number;
  /** When true, limits non-Admin callers to 1 active in-flight stream/request at a time. */
  enforceSingleActiveStreamForFree?: boolean;
}

interface ActiveStreamRecord {
  count: number;
  startedAt: number;
}

const windowStore = new Map<string, number[]>();
const activeStreamsByKey = new Map<string, ActiveStreamRecord>();

function normalizeIp(raw: string): string {
  const cleaned = raw.trim().replace(/^::ffff:/i, '').slice(0, 64);
  return cleaned || 'unknown';
}

export function extractClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim().length > 0) {
    const first = forwarded.split(',')[0] ?? '';
    const norm = normalizeIp(first);
    if (norm !== 'unknown') {
      return norm;
    }
  } else if (Array.isArray(forwarded) && forwarded.length > 0) {
    const first = String(forwarded[0] ?? '').split(',')[0] ?? '';
    const norm = normalizeIp(first);
    if (norm !== 'unknown') {
      return norm;
    }
  }

  if (typeof req.ip === 'string' && req.ip.trim().length > 0) {
    return normalizeIp(req.ip);
  }
  if (typeof req.socket?.remoteAddress === 'string' && req.socket.remoteAddress.trim().length > 0) {
    return normalizeIp(req.socket.remoteAddress);
  }
  return 'unknown';
}

export function resolveRateLimitIdentity(req: AuthenticatedRequest): {
  subjectKey: string;
  isAdmin: boolean;
} {
  const authUser = req.authUser;
  const isAdmin = isVerifiedAdmin(authUser);
  if (authUser?.uid) {
    return {
      subjectKey: `uid:${authUser.uid}`,
      isAdmin,
    };
  }
  return {
    subjectKey: `ip:${extractClientIp(req)}`,
    isAdmin: false,
  };
}

export function pruneStaleRateLimitEntries(now = Date.now(), windowMs = WINDOW_MS): void {
  const cutoff = now - windowMs;
  for (const [key, timestamps] of windowStore.entries()) {
    const fresh = timestamps.filter((ts) => ts > cutoff);
    if (fresh.length === 0) {
      windowStore.delete(key);
    } else if (fresh.length !== timestamps.length) {
      windowStore.set(key, fresh);
    }
  }

  for (const [key, rec] of activeStreamsByKey.entries()) {
    if (rec.count <= 0 || now - rec.startedAt > STALE_STREAM_LOCK_MS) {
      activeStreamsByKey.delete(key);
    }
  }
}

// Periodically prune stale in-memory entries every 5 minutes so memory stays flat
const pruneTimer = setInterval(() => {
  pruneStaleRateLimitEntries();
}, PRUNE_INTERVAL_MS);
pruneTimer.unref?.();

/** Helper strictly for automated tests. */
export function resetRateLimitStores(): void {
  windowStore.clear();
  activeStreamsByKey.clear();
}

export function createBurstRateLimiter(options: BurstLimiterOptions) {
  const windowMs = options.windowMs ?? WINDOW_MS;

  return function burstRateLimitMiddleware(
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction
  ): void {
    const now = Date.now();
    if (windowStore.size > MAX_TRACKED_KEYS) {
      pruneStaleRateLimitEntries(now, windowMs);
    }

    const { subjectKey, isAdmin } = resolveRateLimitIdentity(req);
    const bucketKey = `${options.bucket}:${subjectKey}`;
    const maxRequests = isAdmin ? options.adminMaxRequests : options.freeMaxRequests;

    // 1. Prevent concurrent active streams for Free / Guest users on chat endpoints
    if (options.enforceSingleActiveStreamForFree && !isAdmin) {
      const active = activeStreamsByKey.get(bucketKey);
      if (active && active.count >= 1 && now - active.startedAt < STALE_STREAM_LOCK_MS) {
        const retryAfterSec = 4;
        res.setHeader('Retry-After', String(retryAfterSec));
        res.status(429).json({
          error: BURST_RATE_LIMIT_MESSAGE,
          message: BURST_RATE_LIMIT_MESSAGE,
          code: BURST_RATE_LIMIT_CODE,
          retryAfterSec,
        });
        return;
      }
    }

    // 2. Sliding-window per-minute burst check
    const cutoff = now - windowMs;
    const existing = windowStore.get(bucketKey) ?? [];
    const recent = existing.filter((ts) => ts > cutoff);

    if (recent.length >= maxRequests) {
      const oldestTs = recent[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldestTs + windowMs - now) / 1000));
      windowStore.set(bucketKey, recent);
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: BURST_RATE_LIMIT_MESSAGE,
        message: BURST_RATE_LIMIT_MESSAGE,
        code: BURST_RATE_LIMIT_CODE,
        retryAfterSec,
      });
      return;
    }

    recent.push(now);
    windowStore.set(bucketKey, recent);

    // 3. Track active in-flight stream for Free / Guest callers and release reliably on finish/close
    if (options.enforceSingleActiveStreamForFree && !isAdmin) {
      const prev = activeStreamsByKey.get(bucketKey);
      const nextCount = prev && now - prev.startedAt < STALE_STREAM_LOCK_MS ? prev.count + 1 : 1;
      activeStreamsByKey.set(bucketKey, { count: nextCount, startedAt: now });

      let released = false;
      const releaseSlot = () => {
        if (released) return;
        released = true;
        const current = activeStreamsByKey.get(bucketKey);
        if (!current) return;
        if (current.count <= 1) {
          activeStreamsByKey.delete(bucketKey);
        } else {
          activeStreamsByKey.set(bucketKey, {
            count: current.count - 1,
            startedAt: current.startedAt,
          });
        }
      };

      res.on('finish', releaseSlot);
      res.on('close', releaseSlot);
    }

    next();
  };
}

/**
 * `/api/chat`:
 * - Free / Guest: max 5 requests per 60 seconds + max 1 concurrent active stream per user.
 * - Admin: generous 30 requests per 60 seconds.
 */
export const chatBurstRateLimit = createBurstRateLimiter({
  bucket: 'chat',
  freeMaxRequests: 5,
  adminMaxRequests: 30,
  windowMs: WINDOW_MS,
  enforceSingleActiveStreamForFree: true,
});

/**
 * `/api/study-suite/generate` & `/api/tools/*`:
 * - Free / Guest: max 8 requests per 60 seconds.
 * - Admin: generous 30 requests per 60 seconds.
 */
export const toolsBurstRateLimit = createBurstRateLimiter({
  bucket: 'tools',
  freeMaxRequests: 8,
  adminMaxRequests: 30,
  windowMs: WINDOW_MS,
  enforceSingleActiveStreamForFree: false,
});
