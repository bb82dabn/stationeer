import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createScheduler } from '../src/scheduler/index.js';
import { initializeDatabase } from '../src/db.js';

export function testConfig(dir, overrides = {}) {
  return loadConfig({
    NODE_ENV: 'test',
    STATIONEER_DATA_DIR: dir,
    INTERNAL_TOKEN: 'a'.repeat(32),
    SETUP_TOKEN: 'b'.repeat(24),
    SETTINGS_ENCRYPTION_KEY: 'c'.repeat(64),
    SCHEDULER_AUTOSTART: 'false',
    IMPORTER_AUTOSTART: 'false',
    AI_AUTORENDER_START: 'false',
    IMPORTER_STABILITY_MS: '0',
    SCHEDULER_HORIZON_HOURS: '1',
    SCHEDULER_INITIAL_DELAY_MS: '0',
    STABLE_STREAM_DELAY_SECONDS: '30',
    STABLE_METADATA_LAG_SECONDS: '5'
  }, overrides);
}

export async function createTestApp(t, overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'stationeer-test-'));
  const config = testConfig(dir, overrides);
  const app = await buildApp(config, { logger: false });
  await app.ready();
  t.after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { app, config, dir, db: app.stationeer.db };
}

export function createSchedulerFixture(t, overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'stationeer-scheduler-'));
  const config = testConfig(dir, overrides);
  mkdirSync(config.uploadDir, { recursive: true });
  const db = initializeDatabase(config.dbPath);
  const scheduler = createScheduler({ db, config, rng: () => 0 });
  t.after(() => {
    scheduler.stop();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, config, db, scheduler };
}

export function cookieFrom(response) {
  const header = response.headers['set-cookie'];
  const raw = Array.isArray(header) ? header.join(';') : String(header || '');
  const match = raw.match(/stationeer_session=([^;]+)/);
  return match ? `stationeer_session=${match[1]}` : null;
}

export async function setupStation(app, body = {}) {
  const response = await app.inject({
    method: 'POST',
    url: '/api/setup',
    payload: {
      token: 'b'.repeat(24),
      username: 'admin',
      password: 'correct-horse-battery-staple',
      stationName: 'Test FM',
      stationDescription: 'A test station',
      stationGenre: 'Electronic',
      publicUrl: 'http://localhost:3738',
      ...body
    }
  });
  const json = response.json();
  return { response, cookie: cookieFrom(response), csrfToken: json.csrfToken, json };
}

export function adminHeaders(session) {
  return { cookie: session.cookie, 'x-csrf-token': session.csrfToken };
}

export function makeWav({ seconds = 60, sampleRate = 8000, frequency = 220 } = {}) {
  const sampleCount = Math.round(seconds * sampleRate);
  const dataSize = sampleCount * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < sampleCount; i++) {
    const sample = Math.round(Math.sin((2 * Math.PI * frequency * i) / sampleRate) * 3000);
    buffer.writeInt16LE(sample, 44 + i * 2);
  }
  return buffer;
}

export function multipartPayload({ fields = {}, file }) {
  const boundary = `----stationeer-test-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const chunks = [];
  for (const [name, value] of Object.entries(fields)) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  }
  chunks.push(Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="${file.field || 'file'}"; filename="${file.filename}"\r\nContent-Type: ${file.contentType || 'application/octet-stream'}\r\n\r\n`
  ));
  chunks.push(file.buffer);
  chunks.push(Buffer.from(`\r\n--${boundary}--\r\n`));
  return { payload: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
}

export function insertTrack(db, uploadDir, { title = 'Track', artist = 'Artist', genre = 'Electronic', duration = 60, filename, active = 1, weight = 1, energy = null, tier = 'Medium' } = {}) {
  const name = filename || `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Math.random().toString(16).slice(2)}.wav`;
  writeFileSync(join(uploadDir, name), Buffer.from('test-audio'));
  const now = Date.now();
  const info = db.prepare(`
    INSERT INTO tracks
      (filename, original_name, title, artist, genre, duration_seconds, size_bytes, active,
       rotation_weight, energy, tier, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 10, ?, ?, ?, ?, ?, ?)
  `).run(name, name, title, artist, genre, duration, active, weight, energy, tier, now, now);
  return db.prepare('SELECT * FROM tracks WHERE id = ?').get(Number(info.lastInsertRowid));
}

export function insertClock(db, { name = 'Test Clock', description = '', slots = [{ label: 'Any track' }] } = {}) {
  const now = Date.now();
  const info = db.prepare('INSERT INTO clocks (name, description, created_at, updated_at) VALUES (?, ?, ?, ?)')
    .run(name, description, now, now);
  const clockId = Number(info.lastInsertRowid);
  const insertSlot = db.prepare(`
    INSERT INTO clock_slots (clock_id, position, slot_type, label, params_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  slots.forEach((slot, position) => {
    const type = slot.type === 'voice' ? 'voice' : 'music';
    const params = type === 'voice'
      ? { kind: slot.voiceKind || slot.kind || 'generic' }
      : {
          genres: slot.genres || [],
          tiers: slot.tiers || [],
          minEnergy: slot.minEnergy ?? null,
          maxEnergy: slot.maxEnergy ?? null,
          weight: slot.weight ?? 1
        };
    insertSlot.run(clockId, position, type, slot.label || `Slot ${position + 1}`, JSON.stringify(params), now, now);
  });
  return { id: clockId, name, slots: db.prepare('SELECT * FROM clock_slots WHERE clock_id = ? ORDER BY position').all(clockId) };
}

export function insertAlwaysOnBlock(db, overrides = {}) {
  const values = {
    name: 'Always On',
    start_minute: 0,
    end_minute: 1440,
    days_of_week: '0,1,2,3,4,5,6',
    genres_json: '[]',
    min_energy: null,
    max_energy: null,
    priority: 0,
    weight: 1,
    artist_separation_minutes: 60,
    track_gap_minutes: 120,
    clock_id: null,
    enabled: 1,
    ...overrides
  };
  const now = Date.now();
  const info = db.prepare(`
    INSERT INTO rotation_blocks
      (name, start_minute, end_minute, days_of_week, genres_json, min_energy, max_energy,
       priority, weight, artist_separation_minutes, track_gap_minutes, clock_id, enabled, created_at, updated_at)
    VALUES (@name, @start_minute, @end_minute, @days_of_week, @genres_json, @min_energy, @max_energy,
            @priority, @weight, @artist_separation_minutes, @track_gap_minutes, @clock_id, @enabled, @created_at, @updated_at)
  `).run({ ...values, created_at: now, updated_at: now });
  return db.prepare('SELECT * FROM rotation_blocks WHERE id = ?').get(Number(info.lastInsertRowid));
}
