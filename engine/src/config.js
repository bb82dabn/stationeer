import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(MODULE_DIR, '../..');
export const ENGINE_ROOT = resolve(MODULE_DIR, '..');

function bool(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  return /^(1|true|yes|on)$/i.test(String(value));
}

function numberInRange(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function absolute(value) {
  return isAbsolute(value) ? value : resolve(REPO_ROOT, value);
}

export function loadConfig(env = process.env, overrides = {}) {
  const dataDir = absolute(env.STATIONEER_DATA_DIR || env.DATA_DIR || join(REPO_ROOT, 'data'));
  const stableDelaySeconds = Math.round(numberInRange(env.STABLE_STREAM_DELAY_SECONDS, 30, 1, 120));
  const metadataLagSeconds = numberInRange(env.STABLE_METADATA_LAG_SECONDS, 5, 0, 30);

  const base = {
    env: env.NODE_ENV || 'development',
    port: Math.round(numberInRange(env.PORT, 3738, 1, 65535)),
    host: env.HOST || '127.0.0.1',
    build: env.APP_BUILD_SHA || 'dev',
    dataDir,
    dbPath: absolute(env.DB_PATH || join(dataDir, 'stationeer.sqlite')),
    uploadDir: absolute(env.UPLOAD_DIR || join(dataDir, 'uploads')),
    brandingDir: absolute(env.BRANDING_DIR || join(dataDir, 'branding')),
    coversDir: absolute(env.COVERS_DIR || join(dataDir, 'covers')),
    backupDir: absolute(env.BACKUP_DIR || join(dataDir, 'backups')),
    webDir: absolute(env.WEB_DIR || join(REPO_ROOT, 'web')),
    liquidsoapUploadDir: env.LIQUIDSOAP_UPLOAD_DIR || '/uploads',
    icecastUrl: env.ICECAST_URL || 'http://127.0.0.1:8000',
    icecastMount: env.ICECAST_MOUNT || '/stream',
    liquidsoapHost: env.LIQUIDSOAP_HOST || 'liquidsoap',
    liquidsoapTelnetPort: Math.round(numberInRange(env.LIQUIDSOAP_TELNET_PORT, 1234, 1, 65535)),
    liquidsoapControlTimeoutMs: Math.round(numberInRange(env.LIQUIDSOAP_CONTROL_TIMEOUT_MS, 2000, 100, 30000)),
    internalToken: env.INTERNAL_TOKEN || '',
    setupToken: env.SETUP_TOKEN || '',
    settingsEncryptionKey: env.SETTINGS_ENCRYPTION_KEY || '',
    livePassword: env.LIVE_PASSWORD || '',
    publicSiteUrl: String(env.PUBLIC_SITE_URL || 'http://localhost:3738').replace(/\/+$/, ''),
    station: {
      name: String(env.STATION_NAME || 'Stationeer').trim() || 'Stationeer',
      description: String(env.STATION_DESCRIPTION || 'Independent internet radio').trim(),
      genre: String(env.STATION_GENRE || 'Various').trim() || 'Various'
    },
    channelId: 'main',
    stationTimeZone: env.STATION_TIMEZONE || env.TZ || 'UTC',
    stableStreamDelayMs: stableDelaySeconds * 1000,
    stableMetadataLagMs: Math.round(metadataLagSeconds * 1000),
    stableRelay: {
      maxBytes: Math.round(numberInRange(env.STABLE_RELAY_MAX_MB, 16, 1, 128) * 1024 * 1024),
      reconnectMs: Math.round(numberInRange(env.STABLE_RELAY_RECONNECT_MS, 3000, 500, 30000))
    },
    cookieSecure: bool(env.COOKIE_SECURE, false),
    trustProxy: bool(env.TRUST_PROXY, false),
    maxUploadBytes: Math.round(numberInRange(env.MAX_UPLOAD_MB, 200, 1, 2048) * 1024 * 1024),
    scheduler: {
      horizonHours: numberInRange(env.SCHEDULER_HORIZON_HOURS, 4, 1, 24),
      tickMs: Math.round(numberInRange(env.SCHEDULER_TICK_MINUTES, 30, 1, 720) * 60 * 1000),
      leadMs: Math.round(numberInRange(env.SCHEDULER_LEAD_MINUTES, 8, 0, 60) * 60 * 1000),
      initialDelayMs: Math.round(numberInRange(env.SCHEDULER_INITIAL_DELAY_MS, 5000, 0, 60000)),
      startRunner: bool(env.SCHEDULER_AUTOSTART, true)
    },
    backup: {
      retentionCount: Math.round(numberInRange(env.BACKUP_RETENTION_COUNT, 14, 1, 365))
    },
    importDir: absolute(env.IMPORT_DIR || join(dataDir, 'import')),
    importer: {
      pollMs: Math.round(numberInRange(env.IMPORTER_POLL_MS, 30000, 1000, 3600000)),
      stabilityMs: Math.round(numberInRange(env.IMPORTER_STABILITY_MS, 5000, 0, 600000)),
      startScanner: bool(env.IMPORTER_AUTOSTART, true),
      maxDepth: 8
    },
    aiDj: {
      renderIntervalMs: Math.round(numberInRange(env.AI_RENDER_INTERVAL_MS, 60000, 1000, 3600000)),
      renderInitialDelayMs: Math.round(numberInRange(env.AI_RENDER_INITIAL_DELAY_MS, 15000, 0, 600000)),
      startWorker: bool(env.AI_AUTORENDER_START, true),
      timeoutMs: Math.round(numberInRange(env.AI_REQUEST_TIMEOUT_MS, 30000, 1000, 300000))
    }
  };

  const merged = {
    ...base,
    ...overrides,
    scheduler: { ...base.scheduler, ...(overrides.scheduler || {}) },
    stableRelay: { ...base.stableRelay, ...(overrides.stableRelay || {}) },
    backup: { ...base.backup, ...(overrides.backup || {}) },
    importer: { ...base.importer, ...(overrides.importer || {}) },
    aiDj: { ...base.aiDj, ...(overrides.aiDj || {}) },
    station: { ...base.station, ...(overrides.station || {}) }
  };

  return merged;
}

export function validateRuntimeConfig(config) {
  const errors = [];
  if (!config.internalToken || config.internalToken.length < 24) {
    errors.push('INTERNAL_TOKEN must be set to at least 24 characters');
  }
  if (!config.setupToken || config.setupToken.length < 16) {
    errors.push('SETUP_TOKEN must be set to at least 16 characters');
  }
  if (!/^[a-f0-9]{64}$/i.test(String(config.settingsEncryptionKey || ''))) {
    errors.push('SETTINGS_ENCRYPTION_KEY must be 64 hex characters');
  }
  try {
    const url = new URL(config.icecastUrl);
    if (!['http:', 'https:'].includes(url.protocol)) errors.push('ICECAST_URL must be http or https');
  } catch {
    errors.push('ICECAST_URL must be a valid URL');
  }
  if (errors.length) throw new Error(`Invalid Stationeer configuration: ${errors.join('; ')}`);
  return true;
}
