import { createSession, hashPassword, timingSafeEqualString, validatePassword, validateUsername } from '../auth.js';
import { getStationSettings, isSetupComplete, setSetting, setStationSettings } from '../db.js';
import { validateStationInput } from '../validation.js';

class SetupConflictError extends Error {}

export function registerSetupRoutes(app, { db, config }) {
  app.get('/api/setup/status', {
    config: { rateLimit: { max: 120, timeWindow: '1 minute' } }
  }, async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return { setupRequired: !isSetupComplete(db) };
  });

  app.post('/api/setup', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } }
  }, async (req, reply) => {
    const body = req.body || {};
    if (isSetupComplete(db)) {
      return reply.code(409).send({ error: 'Stationeer is already set up' });
    }
    if (!timingSafeEqualString(String(body.token || ''), config.setupToken)) {
      return reply.code(403).send({ error: 'Invalid setup token' });
    }

    const usernameError = validateUsername(body.username);
    if (usernameError) return reply.code(400).send({ error: usernameError });
    const passwordError = validatePassword(body.password);
    if (passwordError) return reply.code(400).send({ error: passwordError });

    const defaults = getStationSettings(db, config);
    const stationResult = validateStationInput({
      name: body.stationName,
      description: body.stationDescription,
      genre: body.stationGenre,
      publicUrl: body.publicUrl
    }, defaults);
    if (stationResult.error) return reply.code(400).send({ error: stationResult.error });

    const now = Date.now();
    const username = String(body.username).trim();
    const passwordHash = hashPassword(body.password);
    let userId;
    try {
      userId = db.transaction(() => {
        if (isSetupComplete(db)) throw new SetupConflictError('Stationeer is already set up');
        const info = db.prepare(`
          INSERT INTO users (username, password_hash, role, created_at)
          VALUES (?, ?, 'admin', ?)
        `).run(username, passwordHash, now);
        setStationSettings(db, stationResult.values, now);
        setSetting(db, 'setup.complete', 'true', now);
        db.prepare(`
          INSERT INTO rotation_blocks
            (name, start_minute, end_minute, days_of_week, genres_json, priority, weight,
             artist_separation_minutes, track_gap_minutes, clock_id, enabled, created_at, updated_at)
          VALUES (
            'Always On', 0, 1440, '0,1,2,3,4,5,6', '[]', 0, 1, 60, 120,
            (SELECT id FROM clocks ORDER BY id LIMIT 1), 1, ?, ?
          )
        `).run(now, now);
        return Number(info.lastInsertRowid);
      })();
    } catch (err) {
      if (err instanceof SetupConflictError) return reply.code(409).send({ error: err.message });
      throw err;
    }

    const session = createSession(db, userId, config, reply, now);
    reply.code(201);
    return {
      ok: true,
      user: { id: userId, username, role: 'admin' },
      csrfToken: session.csrfToken,
      station: stationResult.values
    };
  });
}
