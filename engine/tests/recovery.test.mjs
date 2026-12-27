import test from 'node:test';
import assert from 'node:assert/strict';
import { adminHeaders, createTestApp, insertTrack, setupStation } from './helpers.mjs';

test('Fix my station handles missing music, turns on a disabled block, and resets a stuck default schedule', async (t) => {
  const { app, config, db } = await createTestApp(t);
  const session = await setupStation(app);

  const noCsrf = await app.inject({
    method: 'POST',
    url: '/api/admin/recover',
    headers: { cookie: session.cookie }
  });
  assert.equal(noCsrf.statusCode, 403);

  const noMusic = await app.inject({ method: 'POST', url: '/api/admin/recover', headers: adminHeaders(session) });
  assert.equal(noMusic.statusCode, 200);
  assert.equal(noMusic.json().ok, false);
  assert.equal(noMusic.json().action, 'no_music');

  insertTrack(db, config.uploadDir, { title: 'Recovery Song', artist: 'Test Artist', duration: 60 });
  db.prepare('UPDATE rotation_blocks SET enabled = 0').run();
  const repaired = await app.inject({ method: 'POST', url: '/api/admin/recover', headers: adminHeaders(session) });
  assert.equal(repaired.statusCode, 200);
  assert.equal(repaired.json().ok, true);
  assert.ok(repaired.json().queued > 0);
  assert.equal(repaired.json().repairs.some((line) => /automatic play/i.test(line)), true);

  db.prepare(`
    UPDATE rotation_blocks
       SET enabled = 1, genres_json = '["No Such Genre"]', clock_id = (SELECT id FROM clocks ORDER BY id LIMIT 1)
  `).run();
  db.prepare('DELETE FROM schedule_runs').run();
  const reset = await app.inject({ method: 'POST', url: '/api/admin/recover', headers: adminHeaders(session) });
  assert.equal(reset.statusCode, 200);
  assert.equal(reset.json().ok, true);
  assert.ok(reset.json().queued > 0);
  assert.equal(reset.json().repairs.some((line) => /Reset the default schedule/i.test(line)), true);
  const block = db.prepare("SELECT genres_json, clock_id, min_energy, max_energy FROM rotation_blocks WHERE name = 'Always On'").get();
  assert.deepEqual(block, { genres_json: '[]', clock_id: null, min_energy: null, max_energy: null });
});
