import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabase, initializeDatabase } from '../src/db.js';
import { MIGRATIONS, applyMigrations } from '../src/migrations.js';

test('clocks migration upgrades a version-1 station and seeds a default clock', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'stationeer-migration-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'legacy.sqlite');
  let db = openDatabase(path);
  db.exec(`
    CREATE TABLE schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at INTEGER NOT NULL
    );
  `);
  db.exec(MIGRATIONS[0].sql);
  db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (1, ?, ?)').run(MIGRATIONS[0].name, Date.now());
  const now = Date.now();
  db.prepare(`
    INSERT INTO rotation_blocks
      (name, start_minute, end_minute, days_of_week, genres_json, priority, weight,
       artist_separation_minutes, track_gap_minutes, enabled, created_at, updated_at)
    VALUES ('Legacy Block', 0, 1440, '0,1,2,3,4,5,6', '[]', 0, 1, 60, 120, 1, ?, ?)
  `).run(now, now);
  db.close();

  db = initializeDatabase(path);
  const versions = db.prepare('SELECT version, name FROM schema_migrations ORDER BY version').all();
  assert.deepEqual(versions, [
    { version: 1, name: 'core' },
    { version: 2, name: 'clocks' },
    { version: 3, name: 'integrations_and_ai_dj' },
    { version: 4, name: 'album_art_covers' }
  ]);

  const clock = db.prepare('SELECT * FROM clocks ORDER BY id LIMIT 1').get();
  assert.equal(clock.name, 'Continuous Music');
  const slot = db.prepare('SELECT * FROM clock_slots WHERE clock_id = ?').get(clock.id);
  assert.equal(slot.position, 0);
  assert.equal(slot.label, 'Any track');

  const block = db.prepare("SELECT clock_id FROM rotation_blocks WHERE name = 'Legacy Block'").get();
  assert.equal(block.clock_id, clock.id);

  const columns = new Set(db.pragma('table_info(schedule_runs)').map((column) => column.name));
  for (const name of ['clock_id', 'clock_slot_id', 'clock_slot_index', 'slot_label', 'slot_fallback']) {
    assert.equal(columns.has(name), true, `missing schedule_runs.${name}`);
  }
  assert.deepEqual(applyMigrations(db).newlyApplied, []);
  db.close();
});
