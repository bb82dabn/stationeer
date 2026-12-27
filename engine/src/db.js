import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { applyMigrations } from './migrations.js';
import { normalizeStoredStationStyle } from './themes.js';

export function openDatabase(dbPath) {
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.pragma('synchronous = NORMAL');
  return db;
}

export function initializeDatabase(dbPath) {
  const db = openDatabase(dbPath);
  applyMigrations(db);
  return db;
}

export function getSetting(db, key, fallback = null) {
  const row = db.prepare('SELECT value FROM station_settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

export function getSettingJson(db, key, fallback = null) {
  const raw = getSetting(db, key);
  if (raw === null) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function setSetting(db, key, value, now = Date.now()) {
  const serialized = typeof value === 'string' ? value : JSON.stringify(value);
  db.prepare(`
    INSERT INTO station_settings (key, value, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `).run(key, serialized, now);
}

export function getStationSettings(db, config) {
  const stored = getSettingJson(db, 'station.identity', {}) || {};
  return {
    name: stored.name || config.station.name,
    description: stored.description || config.station.description,
    genre: stored.genre || config.station.genre,
    publicUrl: stored.publicUrl || config.publicSiteUrl,
    style: normalizeStoredStationStyle(stored.style)
  };
}

export function setStationSettings(db, values, now = Date.now()) {
  const current = getSettingJson(db, 'station.identity', {}) || {};
  setSetting(db, 'station.identity', { ...current, ...values }, now);
}

export function isSetupComplete(db) {
  return getSetting(db, 'setup.complete') === 'true'
    && Number(db.prepare('SELECT COUNT(*) AS n FROM users').get().n) > 0;
}
