import { Router } from 'express';
import { getGuestQuotaStatus } from '../lib/guestQuota';

export const guestRouter = Router();

/**
 * GET /api/guest/status
 * Public read-only endpoint returning the guest's current usage & lockout state
 * keyed by (clientIP + optional X-Guest-Id header). Never touches Firestore.
 */
guestRouter.get('/status', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const status = getGuestQuotaStatus(req);
  res.json(status);
});
