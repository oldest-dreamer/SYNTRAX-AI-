import {
  TIER_LIMITS,
  type OutputLanguage,
  type TierLimitConfig,
  type UserTier,
} from '../config/settings.ts';
import { getServerSecrets } from './env.ts';
import type { VerifiedAuthUser } from './middleware/auth.ts';

export const ADMIN_GEMINI_MAX_OUTPUT_TOKENS = 8192;
export const ADMIN_OPENAI_MAX_OUTPUT_TOKENS = 8192;
export const FREE_DAILY_MESSAGE_LIMIT = TIER_LIMITS.free.dailyMessageLimit ?? 15;

export interface ResolvedTierState {
  verifiedUid: string;
  isAnonymous: boolean;
  isAdmin: boolean;
  /** True when an Admin is actively previewing Free tier via DEMO_MODE */
  previewOverride: UserTier | null;
  /** Effective tier applied to chat quota, token budget, and model chain */
  tier: UserTier;
  dailyUsed: number;
  dailyLimit: number | null;
  remaining: number | null;
  premiumEnabled: boolean;
  canPreviewTiers: boolean;
  allowHeavyChain: boolean;
  limits: TierLimitConfig;
  resetsAtUtc: string;
}

export interface TierTokenBudget {
  geminiMaxOutputTokens: number;
  openAiMaxOutputTokens: number;
  allowHeavyChain: boolean;
  conciseFreeTier: boolean;
}

/**
 * In-memory atomic daily counter keyed strictly by `${verifiedUid}_${YYYY-MM-DD}` (UTC).
 * Callers are identified exclusively via Firebase Admin verifyIdToken(token),
 * so clearing browser storage or spoofing request payloads cannot reset daily limits.
 */
const dailyUsageByKey = new Map<string, number>();

/**
 * Temporary Free vs. Premium preview overrides permitted strictly for verified Admins
 * when DEMO_MODE === true.
 */
const adminPreviewOverrides = new Map<string, UserTier>();

function getUtcDateKey(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

function getNextUtcMidnightIso(now = new Date()): string {
  const next = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0, 0)
  );
  return next.toISOString();
}

function buildUsageKey(uid: string, dateKey = getUtcDateKey()): string {
  return `${uid}_${dateKey}`;
}

/**
 * Verifies whether the authenticated Firebase caller is a server-configured Admin.
 * Requires verified Google email (email_verified === true) matching ADMIN_EMAILS (case-insensitive).
 */
export function isVerifiedAdmin(authUser: VerifiedAuthUser | undefined): boolean {
  if (!authUser || !authUser.emailVerified || !authUser.email) {
    return false;
  }
  const normalizedEmail = authUser.email.trim().toLowerCase();
  if (!normalizedEmail) {
    return false;
  }
  const { adminEmails } = getServerSecrets();
  return adminEmails.includes(normalizedEmail);
}

export function getDailyUsageCount(uid: string): number {
  return dailyUsageByKey.get(buildUsageKey(uid)) ?? 0;
}

/**
 * Resolves the caller's effective tier, daily usage, and permissions exclusively
 * from the verified Firebase token and server-only environment secrets.
 */
export function resolveUserTierState(authUser: VerifiedAuthUser): ResolvedTierState {
  const secrets = getServerSecrets();
  const admin = isVerifiedAdmin(authUser);
  const canPreviewTiers = admin && secrets.demoMode;
  const previewOverride = canPreviewTiers
    ? (adminPreviewOverrides.get(authUser.uid) ?? null)
    : null;

  // Non-admin users always start on 'free' (and cannot upgrade while PREMIUM_ENABLED !== true).
  // Verified Admins automatically receive full unlimited access unless previewing 'free'.
  let effectiveTier: UserTier = 'free';
  if (admin) {
    effectiveTier = previewOverride ?? 'premium';
  }

  const isUnlimited = effectiveTier === 'premium';
  const dailyUsed = getDailyUsageCount(authUser.uid);
  const dailyLimit = isUnlimited ? null : FREE_DAILY_MESSAGE_LIMIT;
  const remaining =
    dailyLimit === null ? null : Math.max(0, dailyLimit - dailyUsed);

  const limits: TierLimitConfig = isUnlimited
    ? {
        ...TIER_LIMITS.premium,
        maxOutputTokens: {
          en: ADMIN_GEMINI_MAX_OUTPUT_TOKENS,
          bn: ADMIN_GEMINI_MAX_OUTPUT_TOKENS,
        },
      }
    : TIER_LIMITS.free;

  return {
    verifiedUid: authUser.uid,
    isAnonymous: authUser.isAnonymous,
    isAdmin: admin,
    previewOverride,
    tier: effectiveTier,
    dailyUsed,
    dailyLimit,
    remaining,
    premiumEnabled: secrets.premiumEnabled,
    canPreviewTiers,
    allowHeavyChain: isUnlimited,
    limits,
    resetsAtUtc: getNextUtcMidnightIso(),
  };
}

/**
 * Computes exact per-request token limits and model-chain permissions.
 */
export function computeTokenBudget(
  tierState: ResolvedTierState,
  outputLanguage: OutputLanguage
): TierTokenBudget {
  if (tierState.tier === 'premium') {
    return {
      geminiMaxOutputTokens: ADMIN_GEMINI_MAX_OUTPUT_TOKENS,
      openAiMaxOutputTokens: ADMIN_OPENAI_MAX_OUTPUT_TOKENS,
      allowHeavyChain: true,
      conciseFreeTier: false,
    };
  }

  const freeLimit = TIER_LIMITS.free.maxOutputTokens[outputLanguage];
  return {
    geminiMaxOutputTokens: freeLimit,
    openAiMaxOutputTokens: freeLimit,
    allowHeavyChain: false,
    conciseFreeTier: true,
  };
}

/**
 * Atomically checks and reserves one message against the verified caller's daily quota.
 * Unlimited callers (Admins / active Premium) always pass without consuming the Free cap.
 */
export function reserveDailyMessageQuota(authUser: VerifiedAuthUser): {
  allowed: boolean;
  reserved: boolean;
  state: ResolvedTierState;
} {
  const current = resolveUserTierState(authUser);
  if (current.dailyLimit === null) {
    return { allowed: true, reserved: false, state: current };
  }

  if (current.dailyUsed >= current.dailyLimit) {
    return { allowed: false, reserved: false, state: current };
  }

  const key = buildUsageKey(authUser.uid);
  dailyUsageByKey.set(key, current.dailyUsed + 1);
  return {
    allowed: true,
    reserved: true,
    state: resolveUserTierState(authUser),
  };
}

/**
 * Releases a reserved message slot if a chat request failed across all providers
 * before producing any output.
 */
export function releaseDailyMessageQuota(uid: string): void {
  const key = buildUsageKey(uid);
  const current = dailyUsageByKey.get(key) ?? 0;
  if (current > 0) {
    dailyUsageByKey.set(key, current - 1);
  }
}

/**
 * Allows ONLY verified Admins (when DEMO_MODE === true) to temporarily preview
 * Free vs. Premium behavior.
 */
export function setAdminTierPreview(
  authUser: VerifiedAuthUser,
  targetTier: UserTier | 'reset'
): { ok: true; state: ResolvedTierState } | { ok: false; status: number; error: string; message: string } {
  const secrets = getServerSecrets();
  if (!isVerifiedAdmin(authUser)) {
    return {
      ok: false,
      status: 403,
      error: 'Forbidden',
      message: 'Only verified Admins may switch preview tiers.',
    };
  }
  if (!secrets.demoMode) {
    return {
      ok: false,
      status: 403,
      error: 'DemoModeDisabled',
      message: 'Tier preview switching is disabled unless DEMO_MODE=true on the server.',
    };
  }

  if (targetTier === 'reset' || targetTier === 'premium') {
    adminPreviewOverrides.delete(authUser.uid);
  } else {
    adminPreviewOverrides.set(authUser.uid, 'free');
  }

  return { ok: true, state: resolveUserTierState(authUser) };
}
