import fs from 'fs';
import path from 'path';
import express from 'express';
import { getServerSecrets, logProviderStartupSummary } from './server/env.ts';
import { createApiApp } from './server/index.ts';
import { runStartupModelCheck } from './server/modelCheck.ts';

async function startServer(): Promise<void> {
  const secrets = getServerSecrets();
  const app = createApiApp();

  // Log one clean startup summary line showing active vs skipped AI providers (never keys).
  logProviderStartupSummary();

  // Run startup Gemini model availability check without blocking or crashing boot.
  await runStartupModelCheck();

  const distDir = path.resolve(process.cwd(), 'dist');

  if (secrets.nodeEnv !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const disableHmr = process.env.DISABLE_HMR === 'true';
    const isHttpsProxy = Boolean(
      process.env.K_SERVICE ||
        process.env.CLOUD_RUN_JOB ||
        process.env.APP_URL?.startsWith('https://')
    );
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: disableHmr ? false : isHttpsProxy ? { protocol: 'wss', clientPort: 443 } : true,
        ws: disableHmr ? (false as const) : undefined,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*', (req, res) => {
      if (req.path.startsWith('/api')) {
        res.status(404).json({ error: 'NotFound', message: 'API route not found.' });
        return;
      }
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(secrets.port, '0.0.0.0', () => {
    console.info(
      `[Syntrax AI] Server listening on http://0.0.0.0:${secrets.port} (mode=${secrets.nodeEnv}, demoMode=${secrets.demoMode})`
    );
  });
}

startServer().catch((error) => {
  console.error('[Syntrax AI] Fatal startup error:', error);
  process.exit(1);
});
