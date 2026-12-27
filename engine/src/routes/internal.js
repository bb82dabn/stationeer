import { requireInternal } from './helpers.js';

export function registerInternalRoutes(app, { config, scheduler }) {
  app.addHook('onRequest', async (req, reply) => {
    if (!req.url.startsWith('/api/internal/')) return;
    if (!requireInternal(req, reply, config)) return reply;
  });

  app.get('/api/internal/next-track', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const next = scheduler.nextTrack(Date.now());
    if (!next) {
      return reply.code(404).type('text/plain; charset=utf-8').send('');
    }
    return reply.type('text/plain; charset=utf-8').send(next.body);
  });

  app.post('/api/internal/track-change', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const result = scheduler.handleTrackChange(req.body || {}, Date.now());
    return reply.send(result);
  });

  app.post('/api/internal/live-status', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const body = req.body || {};
    const result = scheduler.setLiveState(Boolean(body.live), String(body.source || 'obs').slice(0, 40), Date.now());
    return reply.send(result);
  });
}
