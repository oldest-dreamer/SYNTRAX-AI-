import express, {
  type Express,
  type NextFunction,
  type Request,
  type Response,
} from 'express';
import { formatSafeUserErrorMessage } from './lib/errorSanitizer.ts';
import { adminRouter } from './routes/admin.ts';
import { chatRouter } from './routes/chat.ts';
import { guestRouter } from './routes/guest.ts';
import { healthRouter } from './routes/health.ts';
import { mockExamRouter } from './routes/mockExam.ts';
import { pdfRouter } from './routes/pdf.ts';
import { routeIntentRouter } from './routes/routeIntent.ts';
import { studyBrainRouter } from './routes/studyBrain.ts';
import { studySuiteRouter } from './routes/studySuite.ts';
import { tierRouter } from './routes/tier.ts';
import { toolsRouter } from './routes/tools.ts';

export function createApiApp(): Express {
  const app = express();

  // Trust Cloud Run's reverse proxy hop so req.ip resolves real visitor IPs for rate limiting and Guest Mode
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '15mb' }));
  app.use(express.urlencoded({ limit: '15mb', extended: true }));

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'microphone=(), geolocation=(), camera=(self)');
    next();
  });

  app.use('/api/health', healthRouter);
  app.use('/api/guest', guestRouter);
  app.use('/api/chat', chatRouter);
  app.use('/api/route-intent', routeIntentRouter);
  app.use('/api/tools', toolsRouter);
  app.use('/api/tier', tierRouter);
  app.use('/api/study-brain', studyBrainRouter);
  app.use('/api/study-suite', studySuiteRouter);
  app.use('/api/study', mockExamRouter);
  app.use('/api/pdf', pdfRouter);
  app.use('/api/admin', adminRouter);

  // Scoped JSON 404 fallback for any unknown /api/* path
  app.use('/api', (_req, res) => {
    res.status(404).json({
      error: 'NotFound',
      message: 'API route not found.',
    });
  });

  // Scoped JSON error-handling middleware so /api/* never returns HTML error pages
  app.use('/api', (err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }

    const errObj = (err ?? {}) as {
      status?: number;
      statusCode?: number;
      type?: string;
      code?: string;
      message?: string;
    };

    const isTooLarge =
      errObj.type === 'entity.too.large' ||
      errObj.code === 'LIMIT_FILE_SIZE' ||
      errObj.status === 413 ||
      errObj.statusCode === 413;
    if (isTooLarge) {
      res.status(413).json({
        error: 'PayloadTooLarge',
        message:
          'That file or request exceeds the 15 MB upload limit. Please upload a smaller file and try again.',
      });
      return;
    }

    const isUnsupportedFile =
      errObj.status === 415 ||
      errObj.statusCode === 415 ||
      errObj.type === 'encoding.unsupported' ||
      errObj.code === 'LIMIT_UNEXPECTED_FILE';
    if (isUnsupportedFile) {
      res.status(415).json({
        error: 'UnsupportedFileType',
        message: 'This file format is not supported. Please upload a supported file type and try again.',
      });
      return;
    }

    const isBadJson =
      err instanceof SyntaxError &&
      (errObj.status === 400 || errObj.statusCode === 400 || errObj.type === 'entity.parse.failed');
    if (isBadJson) {
      res.status(400).json({
        error: 'InvalidJson',
        message: 'Malformed JSON request payload.',
      });
      return;
    }

    const status =
      typeof errObj.status === 'number' && errObj.status >= 400 && errObj.status < 600
        ? errObj.status
        : typeof errObj.statusCode === 'number' && errObj.statusCode >= 400 && errObj.statusCode < 600
          ? errObj.statusCode
          : 500;

    if (status === 429) {
      res.status(429).json({
        error: 'TooManyRequests',
        message: 'You have hit a temporary request limit. Please wait a few seconds and try again.',
      });
      return;
    }

    if (status >= 500) {
      console.error('[Syntrax AI] Unhandled API error:', err);
      res.status(status).json({
        error: 'InternalServerError',
        message: 'An unexpected server error occurred. Please try again in a moment.',
      });
      return;
    }

    res.status(status).json({
      error: 'RequestError',
      message: formatSafeUserErrorMessage(errObj.message, {
        isAdmin: false,
        fallbackMessage: 'Your request could not be processed. Please check your input and try again.',
      }),
    });
  });

  return app;
}
