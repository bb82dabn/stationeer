import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;

function encryptionKey(config) {
  const hex = String(config.settingsEncryptionKey || '');
  if (!/^[a-f0-9]{64}$/i.test(hex)) throw new Error('SETTINGS_ENCRYPTION_KEY must be 64 hex characters');
  return Buffer.from(hex, 'hex');
}

export function setSecret(db, config, key, value, now = Date.now()) {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, encryptionKey(config), iv);
  const plaintext = String(value ?? '');
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  db.prepare(`
    INSERT INTO secret_settings (key, ciphertext, iv, auth_tag, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      ciphertext = excluded.ciphertext,
      iv = excluded.iv,
      auth_tag = excluded.auth_tag,
      updated_at = excluded.updated_at
  `).run(key, ciphertext.toString('base64'), iv.toString('base64'), authTag.toString('base64'), now);
}

export function getSecret(db, config, key) {
  const row = db.prepare('SELECT ciphertext, iv, auth_tag FROM secret_settings WHERE key = ?').get(key);
  if (!row) return null;
  const decipher = createDecipheriv(ALGORITHM, encryptionKey(config), Buffer.from(row.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(row.auth_tag, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(row.ciphertext, 'base64')),
    decipher.final()
  ]).toString('utf8');
}

export function hasSecret(db, key) {
  return Boolean(db.prepare('SELECT 1 AS present FROM secret_settings WHERE key = ?').get(key));
}

export function deleteSecret(db, key) {
  return db.prepare('DELETE FROM secret_settings WHERE key = ?').run(key).changes > 0;
}
