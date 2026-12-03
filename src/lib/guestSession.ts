export const GUEST_MESSAGE_LIMIT = 20;

const GUEST_ID_STORAGE_KEY = 'flux_guest_id';
const GUEST_USED_STORAGE_KEY = 'flux_guest_used_count';
const GUEST_ID_VALID_REGEX = /^[A-Za-z0-9_-]{8,64}$/;

export interface GuestUsageState {
  used: number;
  limit: number;
  remaining: number;
  locked: boolean;
}

export function buildGuestUsageState(usedRaw: number, limitRaw = GUEST_MESSAGE_LIMIT): GuestUsageState {
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.floor(limitRaw) : GUEST_MESSAGE_LIMIT;
  const used = Math.max(0, Math.min(limit, Number.isFinite(usedRaw) ? Math.floor(usedRaw) : 0));
  const remaining = Math.max(0, limit - used);
  return {
    used,
    limit,
    remaining,
    locked: used >= limit,
  };
}

function generateRandomGuestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `g_${crypto.randomUUID().replace(/-/g, '')}`;
  }
  const randomPart = Math.random().toString(36).slice(2, 12);
  const timePart = Date.now().toString(36);
  return `g_${timePart}_${randomPart}`;
}

/**
 * Returns a persistent anonymous guest identifier stored ONLY under `flux_guest_id`.
 * Never stores chat messages, threads, or profile data.
 */
export function getOrCreateGuestId(): string {
  if (typeof window === 'undefined') {
    return generateRandomGuestId();
  }
  try {
    const existing = window.localStorage.getItem(GUEST_ID_STORAGE_KEY)?.trim() ?? '';
    if (GUEST_ID_VALID_REGEX.test(existing)) {
      return existing;
    }
    const fresh = generateRandomGuestId();
    window.localStorage.setItem(GUEST_ID_STORAGE_KEY, fresh);
    return fresh;
  } catch {
    return generateRandomGuestId();
  }
}

export function readLocalGuestUsedCount(): number {
  if (typeof window === 'undefined') {
    return 0;
  }
  try {
    const raw = window.localStorage.getItem(GUEST_USED_STORAGE_KEY);
    if (!raw) return 0;
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed < 0) return 0;
    return Math.min(GUEST_MESSAGE_LIMIT, parsed);
  } catch {
    return 0;
  }
}

export function writeLocalGuestUsedCount(used: number): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    const clamped = Math.max(0, Math.min(GUEST_MESSAGE_LIMIT, Math.floor(used)));
    window.localStorage.setItem(GUEST_USED_STORAGE_KEY, String(clamped));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function getInitialGuestUsageState(): GuestUsageState {
  return buildGuestUsageState(readLocalGuestUsedCount(), GUEST_MESSAGE_LIMIT);
}

/**
 * Syncs the ephemeral guest quota counter with GET /api/guest/status.
 * Takes the maximum of server and local counters so refreshing wipes chat history
 * without letting guests bypass the 20-message lockout.
 */
export async function fetchGuestStatus(guestId?: string): Promise<GuestUsageState> {
  const localUsed = readLocalGuestUsedCount();
  const resolvedGuestId = guestId ?? getOrCreateGuestId();

  try {
    const res = await fetch('/api/guest/status', {
      method: 'GET',
      cache: 'no-store',
      headers: {
        'X-Guest-Id': resolvedGuestId,
      },
    });
    if (!res.ok) {
      return buildGuestUsageState(localUsed, GUEST_MESSAGE_LIMIT);
    }
    const data = (await res.json()) as Partial<GuestUsageState>;
    const serverUsed = typeof data.used === 'number' ? data.used : 0;
    const serverLimit = typeof data.limit === 'number' ? data.limit : GUEST_MESSAGE_LIMIT;
    const effectiveUsed = Math.max(localUsed, serverUsed);
    const merged = buildGuestUsageState(effectiveUsed, serverLimit);
    writeLocalGuestUsedCount(merged.used);
    return merged;
  } catch {
    return buildGuestUsageState(localUsed, GUEST_MESSAGE_LIMIT);
  }
}
