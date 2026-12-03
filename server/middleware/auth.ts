import fs from 'fs';
import path from 'path';
import type { NextFunction, Request, Response } from 'express';
import { getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

export interface VerifiedAuthUser {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  isAnonymous: boolean;
  signInProvider: string | null;
}

export interface AuthenticatedRequest extends Request {
  authUser?: VerifiedAuthUser;
  isGuest?: boolean;
}

interface FirebaseAppletConfig {
  projectId?: string;
}

function loadProjectId(): string | null {
  try {
    const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (!fs.existsSync(configPath)) {
      return null;
    }
    const raw = fs.readFileSync(configPath, 'utf-8');
    const parsed = JSON.parse(raw) as FirebaseAppletConfig;
    if (!parsed.projectId || parsed.projectId === 'remixed-project-id') {
      return null;
    }
    return parsed.projectId;
  } catch {
    return null;
  }
}

function getFirebaseAdminApp(): App | null {
  if (getApps().length > 0) {
    return getApp();
  }
  const projectId = loadProjectId();
  if (!projectId) {
    return null;
  }
  // Verifying Firebase ID tokens with verifyIdToken(token) requires only projectId
  // and needs no IAM permissions on the project.
  return initializeApp({ projectId });
}

/**
 * Express middleware that verifies the Firebase ID token from
 * "Authorization: Bearer <token>" using the Firebase Admin SDK.
 * Never trusts a raw uid from req.body or req.query.
 */
export async function requireFirebaseAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({
      error: 'Unauthorized',
      message: 'Missing or malformed Authorization: Bearer <token> header.',
    });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({
      error: 'Unauthorized',
      message: 'Bearer token must not be empty.',
    });
    return;
  }

  const app = getFirebaseAdminApp();
  if (!app) {
    res.status(503).json({
      error: 'AuthUnavailable',
      message: 'Firebase project configuration is not initialized on the server.',
    });
    return;
  }

  try {
    const decoded = await getAuth(app).verifyIdToken(token);
    const provider =
      typeof decoded.firebase?.sign_in_provider === 'string'
        ? decoded.firebase.sign_in_provider
        : null;

    if (provider === 'anonymous') {
      res.status(401).json({
        error: 'Unauthorized',
        message: 'Sign in with Google to use this feature.',
      });
      return;
    }

    req.authUser = {
      uid: decoded.uid,
      email: typeof decoded.email === 'string' ? decoded.email : null,
      emailVerified: Boolean(decoded.email_verified),
      isAnonymous: false,
      signInProvider: provider,
    };
    req.isGuest = false;

    next();
  } catch {
    res.status(401).json({
      error: 'InvalidToken',
      message: 'Firebase ID token verification failed or token has expired.',
    });
  }
}

/**
 * Optional Firebase ID token middleware used strictly on POST /api/chat.
 * Valid non-anonymous Firebase ID tokens authenticate normally (isGuest = false).
 * Missing, malformed, invalid, expired, or anonymous tokens are sandboxed as
 * strictly ephemeral guests (isGuest = true, authUser = undefined).
 */
export async function optionalFirebaseAuth(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction
): Promise<void> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    req.authUser = undefined;
    req.isGuest = true;
    next();
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    req.authUser = undefined;
    req.isGuest = true;
    next();
    return;
  }

  const app = getFirebaseAdminApp();
  if (!app) {
    req.authUser = undefined;
    req.isGuest = true;
    next();
    return;
  }

  try {
    const decoded = await getAuth(app).verifyIdToken(token);
    const provider =
      typeof decoded.firebase?.sign_in_provider === 'string'
        ? decoded.firebase.sign_in_provider
        : null;

    if (provider === 'anonymous') {
      req.authUser = undefined;
      req.isGuest = true;
      next();
      return;
    }

    req.authUser = {
      uid: decoded.uid,
      email: typeof decoded.email === 'string' ? decoded.email : null,
      emailVerified: Boolean(decoded.email_verified),
      isAnonymous: false,
      signInProvider: provider,
    };
    req.isGuest = false;
    next();
  } catch {
    req.authUser = undefined;
    req.isGuest = true;
    next();
  }
}
