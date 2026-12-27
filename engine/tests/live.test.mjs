import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { adminHeaders, createTestApp, setupStation } from './helpers.mjs';

async function mockControlServer(t, reply = 'OK\r\nEND\r\n') {
  const commands = [];
  const server = createServer((socket) => {
    socket.on('data', (chunk) => {
      commands.push(chunk.toString('utf8'));
      socket.write(reply);
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { port: server.address().port, commands, server };
}

async function setLive(app, config, live) {
  const response = await app.inject({
    method: 'POST',
    url: '/api/internal/live-status',
    headers: { 'x-internal-token': config.internalToken },
    payload: { live, source: 'obs' }
  });
  assert.equal(response.statusCode, 200);
}

test('admin live drop calls Liquidsoap, clears live state, and requires CSRF', async (t) => {
  const control = await mockControlServer(t);
  const { app, config, db } = await createTestApp(t, {
    liquidsoapHost: '127.0.0.1',
    liquidsoapTelnetPort: control.port,
    liquidsoapControlTimeoutMs: 500
  });
  const session = await setupStation(app);
  await setLive(app, config, true);
  assert.equal(app.stationeer.scheduler.getLiveState().live, true);

  const noCsrf = await app.inject({ method: 'POST', url: '/api/admin/live/drop', headers: { cookie: session.cookie } });
  assert.equal(noCsrf.statusCode, 403);
  assert.equal(app.stationeer.scheduler.getLiveState().live, true);

  const drop = await app.inject({ method: 'POST', url: '/api/admin/live/drop', headers: adminHeaders(session) });
  assert.equal(drop.statusCode, 200);
  assert.equal(drop.json().ok, true);
  assert.equal(drop.json().response, 'OK');
  assert.equal(drop.json().live.live, false);
  assert.deepEqual(control.commands, ['live.stop\n']);
  assert.equal(app.stationeer.scheduler.getLiveState().live, false);
  const latest = db.prepare('SELECT live, source FROM live_events ORDER BY id DESC LIMIT 1').get();
  assert.deepEqual(latest, { live: 0, source: 'admin-drop' });
});

test('live drop fails closed without clearing live state when control is unavailable', async (t) => {
  const closed = createServer();
  await new Promise((resolve) => closed.listen(0, '127.0.0.1', resolve));
  const port = closed.address().port;
  await new Promise((resolve) => closed.close(resolve));

  const { app, config } = await createTestApp(t, {
    liquidsoapHost: '127.0.0.1',
    liquidsoapTelnetPort: port,
    liquidsoapControlTimeoutMs: 250
  });
  const session = await setupStation(app);
  await setLive(app, config, true);

  const drop = await app.inject({ method: 'POST', url: '/api/admin/live/drop', headers: adminHeaders(session) });
  assert.equal(drop.statusCode, 502);
  assert.equal(drop.json().ok, false);
  assert.match(drop.json().error, /control is unavailable/i);
  assert.equal(app.stationeer.scheduler.getLiveState().live, true);
});
