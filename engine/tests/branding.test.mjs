import test from 'node:test';
import assert from 'node:assert/strict';
import { adminHeaders, createTestApp, insertTrack, multipartPayload, setupStation } from './helpers.mjs';
import { detectImage, writeCoverFile } from '../src/branding.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nG0AAAAASUVORK5CYII=', 'base64');

function imageUpload(buffer = PNG, filename = 'logo.png', contentType = 'image/png') {
  return multipartPayload({ fields: {}, file: { filename, contentType, buffer } });
}

test('logo and background uploads are validated, served publicly, removable, and drive branding modes', async (t) => {
  const { app, config } = await createTestApp(t);
  const session = await setupStation(app);

  const badUpload = imageUpload(Buffer.from('not an image at all'), 'logo.png', 'image/png');
  const rejected = await app.inject({
    method: 'POST',
    url: '/api/admin/station/logo',
    headers: { ...adminHeaders(session), 'content-type': badUpload.contentType },
    payload: badUpload.payload
  });
  assert.equal(rejected.statusCode, 400);

  const logoUpload = imageUpload();
  const logo = await app.inject({
    method: 'POST',
    url: '/api/admin/station/logo',
    headers: { ...adminHeaders(session), 'content-type': logoUpload.contentType },
    payload: logoUpload.payload
  });
  assert.equal(logo.statusCode, 200);
  assert.equal(logo.json().branding.hasLogo, true);
  assert.match(logo.json().branding.logoUrl, /^\/branding\/logo\?v=/);

  const publicStation = await app.inject({ method: 'GET', url: '/api/station' });
  assert.equal(publicStation.json().branding.hasLogo, true);
  const logoUrl = publicStation.json().branding.logoUrl;
  const servedLogo = await app.inject({ method: 'GET', url: logoUrl });
  assert.equal(servedLogo.statusCode, 200);
  assert.match(servedLogo.headers['content-type'], /image\/png/);
  assert.deepEqual(servedLogo.rawPayload, PNG);

  const bgUpload = imageUpload(PNG, 'background.png', 'image/png');
  const background = await app.inject({
    method: 'POST',
    url: '/api/admin/station/background',
    headers: { ...adminHeaders(session), 'content-type': bgUpload.contentType },
    payload: bgUpload.payload
  });
  assert.equal(background.statusCode, 200);
  assert.equal(background.json().branding.hasBackground, true);

  const mode = await app.inject({
    method: 'PATCH',
    url: '/api/admin/station/style',
    headers: adminHeaders(session),
    payload: { themeId: 'daylight', backgroundMode: 'photo' }
  });
  assert.equal(mode.statusCode, 200);
  assert.equal(mode.json().style.backgroundMode, 'photo');
  const afterMode = await app.inject({ method: 'GET', url: '/api/station' });
  assert.equal(afterMode.json().branding.backgroundMode, 'photo');
  assert.ok(afterMode.json().branding.backgroundUrl);

  const removeLogo = await app.inject({ method: 'DELETE', url: '/api/admin/station/logo', headers: adminHeaders(session) });
  assert.equal(removeLogo.statusCode, 200);
  assert.equal(removeLogo.json().branding.hasLogo, false);
  const missing = await app.inject({ method: 'GET', url: '/branding/logo' });
  assert.equal(missing.statusCode, 404);
  assert.equal(config.brandingDir.endsWith('/branding'), true);
});

test('embedded cover art is saved, served at a safe public URL, and returned by now-playing', async (t) => {
  const { app, config, db } = await createTestApp(t);
  await setupStation(app);
  assert.deepEqual(detectImage(PNG), { ext: '.png', mime: 'image/png' });
  const cover = await writeCoverFile(config, { common: { picture: [{ data: PNG }] } });
  assert.ok(cover);
  assert.match(cover.filename, /^cover-.*\.png$/);

  const track = insertTrack(db, config.uploadDir, { title: 'Cover Song', artist: 'Artist', duration: 60 });
  db.prepare('UPDATE tracks SET cover_filename = ?, cover_mime = ? WHERE id = ?').run(cover.filename, cover.mime, track.id);
  const now = Date.now();
  db.prepare(`
    INSERT INTO play_log (started_at, track_id, schedule_run_id, title, artist, source, duration_seconds, created_at)
    VALUES (?, ?, NULL, 'Cover Song', 'Artist', 'scheduler', 60, ?)
  `).run(now - 40_000, track.id, now - 40_000);
  const nowPlaying = app.stationeer.scheduler.getNowPlaying(now);
  assert.equal(nowPlaying.title, 'Cover Song');
  assert.equal(nowPlaying.coverUrl, `/covers/${cover.filename}`);

  const served = await app.inject({ method: 'GET', url: nowPlaying.coverUrl });
  assert.equal(served.statusCode, 200);
  assert.match(served.headers['content-type'], /image\/png/);
  assert.deepEqual(served.rawPayload, PNG);
  const traversal = await app.inject({ method: 'GET', url: '/covers/..%2Fstationeer.sqlite' });
  assert.equal(traversal.statusCode, 404);
});
