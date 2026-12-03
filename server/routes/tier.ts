import { Router } from 'express';
import { TIER_LIMITS, type UserTier } from '../../config/settings.ts';
import { requireFirebaseAuth, type AuthenticatedRequest } from '../middleware/auth.ts';
import { resolveUserTierState, setAdminTierPreview } from '../tierService.ts';

export const tierRouter = Router();

/**
 * GET /api/tier
 * Returns server-enforced tier, Admin status, daily quota usage, and feature flags
 * derived exclusively from the verified Firebase ID token and server secrets.
 */
tierRouter.get('/', requireFirebaseAuth, (req: AuthenticatedRequest, res) => {
  const authUser = req.authUser;
  if (!authUser) {
    res.status(401).json({
      error: 'Unauthorized',
      message: 'Verified Firebase user is required.',
    });
    return;
  }

  const state = resolveUserTierState(authUser);

  res.json({
    verifiedUid: state.verifiedUid,
    isAnonymous: state.isAnonymous,
    tier: state.tier,
    isAdmin: state.isAdmin,
    previewOverride: state.previewOverride,
    dailyUsed: state.dailyUsed,
    dailyLimit: state.dailyLimit,
    remaining: state.remaining,
    premiumEnabled: state.premiumEnabled,
    canPreviewTiers: state.canPreviewTiers,
    allowHeavyChain: state.allowHeavyChain,
    resetsAtUtc: state.resetsAtUtc,
    limits: state.limits,
    allTiers: TIER_LIMITS,
  });
});

/**
 * POST /api/tier/demo-switch
 * When DEMO_MODE === "true", allows ONLY verified Admins to temporarily preview
 * the Free vs. Premium experience. Non-admin users are strictly rejected (403).
 */
tierRouter.post('/demo-switch', requireFirebaseAuth, (req: AuthenticatedRequest, res) => {
  const authUser = req.authUser;
  if (!authUser) {
    res.status(401).json({
      error: 'Unauthorized',
      message: 'Verified Firebase user is required.',
    });
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const rawTier = body.tier;
  if (rawTier !== 'free' && rawTier !== 'premium' && rawTier !== 'reset') {
    res.status(400).json({
      error: 'InvalidTier',
      message: 'Field "tier" must be "free", "premium", or "reset".',
    });
    return;
  }

  const result = setAdminTierPreview(authUser, rawTier as UserTier | 'reset');
  if (!result.ok) {
    res.status(result.status).json({
      error: result.error,
      message: result.message,
    });
    return;
  }

  const state = result.state;
  res.json({
    verifiedUid: state.verifiedUid,
    isAnonymous: state.isAnonymous,
    tier: state.tier,
    isAdmin: state.isAdmin,
    previewOverride: state.previewOverride,
    dailyUsed: state.dailyUsed,
    dailyLimit: state.dailyLimit,
    remaining: state.remaining,
    premiumEnabled: state.premiumEnabled,
    canPreviewTiers: state.canPreviewTiers,
    allowHeavyChain: state.allowHeavyChain,
    resetsAtUtc: state.resetsAtUtc,
    limits: state.limits,
    allTiers: TIER_LIMITS,
  });
});
