import { Router, type NextFunction, type Response } from 'express';
import { isAiProviderId } from '../../config/settings.ts';
import {
  clearProviderCooldowns,
  getProviderHealthSnapshot,
} from '../chatEngine.ts';
import { getServerSecrets } from '../env.ts';
import {
  requireFirebaseAuth,
  type AuthenticatedRequest,
} from '../middleware/auth.ts';
import { FREE_DAILY_MESSAGE_LIMIT, isVerifiedAdmin } from '../tierService.ts';

export const adminRouter = Router();

/**
 * Strict Admin-only gate: requires verified Firebase ID token AND a verified
 * Admin email from server-side ADMIN_EMAILS. Never trusts client flags or roles.
 */
function requireVerifiedAdmin(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  if (!isVerifiedAdmin(req.authUser)) {
    res.status(403).json({
      error: 'Admin access required.',
    });
    return;
  }
  next();
}

function buildAdminHealthPayload() {
  const secrets = getServerSecrets();
  const snapshot = getProviderHealthSnapshot();

  return {
    ...snapshot,
    config: {
      premiumEnabled: secrets.premiumEnabled,
      freeDailyLimit: FREE_DAILY_MESSAGE_LIMIT,
      mode: secrets.demoMode ? 'demo' : secrets.nodeEnv,
    },
  };
}

adminRouter.use(requireFirebaseAuth, requireVerifiedAdmin);

adminRouter.get('/health', (_req: AuthenticatedRequest, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json(buildAdminHealthPayload());
});

adminRouter.post('/reset-cooldowns', (req: AuthenticatedRequest, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const body = (req.body ?? {}) as { provider?: unknown };

  if (body.provider !== undefined && body.provider !== null && body.provider !== '') {
    if (typeof body.provider !== 'string') {
      res.status(400).json({
        error: 'Invalid provider key.',
      });
      return;
    }
    const normalized = body.provider.trim().toLowerCase();
    if (!isAiProviderId(normalized)) {
      res.status(400).json({
        error: 'Invalid provider key.',
      });
      return;
    }
    clearProviderCooldowns(normalized);
  } else {
    clearProviderCooldowns();
  }

  res.status(200).json(buildAdminHealthPayload());
});
