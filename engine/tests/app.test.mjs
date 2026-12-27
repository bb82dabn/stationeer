import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import {
  adminHeaders,
  cookieFrom,
  createTestApp,
  makeWav,
  multipartPayload,
  setupStation
} from './helpers.mjs';

test('first-run setup, session security, login, and CSRF protection', async (t) => {
  const { app } = await createTestApp(t);

  const before = await app.inject({ method: 'GET', url: '/api/setup/status' });
  assert.equal(before.statusCode, 200);
  assert.deepEqual(before.json(), { setupRequired: true });

  const wrongToken = await app.inject({
    method: 'POST',
    url: '/api/setup',
    payload: { token: 'wrong', username: 'admin', password: 'correct-horse-battery-staple', stationName: 'Test FM' }
  });
  assert.equal(wrongToken.statusCode, 403);

  const shortPassword = await app.inject({
    method: 'POST',
    url: '/api/setup',
    payload: { token: 'b'.repeat(24), username: 'admin', password: 'short', stationName: 'Test FM' }
  });
  assert.equal(shortPassword.statusCode, 400);

  const session = await setupStation(app);
  assert.equal(session.response.statusCode, 201);
  assert.ok(session.cookie);
  assert.ok(session.csrfToken);
  assert.equal(session.json.user.role, 'admin');

  const secondSetup = await setupStation(app);
  assert.equal(secondSetup.response.statusCode, 409);

  const me = await app.inject({ method: 'GET', url: '/api/me', headers: { cookie: session.cookie } });
  assert.equal(me.statusCode, 200);
  assert.equal(me.json().user.username, 'admin');

  const unauthenticated = await app.inject({ method: 'GET', url: '/api/admin/status' });
  assert.equal(unauthenticated.statusCode, 401);

  const csrfMissing = await app.inject({
    method: 'POST',
    url: '/api/admin/rotation',
    headers: { cookie: session.cookie },
    payload: { name: 'No CSRF' }
  });
  assert.equal(csrfMissing.statusCode, 403);

  const logoutWithoutCsrf = await app.inject({
    method: 'POST',
    url: '/api/logout',
    headers: { cookie: session.cookie }
  });
  assert.equal(logoutWithoutCsrf.statusCode, 403);

  const logout = await app.inject({
    method: 'POST',
    url: '/api/logout',
    headers: adminHeaders(session)
  });
  assert.equal(logout.statusCode, 200);

  const meAfterLogout = await app.inject({ method: 'GET', url: '/api/me', headers: { cookie: session.cookie } });
  assert.equal(meAfterLogout.statusCode, 401);

  const badLogin = await app.inject({
    method: 'POST',
    url: '/api/login',
    payload: { username: 'admin', password: 'not-the-password' }
  });
  assert.equal(badLogin.statusCode, 401);

  const login = await app.inject({
    method: 'POST',
    url: '/api/login',
    payload: { username: 'admin', password: 'correct-horse-battery-staple' }
  });
  assert.equal(login.statusCode, 200);
  assert.ok(cookieFrom(login));
  assert.ok(login.json().csrfToken);
});

test('public pages, admin redirect, CSP, and setup defaults are safe for HTTP installs', async (t) => {
  const { app, config } = await createTestApp(t);
  const root = await app.inject({ method: 'GET', url: '/' });
  assert.equal(root.statusCode, 200);
  assert.match(root.headers['content-type'], /text\/html/);
  assert.match(root.body, /Stationeer/);
  assert.equal(root.headers['strict-transport-security'], undefined);
  assert.doesNotMatch(root.headers['content-security-policy'], /upgrade-insecure-requests/);

  const adminRedirect = await app.inject({ method: 'GET', url: '/admin' });
  assert.equal(adminRedirect.statusCode, 302);
  assert.equal(adminRedirect.headers.location, '/admin.html');
  const adminPage = await app.inject({ method: 'GET', url: '/admin.html' });
  assert.equal(adminPage.statusCode, 200);
  assert.match(adminPage.body, /Station admin/);
  const script = await app.inject({ method: 'GET', url: '/admin.js' });
  assert.equal(script.statusCode, 200);
  assert.match(script.headers['content-type'], /javascript/);

  const session = await setupStation(app, { publicUrl: '' });
  assert.equal(session.response.statusCode, 201);
  assert.equal(session.json.station.publicUrl, config.publicSiteUrl);
});

test('library upload creates metadata, rotation API validates, and internal playout protects tokens', async (t) => {
  const { app, config, db } = await createTestApp(t);
  const session = await setupStation(app);

  const textUpload = multipartPayload({
    fields: {},
    file: { filename: 'notes.txt', contentType: 'text/plain', buffer: Buffer.from('not audio') }
  });
  const rejected = await app.inject({
    method: 'POST',
    url: '/api/admin/tracks',
    headers: { ...adminHeaders(session), 'content-type': textUpload.contentType },
    payload: textUpload.payload
  });
  assert.equal(rejected.statusCode, 400);

  const wav = makeWav({ seconds: 60 });
  const upload = multipartPayload({
    fields: {
      title: 'First Track',
      artist: 'Test Artist',
      genre: 'Electronic',
      energy: '70',
      tier: 'Power',
      rotation_weight: '1.5'
    },
    file: { filename: 'first.wav', contentType: 'audio/wav', buffer: wav }
  });
  const uploadResponse = await app.inject({
    method: 'POST',
    url: '/api/admin/tracks',
    headers: { ...adminHeaders(session), 'content-type': upload.contentType },
    payload: upload.payload
  });
  assert.equal(uploadResponse.statusCode, 200 + 1);
  const uploaded = uploadResponse.json().track;
  assert.equal(uploaded.title, 'First Track');
  assert.equal(uploaded.artist, 'Test Artist');
  assert.equal(uploaded.genre, 'Electronic');
  assert.equal(uploaded.energy, 70);
  assert.equal(uploaded.tier, 'Power');
  assert.equal(uploaded.rotationWeight, 1.5);
  assert.ok(Math.abs(uploaded.durationSeconds - 60) < 1);
  assert.ok(uploadResponse.json().queue.generated > 20);
  assert.equal(readdirSync(config.uploadDir).filter((name) => name.endsWith('.wav')).length, 1);

  const tracksResponse = await app.inject({ method: 'GET', url: '/api/admin/tracks', headers: { cookie: session.cookie } });
  assert.equal(tracksResponse.statusCode, 200);
  assert.equal(tracksResponse.json().tracks.length, 1);

  const invalidPatch = await app.inject({
    method: 'PATCH',
    url: `/api/admin/tracks/${uploaded.id}`,
    headers: adminHeaders(session),
    payload: { rotation_weight: 0 }
  });
  assert.equal(invalidPatch.statusCode, 400);

  const patch = await app.inject({
    method: 'PATCH',
    url: `/api/admin/tracks/${uploaded.id}`,
    headers: adminHeaders(session),
    payload: { title: 'Renamed Track', rotation_weight: 2, active: true }
  });
  assert.equal(patch.statusCode, 200);
  assert.equal(patch.json().track.title, 'Renamed Track');
  assert.equal(patch.json().track.rotationWeight, 2);

  const queueResponse = await app.inject({ method: 'GET', url: '/api/admin/queue?limit=100', headers: { cookie: session.cookie } });
  assert.equal(queueResponse.statusCode, 200);
  const queued = queueResponse.json().queue;
  assert.ok(queued.length > 20);
  assert.ok(queued.every((row) => row.title === 'Renamed Track'));
  assert.equal(queued[0].clockName, 'Continuous Music');
  assert.equal(queued[0].slotLabel, 'Any track');
  assert.equal(queued[0].slotFallback, false);
  const firstStart = queued[0].scheduledStart;
  for (let i = 1; i < queued.length; i++) {
    assert.ok(queued[i].scheduledStart >= queued[i - 1].scheduledEnd - 1);
  }
  assert.ok(firstStart > 0);

  const invalidBlock = await app.inject({
    method: 'POST',
    url: '/api/admin/rotation',
    headers: adminHeaders(session),
    payload: { name: 'Broken', start_minute: 100, end_minute: 100, days: [1], genres: [] }
  });
  assert.equal(invalidBlock.statusCode, 400);

  const createBlock = await app.inject({
    method: 'POST',
    url: '/api/admin/rotation',
    headers: adminHeaders(session),
    payload: {
      name: 'Evening Electronic',
      start_minute: 1080,
      end_minute: 1200,
      days: [0, 1, 2, 3, 4, 5, 6],
      genres: ['Electronic'],
      priority: 5,
      weight: 2,
      artist_separation_minutes: 30,
      track_gap_minutes: 90,
      enabled: true
    }
  });
  assert.equal(createBlock.statusCode, 201);
  assert.equal(createBlock.json().block.priority, 5);
  assert.deepEqual(createBlock.json().block.genres, ['Electronic']);

  const rotationList = await app.inject({ method: 'GET', url: '/api/admin/rotation', headers: { cookie: session.cookie } });
  assert.equal(rotationList.json().blocks.length, 2);

  const noToken = await app.inject({ method: 'GET', url: '/api/internal/next-track' });
  assert.equal(noToken.statusCode, 401);

  const next = await app.inject({
    method: 'GET',
    url: '/api/internal/next-track',
    headers: { 'x-internal-token': config.internalToken }
  });
  assert.equal(next.statusCode, 200);
  assert.match(next.body, /^annotate:/);
  assert.match(next.body, /title="Renamed Track"/);
  const runId = Number(next.body.match(/schedule_run_id="(\d+)"/)[1]);
  assert.ok(runId > 0);

  const secondNext = await app.inject({
    method: 'GET',
    url: '/api/internal/next-track',
    headers: { 'x-internal-token': config.internalToken }
  });
  assert.equal(secondNext.statusCode, 404);

  const trackChange = await app.inject({
    method: 'POST',
    url: '/api/internal/track-change',
    headers: { 'x-internal-token': config.internalToken },
    payload: { schedule_run_id: String(runId), title: 'Renamed Track', artist: 'Test Artist', source: 'scheduler' }
  });
  assert.equal(trackChange.statusCode, 200);
  assert.equal(trackChange.json().ok, true);
  assert.ok(trackChange.json().play_log_id);

  const duplicate = await app.inject({
    method: 'POST',
    url: '/api/internal/track-change',
    headers: { 'x-internal-token': config.internalToken },
    payload: { schedule_run_id: runId, title: 'Renamed Track', artist: 'Test Artist', source: 'scheduler' }
  });
  assert.equal(duplicate.json().duplicate, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM play_log').get().n, 1);
  assert.equal(db.prepare('SELECT played_at FROM schedule_runs WHERE id = ?').get(runId).played_at > 0, true);

  const station = await app.inject({ method: 'GET', url: '/api/station' });
  assert.equal(station.statusCode, 200);
  assert.equal(station.json().name, 'Test FM');
  assert.equal(station.json().streamUrl, '/stream-stable');
  assert.equal(station.json().setupRequired, false);

  const streamWarmup = await app.inject({ method: 'GET', url: '/stream-stable' });
  assert.equal(streamWarmup.statusCode, 503);
  assert.match(streamWarmup.body, /warming up/i);

  const live = await app.inject({
    method: 'POST',
    url: '/api/internal/live-status',
    headers: { 'x-internal-token': config.internalToken },
    payload: { live: true, source: 'obs' }
  });
  assert.equal(live.statusCode, 200);
  assert.equal(live.json().live, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM live_events').get().n >= 1, true);

  const health = await app.inject({ method: 'GET', url: '/readyz' });
  assert.equal(health.statusCode, 503);
  assert.equal(health.json().database, 'ready');
});
