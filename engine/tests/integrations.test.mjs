import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, writeFileSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { adminHeaders, createTestApp, makeWav, setupStation } from './helpers.mjs';

async function startJsonServer(t, handler) {
  const server = createServer(handler);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

test('Lidarr settings encrypt the API key, test the connection, and never return secrets', async (t) => {
  let seenKey = null;
  const lidarr = await startJsonServer(t, (req, res) => {
    seenKey = req.headers['x-api-key'] || null;
    if (req.url === '/api/v1/system/status' && seenKey === 'lidarr-super-secret') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ version: '2.5.0.1234', instanceName: 'Home Lidarr', branch: 'master' }));
      return;
    }
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ message: 'Unauthorized' }));
  });

  const { app, db } = await createTestApp(t);
  const session = await setupStation(app);

  const noCsrf = await app.inject({
    method: 'PATCH',
    url: '/api/admin/integrations/lidarr',
    headers: { cookie: session.cookie },
    payload: { url: lidarr.url, apiKey: 'lidarr-super-secret' }
  });
  assert.equal(noCsrf.statusCode, 403);

  const save = await app.inject({
    method: 'PATCH',
    url: '/api/admin/integrations/lidarr',
    headers: adminHeaders(session),
    payload: { url: lidarr.url, enabled: true, apiKey: 'lidarr-super-secret' }
  });
  assert.equal(save.statusCode, 200);
  assert.equal(save.json().lidarr.url, lidarr.url);
  assert.equal(save.json().lidarr.enabled, true);
  assert.equal(save.json().lidarr.apiKeyConfigured, true);
  assert.equal('apiKey' in save.json().lidarr, false);

  const stored = db.prepare("SELECT * FROM secret_settings WHERE key = 'integrations.lidarr.apiKey'").get();
  assert.ok(stored);
  assert.equal(stored.ciphertext.includes('lidarr-super-secret'), false);
  assert.equal(JSON.stringify(stored).includes('lidarr-super-secret'), false);

  const get = await app.inject({ method: 'GET', url: '/api/admin/integrations', headers: { cookie: session.cookie } });
  assert.equal(get.statusCode, 200);
  assert.equal(JSON.stringify(get.json()).includes('lidarr-super-secret'), false);
  assert.equal(get.json().lidarr.apiKeyConfigured, true);

  const testConnection = await app.inject({
    method: 'POST',
    url: '/api/admin/integrations/lidarr/test',
    headers: adminHeaders(session)
  });
  assert.equal(testConnection.statusCode, 200);
  assert.equal(testConnection.json().ok, true);
  assert.equal(testConnection.json().instanceName, 'Home Lidarr');
  assert.equal(testConnection.json().version, '2.5.0.1234');
  assert.equal(seenKey, 'lidarr-super-secret');

  const invalidUrl = await app.inject({
    method: 'PATCH',
    url: '/api/admin/integrations/lidarr',
    headers: adminHeaders(session),
    payload: { url: 'ftp://bad.example' }
  });
  assert.equal(invalidUrl.statusCode, 400);
});

test('acquisition inbox scans Lidarr/watch folders, dedupes by hash, approves into the library, and preserves source files', async (t) => {
  const { app, config, db } = await createTestApp(t);
  const session = await setupStation(app);
  const lidarrDir = join(config.importDir, 'lidarr');
  mkdirSync(lidarrDir, { recursive: true });
  const source = join(lidarrDir, 'first-signal.wav');
  writeFileSync(source, makeWav({ seconds: 45 }));

  const scan = await app.stationeer.importer.scanOnce();
  assert.equal(scan.discovered, 1);
  assert.equal(scan.pending, 1);

  const list = await app.inject({ method: 'GET', url: '/api/admin/imports?limit=100', headers: { cookie: session.cookie } });
  assert.equal(list.statusCode, 200);
  const pending = list.json().imports.find((item) => item.status === 'pending');
  assert.ok(pending);
  assert.equal(pending.relativePath, 'lidarr/first-signal.wav');
  assert.equal(pending.sourceType, 'lidarr');
  assert.ok(pending.contentHash);
  assert.equal(pending.title, 'first-signal');

  const approve = await app.inject({
    method: 'POST',
    url: `/api/admin/imports/${pending.id}/approve`,
    headers: adminHeaders(session)
  });
  assert.equal(approve.statusCode, 200);
  assert.equal(approve.json().track.sourceType, 'lidarr');
  const trackRow = db.prepare('SELECT * FROM tracks WHERE id = ?').get(approve.json().track.id);
  assert.equal(trackRow.content_hash, pending.contentHash);
  assert.equal(trackRow.source_path, source);
  assert.equal(existsSync(join(config.uploadDir, trackRow.filename)), true);
  assert.equal(existsSync(source), true);

  const library = await app.inject({ method: 'GET', url: '/api/admin/tracks', headers: { cookie: session.cookie } });
  assert.equal(library.json().tracks.length, 1);
  assert.equal(library.json().tracks[0].title, 'first-signal');

  const duplicateSource = join(lidarrDir, 'first-signal-copy.wav');
  copyFileSync(source, duplicateSource);
  const scanDuplicate = await app.stationeer.importer.scanOnce();
  assert.equal(scanDuplicate.duplicates, 1);
  const afterDuplicate = await app.inject({ method: 'GET', url: '/api/admin/imports?limit=100', headers: { cookie: session.cookie } });
  const duplicate = afterDuplicate.json().imports.find((item) => item.relativePath === 'lidarr/first-signal-copy.wav');
  assert.ok(duplicate);
  assert.equal(duplicate.status, 'duplicate');
  assert.equal(duplicate.duplicateTrackId, approve.json().track.id);
  assert.equal(existsSync(duplicateSource), true);

  const reject = await app.inject({
    method: 'POST',
    url: `/api/admin/imports/${duplicate.id}/reject`,
    headers: adminHeaders(session)
  });
  assert.equal(reject.statusCode, 200);
  assert.equal(reject.json().import.status, 'rejected');
  assert.equal(existsSync(duplicateSource), true);

  writeFileSync(join(lidarrDir, 'broken.mp3'), 'not audio');
  const scanBroken = await app.stationeer.importer.scanOnce();
  assert.equal(scanBroken.failed, 1);
  const afterBroken = await app.inject({ method: 'GET', url: '/api/admin/imports?limit=100', headers: { cookie: session.cookie } });
  const failed = afterBroken.json().imports.find((item) => item.relativePath === 'lidarr/broken.mp3');
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /not readable audio|could not determine audio duration/i);

  const enableAuto = await app.inject({
    method: 'PATCH',
    url: '/api/admin/integrations/import',
    headers: adminHeaders(session),
    payload: { autoApprove: true }
  });
  assert.equal(enableAuto.statusCode, 200);
  assert.equal(enableAuto.json().import.autoApprove, true);

  writeFileSync(join(config.importDir, 'auto-approved.wav'), makeWav({ seconds: 30, frequency: 550 }));
  const scanAuto = await app.stationeer.importer.scanOnce();
  assert.equal(scanAuto.approved, 1);
  assert.equal(scanAuto.pending, 0);
  const tracksAfterAuto = db.prepare("SELECT COUNT(*) AS n FROM tracks WHERE source_type IN ('watch_folder', 'lidarr')").get().n;
  assert.equal(tracksAfterAuto, 2);
});
