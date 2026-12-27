#!/usr/bin/env node
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ENV_PATH = join(ROOT, '.env');
const TEMPLATE_PATH = join(ROOT, 'icecast', 'icecast.xml.template');
const DATA_DIR = join(ROOT, 'data');
const PRIVATE_DIR = join(DATA_DIR, 'private');
const ICECAST_PATH = join(PRIVATE_DIR, 'icecast.xml');

const SECRETS = [
  { key: 'INTERNAL_TOKEN', bytes: 32, minLength: 24 },
  { key: 'SETUP_TOKEN', bytes: 24, minLength: 16 },
  { key: 'SETTINGS_ENCRYPTION_KEY', bytes: 32, minLength: 64 },
  { key: 'ICECAST_SOURCE_PASSWORD', bytes: 24, minLength: 16 },
  { key: 'ICECAST_RELAY_PASSWORD', bytes: 24, minLength: 16 },
  { key: 'ICECAST_ADMIN_PASSWORD', bytes: 24, minLength: 16 },
  { key: 'LIVE_PASSWORD', bytes: 24, minLength: 16 }
];

const DEFAULTS = {
  STATION_NAME: 'My Station',
  STATION_DESCRIPTION: 'Independent internet radio',
  STATION_GENRE: 'Various',
  PUBLIC_SITE_URL: 'http://localhost:3738',
  ICECAST_HOSTNAME: 'localhost',
  STABLE_STREAM_DELAY_SECONDS: '30',
  STABLE_METADATA_LAG_SECONDS: '5',
  STATIONEER_PORT: '3738',
  STATIONEER_LIVE_PORT: '8005',
  STATIONEER_UID: String(typeof process.getuid === 'function' ? process.getuid() : 1000),
  STATIONEER_GID: String(typeof process.getgid === 'function' ? process.getgid() : 1000),
  COOKIE_SECURE: 'false',
  TRUST_PROXY: 'false',
  TZ: 'UTC'
};

const UNSAFE_VALUES = new Set([
  '',
  'replace-me',
  'change-me',
  'changeme',
  'change-me-please',
  'replace-with-at-least-32-random-characters',
  'replace-with-at-least-24-random-characters'
]);

function parseEnv(text) {
  const lines = text ? text.split(/\r?\n/) : [];
  const values = new Map();
  for (const line of lines) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/);
    if (!match) continue;
    let raw = match[2].trim();
    if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) raw = raw.slice(1, -1);
    values.set(match[1], raw);
  }
  return { lines, values };
}

function upsert(lines, key, value) {
  const line = `${key}=${String(value).replace(/\r?\n/g, ' ')}`;
  const index = lines.findIndex((candidate) => new RegExp(`^\\s*${key}\\s*=`).test(candidate));
  if (index >= 0) lines[index] = line;
  else lines.push(line);
}

function unsafeSecret(value, minLength) {
  return value === undefined || UNSAFE_VALUES.has(String(value).trim()) || String(value).length < minLength;
}

function xmlEscape(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function assertNotSymlink(path) {
  if (existsSync(path) && lstatSync(path).isSymbolicLink()) {
    throw new Error(`Refusing to write through symlink: ${path}`);
  }
}

for (const path of [ENV_PATH, DATA_DIR, PRIVATE_DIR, ICECAST_PATH]) assertNotSymlink(path);

const existingText = existsSync(ENV_PATH) ? readFileSync(ENV_PATH, 'utf8') : '';
const parsed = parseEnv(existingText);
const generated = [];

for (const spec of SECRETS) {
  if (unsafeSecret(parsed.values.get(spec.key), spec.minLength)) {
    const value = randomBytes(spec.bytes).toString('hex');
    parsed.values.set(spec.key, value);
    upsert(parsed.lines, spec.key, value);
    generated.push(spec.key);
  }
}

for (const [key, value] of Object.entries(DEFAULTS)) {
  if (!parsed.values.has(key) || String(parsed.values.get(key)).trim() === '') {
    parsed.values.set(key, value);
    upsert(parsed.lines, key, value);
  }
}

writeFileSync(ENV_PATH, `${parsed.lines.join('\n').replace(/\n+$/g, '')}\n`, { mode: 0o600 });
chmodSync(ENV_PATH, 0o600);

mkdirSync(join(DATA_DIR, 'uploads'), { recursive: true, mode: 0o750 });
mkdirSync(join(DATA_DIR, 'backups'), { recursive: true, mode: 0o750 });
mkdirSync(join(DATA_DIR, 'import', 'lidarr'), { recursive: true, mode: 0o750 });
mkdirSync(PRIVATE_DIR, { recursive: true, mode: 0o700 });
chmodSync(PRIVATE_DIR, 0o700);

const template = readFileSync(TEMPLATE_PATH, 'utf8');
const rendered = template.replace(/\{\{([A-Z0-9_]+)\}\}/g, (_match, key) => {
  if (key === 'ICECAST_SOURCE_PASSWORD') return xmlEscape(parsed.values.get('ICECAST_SOURCE_PASSWORD'));
  if (key === 'ICECAST_RELAY_PASSWORD') return xmlEscape(parsed.values.get('ICECAST_RELAY_PASSWORD'));
  if (key === 'ICECAST_ADMIN_PASSWORD') return xmlEscape(parsed.values.get('ICECAST_ADMIN_PASSWORD'));
  if (key === 'ICECAST_HOSTNAME') return xmlEscape(parsed.values.get('ICECAST_HOSTNAME') || 'localhost');
  if (key === 'STATION_NAME') return xmlEscape(parsed.values.get('STATION_NAME') || 'My Station');
  throw new Error(`Unknown Icecast template placeholder: ${key}`);
});
writeFileSync(ICECAST_PATH, rendered, { mode: 0o600 });
chmodSync(ICECAST_PATH, 0o600);

const port = parsed.values.get('STATIONEER_PORT') || '3738';
process.stdout.write([
  `Stationeer initialized in ${ROOT}`,
  generated.length
    ? `Generated ${generated.length} secret(s) and wrote .env + data/private/icecast.xml with restrictive permissions.`
    : 'Kept existing strong secrets and refreshed .env + data/private/icecast.xml.',
  'No secret values were printed.',
  '',
  'Next steps:',
  '  1. Read SETUP_TOKEN from .env (do not share it).',
  '  2. Run: docker compose up -d --build',
  `  3. Open: http://localhost:${port}/admin`,
  ''
].join('\n'));
