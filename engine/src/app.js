import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import staticPlugin from '@fastify/static';
import { mkdirSync } from 'node:fs';
import { loadConfig, validateRuntimeConfig } from './config.js';
import { initializeDatabase } from './db.js';
import { attachSession } from './routes/helpers.js';
import { registerSetupRoutes } from './routes/setup.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerPublicRoutes } from './routes/public.js';
import { registerInternalRoutes } from './routes/internal.js';
import { registerAdminRoutes } from './routes/admin.js';
import { registerAcquisitionRoutes } from './routes/acquisition.js';
import { registerAiDjRoutes } from './routes/ai_dj.js';
import { registerBrandingPublicRoutes } from './branding.js';
import { createScheduler } from './scheduler/index.js';
import { createImporter } from './integrations/importer.js';
import { createAiDj } from './ai_dj.js';
import { createStableRelay } from './stream/relay.js';
import { evaluateReadiness } from './readiness.js';

export async function buildApp(config = loadConfig(), options = {}) {
  validateRuntimeConfig(config);
  mkdirSync(config.dataDir, { recursive: true });
  mkdirSync(config.uploadDir, { recursive: true });
  mkdirSync(config.brandingDir, { recursive: true });
  mkdirSync(config.coversDir, { recursive: true });
  mkdirSync(config.backupDir, { recursive: true });
  mkdirSync(config.importDir, { recursive: true });

  const logger = options.logger !== undefined ? options.logger : { level: config.env === 'test' ? 'silent' : 'info' };
  const app = Fastify({
    logger,
    trustProxy: config.trustProxy,
    bodyLimit: 1024 * 1024
  });

  const db = initializeDatabase(config.dbPath);
  const scheduler = createScheduler({ db, config, logger: app.log });
  const relay = createStableRelay({ config, logger: app.log });
  const importer = createImporter({ db, config, scheduler, logger: app.log });
  const aiDj = createAiDj({ db, config, logger: app.log });

  await app.register(helmet, {
    hsts: config.cookieSecure ? { maxAge: 15552000, includeSubDomains: true } : false,
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", 'data:'],
        mediaSrc: ["'self'", 'blob:'],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        frameAncestors: ["'none'"],
        upgradeInsecureRequests: null
      }
    }
  });
  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  await app.register(multipart, {
    limits: {
      fileSize: config.maxUploadBytes,
      files: 1,
      fields: 30,
      fieldNameSize: 100,
      fieldSize: 65_536
    }
  });
  await app.register(staticPlugin, {
    root: config.webDir,
    prefix: '/',
    wildcard: false,
    dotfiles: 'deny',
    cacheControl: false,
    setHeaders(reply, filePath) {
      if (/\.html$/i.test(filePath)) reply.header('Cache-Control', 'no-store');
      else reply.header('Cache-Control', 'public, max-age=300');
    }
  });

  attachSession(app, { db });

  app.decorate('stationeer', { config, db, scheduler, relay, importer, aiDj });

  app.get('/admin', async (_req, reply) => reply.redirect('/admin.html', 302));

  const context = { config, db, scheduler, relay, importer, aiDj };
  registerSetupRoutes(app, context);
  registerAuthRoutes(app, context);
  registerPublicRoutes(app, context);
  registerInternalRoutes(app, context);
  registerAdminRoutes(app, context);
  registerAcquisitionRoutes(app, context);
  registerAiDjRoutes(app, context);
  registerBrandingPublicRoutes(app, context);

  app.get('/healthz', {
    config: { rateLimit: { max: 120, timeWindow: '1 minute' } }
  }, async (_req, reply) => {
    try {
      db.prepare('SELECT 1 AS ok').get();
      reply.header('Cache-Control', 'no-store');
      return {
        ok: true,
        service: 'stationeer',
        build: config.build,
        uptimeSeconds: Math.floor(process.uptime())
      };
    } catch (err) {
      app.log.error({ err }, 'liveness database check failed');
      return reply.code(503).send({ ok: false, service: 'stationeer' });
    }
  });

  app.get('/readyz', {
    config: { rateLimit: { max: 120, timeWindow: '1 minute' } }
  }, async (_req, reply) => {
    let databaseReady = false;
    try {
      databaseReady = db.prepare('SELECT 1 AS ok').get()?.ok === 1;
    } catch {}
    const readiness = evaluateReadiness({ databaseReady, relay: relay.snapshot() });
    reply.header('Cache-Control', 'no-store');
    return reply.code(readiness.ready ? 200 : 503).send({
      ok: readiness.ready,
      build: config.build,
      database: readiness.databaseReady ? 'ready' : 'unavailable',
      stream: readiness.streamStatus,
      lastChunkAgeMs: readiness.lastChunkAgeMs
    });
  });

  app.get('/stream-stable', {
    config: { rateLimit: { max: 60, timeWindow: '1 minute' } }
  }, async (req, reply) => {
    relay.handleRequest(req, reply);
    return reply;
  });

  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'not found' });
    return reply.code(404).type('text/plain; charset=utf-8').send('Not found\n');
  });

  app.setErrorHandler((err, req, reply) => {
    if (reply.sent) return;
    const rawStatus = Number(err?.statusCode);
    const status = Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus < 600 ? rawStatus : 500;
    if (status >= 500) req.log.error({ err }, 'request failed');
    let message = status >= 500 ? 'Internal server error' : (err?.message || 'Bad request');
    if (err?.code === 'FST_REQ_FILE_TOO_LARGE' || err?.code === 'FST_FILES_LIMIT') {
      message = 'Upload is too large or contains too many files';
    }
    reply.code(status).send({ error: message });
  });

  scheduler.setLiveState(false, 'startup', Date.now());

  app.addHook('onClose', async () => {
    scheduler.stop();
    relay.stop();
    importer.stop();
    aiDj.stop();
    try { db.close(); } catch {}
  });

  return app;
}
