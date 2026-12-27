import test from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  createSchedulerFixture,
  insertAlwaysOnBlock,
  insertTrack
} from './helpers.mjs';
import { buildAnnotation, escapeAnnotation, isBlockActive } from '../src/scheduler/index.js';

const NOW = Date.UTC(2026, 0, 1, 12, 0, 0);
const MINUTE = 60_000;

test('scheduler generates an alternating horizon and playout/state callbacks stay idempotent', (t) => {
  const { config, db, scheduler } = createSchedulerFixture(t);
  insertAlwaysOnBlock(db);
  const a = insertTrack(db, config.uploadDir, { title: 'Track A', artist: 'Artist A', duration: 60 });
  const b = insertTrack(db, config.uploadDir, { title: 'Track B', artist: 'Artist B', duration: 60 });

  const result = scheduler.rebuildQueue(NOW);
  assert.equal(result.generated, 60);
  assert.equal(result.deleted, 0);

  const rows = db.prepare('SELECT * FROM schedule_runs ORDER BY scheduled_start ASC, id ASC').all();
  assert.equal(rows.length, 60);
  assert.equal(rows[0].scheduled_start, NOW);
  assert.equal(rows.at(-1).scheduled_end, NOW + 60 * MINUTE);
  for (let i = 0; i < rows.length; i++) {
    if (i > 0) {
      assert.notEqual(rows[i].track_id, rows[i - 1].track_id);
      assert.equal(rows[i].scheduled_start, rows[i - 1].scheduled_end);
    }
  }
  assert.deepEqual(new Set(rows.map((row) => row.track_id)), new Set([a.id, b.id]));

  const first = scheduler.nextTrack(NOW);
  assert.ok(first);
  assert.equal(first.scheduleRunId, rows[0].id);
  assert.equal(first.trackId, a.id);
  assert.match(first.body, /^annotate:title="Track A",artist="Artist A",source="scheduler"/);
  assert.match(first.body, new RegExp(`schedule_run_id="${rows[0].id}"`));
  assert.equal(scheduler.nextTrack(NOW), null);
  assert.ok(db.prepare('SELECT served_at FROM schedule_runs WHERE id = ?').get(rows[0].id).served_at >= NOW);

  const change = scheduler.handleTrackChange({
    schedule_run_id: String(rows[0].id),
    title: 'Track A',
    artist: 'Artist A',
    source: 'scheduler'
  }, NOW + 500);
  assert.equal(change.ok, true);
  assert.ok(change.play_log_id);
  const duplicate = scheduler.handleTrackChange({
    schedule_run_id: rows[0].id,
    title: 'Track A',
    artist: 'Artist A',
    source: 'scheduler'
  }, NOW + 900);
  assert.deepEqual(duplicate, { ok: true, duplicate: true, play_log_id: change.play_log_id });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM play_log').get().n, 1);
  assert.equal(db.prepare('SELECT play_count, last_played_at FROM tracks WHERE id = ?').get(a.id).play_count, 1);
  assert.equal(db.prepare('SELECT played_at FROM schedule_runs WHERE id = ?').get(rows[0].id).played_at, NOW + 500);

  const unknown = scheduler.handleTrackChange({ schedule_run_id: 999999, title: 'Ghost' }, NOW);
  assert.deepEqual(unknown, { ok: true, ignored: 'unknown-schedule-run' });

  const second = scheduler.nextTrack(NOW + 60_000);
  assert.ok(second);
  assert.equal(second.trackId, b.id);
  assert.equal(second.scheduleRunId, rows[1].id);

  const nowPlaying = scheduler.getNowPlaying(NOW + 500 + 35_000);
  assert.equal(nowPlaying.live, false);
  assert.equal(nowPlaying.title, 'Track A');
  assert.equal(nowPlaying.artist, 'Artist A');

  scheduler.setLiveState(true, 'obs', NOW + 10_000);
  assert.equal(scheduler.getNowPlaying(NOW + 35_000 + 10_000).live, true);
  assert.equal(scheduler.getNowPlaying(NOW + 35_000 + 9_999).live, false);
  scheduler.setLiveState(false, 'obs', NOW + 20_000);
  const unchanged = scheduler.setLiveState(false, 'obs', NOW + 21_000);
  assert.equal(unchanged.changed, false);
});

test('rebuild protects served rows and the eight-minute lead window', (t) => {
  const { config, db, scheduler } = createSchedulerFixture(t);
  insertAlwaysOnBlock(db);
  insertTrack(db, config.uploadDir, { title: 'Track A', artist: 'Artist A', duration: 60 });
  insertTrack(db, config.uploadDir, { title: 'Track B', artist: 'Artist B', duration: 60 });
  scheduler.rebuildQueue(NOW);

  const before = db.prepare('SELECT * FROM schedule_runs ORDER BY scheduled_start ASC, id ASC').all();
  const first = before[0];
  const insideLead = before.find((row) => row.scheduled_start === NOW + 7 * MINUTE);
  const atBoundary = before.find((row) => row.scheduled_start === NOW + 8 * MINUTE);
  assert.ok(insideLead);
  assert.ok(atBoundary);
  db.prepare('UPDATE schedule_runs SET served_at = ? WHERE id = ?').run(NOW, first.id);

  const rebuilt = scheduler.rebuildQueue(NOW);
  assert.ok(rebuilt.deleted >= 1);
  assert.ok(rebuilt.generated > 0);

  const served = db.prepare('SELECT served_at FROM schedule_runs WHERE id = ?').get(first.id);
  assert.equal(served.served_at, NOW);
  assert.ok(db.prepare('SELECT 1 AS present FROM schedule_runs WHERE id = ?').get(insideLead.id));
  assert.equal(db.prepare('SELECT 1 AS present FROM schedule_runs WHERE id = ?').get(atBoundary.id), undefined);

  const after = db.prepare(`
    SELECT * FROM schedule_runs
     WHERE played_at IS NULL AND skipped_at IS NULL
     ORDER BY scheduled_start ASC, id ASC
  `).all();
  for (let i = 1; i < after.length; i++) {
    assert.equal(after[i].scheduled_start, after[i - 1].scheduled_end);
  }
  assert.equal(after.find((row) => row.scheduled_start === NOW + 8 * MINUTE)?.track_id !== undefined, true);
});

test('missing audio files are skipped and never served to playout', (t) => {
  const { config, db, scheduler } = createSchedulerFixture(t);
  insertAlwaysOnBlock(db);
  const track = insertTrack(db, config.uploadDir, { title: 'Missing', artist: 'Nobody', duration: 60 });
  scheduler.rebuildQueue(NOW);
  rmSync(join(config.uploadDir, track.filename));
  assert.equal(scheduler.nextTrack(NOW), null);
  const rows = db.prepare('SELECT served_at, skipped_at, skip_reason FROM schedule_runs ORDER BY scheduled_start, id').all();
  assert.equal(rows[0].served_at, null);
  assert.equal(rows[0].skip_reason, 'audio file missing');
  assert.ok(rows[0].skipped_at !== null);
  assert.ok(rows.slice(1).every((row) => row.served_at === null));
});

test('empty libraries do not create queue rows', (t) => {
  const { db, scheduler } = createSchedulerFixture(t);
  insertAlwaysOnBlock(db);
  const result = scheduler.rebuildQueue(NOW);
  assert.equal(result.generated, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM schedule_runs').get().n, 0);
  assert.equal(scheduler.nextTrack(NOW), null);
});

test('annotation escaping and overnight block windows follow station-local time', () => {
  const track = { title: 'A "quoted" \\ title\nline', artist: 'Artist', filename: 'abc.mp3' };
  const annotation = buildAnnotation(track, 42, '/uploads/abc.mp3');
  assert.match(annotation, /title="A \\"quoted\\" \\\\ title line"/);
  assert.equal(escapeAnnotation('a\nb'), 'a b');
  assert.match(annotation, new RegExp('schedule_run_id="42".*:/uploads/abc\\.mp3\\n'));

  const overnight = { start_minute: 22 * 60, end_minute: 6 * 60, days_of_week: '5' };
  assert.equal(isBlockActive(overnight, 5, 23 * 60), true);
  assert.equal(isBlockActive(overnight, 6, 5 * 60), true);
  assert.equal(isBlockActive(overnight, 6, 7 * 60), false);
  assert.equal(isBlockActive(overnight, 4, 23 * 60), false);
  assert.equal(isBlockActive({ start_minute: 600, end_minute: 720, days_of_week: '1,2' }, 1, 660), true);
  assert.equal(isBlockActive({ start_minute: 600, end_minute: 720, days_of_week: '1,2' }, 1, 720), false);
});
