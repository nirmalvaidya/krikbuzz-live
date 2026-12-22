import express from 'express';
import cors from 'cors';
import compression from 'compression';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { config } from './config.js';
import { authRouter } from './auth.js';
import { matchesRouter, simulateRouter } from './routes/matches.js';
import { errorHandler, HttpError } from './http.js';
import { pushEnabled } from './services/push.js';
import { activityMiddleware } from './realtime/activity.js';

const CLIENT_DIST = join(dirname(fileURLToPath(import.meta.url)), '../../client/dist');

export function createApp({ bus, hub, sim }) {
  const app = express();
  app.set('trust proxy', 1); // behind Render's proxy: req.ip = real client IP
  app.disable('x-powered-by');
  app.use(compression()); // gzip API JSON and the JS/CSS bundle
  app.use(cors({ origin: config.corsOrigin === '*' ? true : config.corsOrigin.split(',') }));
  app.use(express.json({ limit: '16kb' }));
  app.use(activityMiddleware);
  app.use((_req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  // Exact contract shape: { "status": "ok" }
  app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));

  // Operational detail lives on a separate endpoint so /api/health stays exactly as specified.
  app.get('/api/status', (_req, res) => res.json({
    instance: config.instanceId,
    bus: bus.kind,
    simulatorLeader: sim.active,
    simulatorPausedForIdle: sim.paused,
    connections: hub.totalConnections(),
    llm: config.llm.provider,
    push: pushEnabled() ? config.push.publicKey : null,
  }));

  app.use('/api/auth', authRouter());
  app.use('/api/matches', simulateRouter({ sim }));
  app.use('/api/matches', matchesRouter({ bus, sim }));
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'NOT_FOUND', 'No such endpoint')));

  // Serve the built React app (single deployable: API + WS + UI on one origin).
  if (existsSync(CLIENT_DIST)) {
    app.use(express.static(CLIENT_DIST, { index: false, maxAge: '1h', setHeaders: (res, p) => {
      if (p.endsWith('sw.js') || p.endsWith('index.html')) res.set('Cache-Control', 'no-cache');
      // Vite puts a content hash in every file name under /assets, so they can be cached forever.
      else if (/[\\/]assets[\\/]/.test(p)) res.set('Cache-Control', 'public, max-age=31536000, immutable');
    } }));
    app.get(/^\/(?!api\/|ws).*/, (_req, res) => {
      res.set('Cache-Control', 'no-cache');
      res.sendFile(join(CLIENT_DIST, 'index.html'));
    });
  }

  app.use(errorHandler);
  return app;
}
