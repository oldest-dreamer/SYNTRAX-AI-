import type { Request } from 'express';
import { extractClientIp } from '../middleware/rateLimit';

export const GUEST_MESSAGE_LIMIT = 20;

const GUEST_ID_REGEX = /^[A-Za-z0-9_-]{8,64}$/;
const MAX_GUEST_QUOTA_ENTRIES = 25_000;
const GUEST_ENTRY_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export interface GuestQuotaStatus {
  used: number;
  limit: number;
  remaining: number;
  locked: boolean;
}

interface GuestQuotaEntry {
  used: number;
  updatedAt: number;
}

const guestQuotaStore = new Map<string, GuestQuotaEntry>();

function pruneGuestQuotaStoreIfNeeded(now: number): void {
  if (guestQuotaStore.size < MAX_GUEST_QUOTA_ENTRIES) {
    return;
  }

  for (const [key, entry] of guestQuotaStore.entries()) {
    if (now - entry.updatedAt > GUEST_ENTRY_TTL_MS && entry.used < GUEST_MESSAGE_LIMIT) {
      guestQuotaStore.delete(key);
    }
  }

  if (guestQuotaStore.size >= MAX_GUEST_QUOTA_ENTRIES) {
    // Evict oldest unlocked entries first so locked guests remain locked
    const entries = Array.from(guestQuotaStore.entries()).sort(
      (a, b) => a[1].updatedAt - b[1].updatedAt
    );
    const targetDeleteCount = Math.ceil(MAX_GUEST_QUOTA_ENTRIES * 0.2);
    let deleted = 0;
    for (const [key, entry] of entries) {
      if (deleted >= targetDeleteCount) break;
      if (entry.used < GUEST_MESSAGE_LIMIT) {
        guestQuotaStore.delete(key);
        deleted++;
      }
    }
    if (deleted < targetDeleteCount) {
      for (const [key] of entries) {
        if (deleted >= targetDeleteCount) break;
        if (guestQuotaStore.delete(key)) {
          deleted++;
        }
      }
    }
  }
}

/**
 * Validates the optional X-Guest-Id header strictly so malformed or abusive header
 * payloads cannot pollute memory keys.
 */
export function extractGuestId(req: Request): string | null {
  const raw = req.header('x-guest-id');
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!GUEST_ID_REGEX.test(trimmed)) {
    return null;
  }
  return trimmed;
}

/**
 * Resolves the guest usage key from (clientIP + optional X-Guest-Id header).
 * Relies on Express `trust proxy` = 1 so Cloud Run's real visitor IP is used.
 */
export function resolveGuestQuotaKey(req: Request): string {
  const clientIp = extractClientIp(req);
  const guestId = extractGuestId(req);
  if (guestId) {
    return `guest:${clientIp}::${guestId}`;
  }
  return `guest-ip:${clientIp}`;
}

function buildStatus(usedRaw: number): GuestQuotaStatus {
  const used = Math.max(0, Math.min(GUEST_MESSAGE_LIMIT, Math.floor(usedRaw)));
  const remaining = Math.max(0, GUEST_MESSAGE_LIMIT - used);
  return {
    used,
    limit: GUEST_MESSAGE_LIMIT,
    remaining,
    locked: used >= GUEST_MESSAGE_LIMIT,
  };
}

export function getGuestQuotaStatus(req: Request): GuestQuotaStatus {
  const key = resolveGuestQuotaKey(req);
  const entry = guestQuotaStore.get(key);
  return buildStatus(entry?.used ?? 0);
}

/**
 * Atomically checks and reserves 1 guest message slot up to the hard limit of 20.
 */
export function reserveGuestMessageQuota(req: Request): {
  allowed: boolean;
  key: string;
  status: GuestQuotaStatus;
} {
  const now = Date.now();
  pruneGuestQuotaStoreIfNeeded(now);

  const key = resolveGuestQuotaKey(req);
  const existing = guestQuotaStore.get(key);
  const currentUsed = existing?.used ?? 0;

  if (currentUsed >= GUEST_MESSAGE_LIMIT) {
    if (existing) {
      existing.updatedAt = now;
    }
    return {
      allowed: false,
      key,
      status: buildStatus(GUEST_MESSAGE_LIMIT),
    };
  }

  const nextUsed = currentUsed + 1;
  guestQuotaStore.set(key, {
    used: nextUsed,
    updatedAt: now,
  });

  return {
    allowed: true,
    key,
    status: buildStatus(nextUsed),
  };
}

/**
 * Refunds 1 reserved guest message slot if a request fails before any tokens stream.
 */
export function releaseGuestMessageQuota(key: string): GuestQuotaStatus {
  const existing = guestQuotaStore.get(key);
  if (!existing || existing.used <= 0) {
    return buildStatus(0);
  }
  existing.used = Math.max(0, existing.used - 1);
  existing.updatedAt = Date.now();
  return buildStatus(existing.used);
}
