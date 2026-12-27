import { authenticateUser, clearSessionCookie, createSession, destroySession } from '../auth.js';
import { isSetupComplete } from '../db.js';
import { requireAdmin } from './helpers.js';

export function registerAuthRoutes(app, { db, config }) {
  app.get('/api/me', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!req.session?.user) return reply.code(401).send({ error: 'authentication required' });
    return { user: req.session.user, csrfToken: req.session.csrfToken };
  });

  app.post('/api/login', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } }
  }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!isSetupComplete(db)) return reply.code(409).send({ error: 'Stationeer setup has not been completed' });
    const body = req.body || {};
    const user = authenticateUser(db, body.username, body.password);
    if (!user) return reply.code(401).send({ error: 'Invalid username or password' });
    const session = createSession(db, user.id, config, reply);
    return { user, csrfToken: session.csrfToken };
  });

  app.post('/api/logout', { preHandler: [requireAdmin] }, async (req, reply) => {
    destroySession(db, req.session.tokenHash);
    clearSessionCookie(reply, config);
    return { ok: true };
  });
}
