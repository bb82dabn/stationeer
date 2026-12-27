import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

export const SESSION_COOKIE = 'stationeer_session';
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;

export function sha256(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

export function timingSafeEqualString(a, b) {
  const left = createHash('sha256').update(String(a ?? '')).digest();
  const right = createHash('sha256').update(String(b ?? '')).digest();
  return timingSafeEqual(left, right);
}

export function validateUsername(username) {
  const value = String(username || '').trim();
  if (!/^[A-Za-z0-9._-]{3,64}$/.test(value)) {
    return 'Username must be 3-64 characters using letters, numbers, dots, underscores, or hyphens';
  }
  return null;
}

export function validatePassword(password) {
  const value = String(password || '');
  if (value.length < 12) return 'Password must be at least 12 characters';
  if (value.length > 256) return 'Password must be 256 characters or fewer';
  return null;
}

export function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = scryptSync(String(password), salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: 64 * 1024 * 1024
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, nRaw, rRaw, pRaw, saltHex, hashHex] = parts;
  const n = Number(nRaw);
  const r = Number(rRaw);
  const p = Number(pRaw);
  if (![n, r, p].every(Number.isInteger)) return false;
  try {
    const expected = Buffer.from(hashHex, 'hex');
    const actual = scryptSync(String(password), Buffer.from(saltHex, 'hex'), expected.length, {
      N: n,
      r,
      p,
      maxmem: 64 * 1024 * 1024
    });
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

function sessionCookieOptions(config) {
  return {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: Boolean(config.cookieSecure),
    maxAge: Math.floor(SESSION_TTL_MS / 1000)
  };
}

export function createSession(db, userId, config, reply, now = Date.now()) {
  const token = randomBytes(32).toString('hex');
  const csrfToken = randomBytes(24).toString('hex');
  const expiresAt = now + SESSION_TTL_MS;
  db.prepare(`
    INSERT INTO sessions (token_hash, user_id, csrf_token, created_at, expires_at, last_seen_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(sha256(token), userId, csrfToken, now, expiresAt, now);
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
  reply.setCookie(SESSION_COOKIE, token, sessionCookieOptions(config));
  return { csrfToken, expiresAt };
}

export function clearSessionCookie(reply, config) {
  reply.clearCookie(SESSION_COOKIE, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: Boolean(config.cookieSecure)
  });
}

export function resolveSession(db, rawToken, now = Date.now()) {
  if (!rawToken || !/^[a-f0-9]{64}$/i.test(String(rawToken))) return null;
  const tokenHash = sha256(rawToken);
  const row = db.prepare(`
    SELECT s.token_hash, s.csrf_token, s.expires_at, s.last_seen_at,
           u.id AS user_id, u.username, u.role
      FROM sessions s
      JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ?
  `).get(tokenHash);
  if (!row) return null;
  if (row.expires_at <= now) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    return null;
  }
  if (now - row.last_seen_at > 60_000) {
    db.prepare('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?').run(now, tokenHash);
  }
  return {
    tokenHash,
    csrfToken: row.csrf_token,
    expiresAt: row.expires_at,
    user: { id: row.user_id, username: row.username, role: row.role }
  };
}

export function destroySession(db, tokenHash) {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
}

export function authenticateUser(db, username, password) {
  const row = db.prepare('SELECT id, username, password_hash, role FROM users WHERE username = ?').get(String(username || '').trim());
  if (!row) {
    // Keep the failure path expensive enough to avoid an obvious username oracle.
    verifyPassword(String(password || ''), hashPassword('stationeer-dummy-password'));
    return null;
  }
  if (!verifyPassword(password, row.password_hash)) return null;
  return { id: row.id, username: row.username, role: row.role };
}
