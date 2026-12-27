import { resolveSession, SESSION_COOKIE, timingSafeEqualString } from '../auth.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function attachSession(app, { db }) {
  app.decorateRequest('session', null);
  app.addHook('onRequest', async (req) => {
    const token = req.cookies?.[SESSION_COOKIE];
    if (!token) return;
    const session = resolveSession(db, token);
    if (session) req.session = session;
  });
}

export async function requireAdmin(req, reply) {
  if (!req.session?.user) {
    return reply.code(401).send({ error: 'authentication required' });
  }
  if (!SAFE_METHODS.has(req.method)) {
    const provided = String(req.headers['x-csrf-token'] || '');
    if (!provided || !timingSafeEqualString(provided, req.session.csrfToken)) {
      return reply.code(403).send({ error: 'invalid csrf token' });
    }
  }
  return undefined;
}

export function requireInternal(req, reply, config) {
  const provided = String(req.headers['x-internal-token'] || '');
  if (!provided || !timingSafeEqualString(provided, config.internalToken)) {
    reply.code(401).send({ error: 'invalid internal token' });
    return false;
  }
  return true;
}

export function positiveId(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export function errorMessage(err) {
  if (err?.statusCode && err.statusCode < 500 && err.message) return err.message;
  if (err?.code === 'FST_REQ_FILE_TOO_LARGE' || err?.code === 'FST_FILES_LIMIT') return 'Upload is too large or contains too many files';
  return null;
}
