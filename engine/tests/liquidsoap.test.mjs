import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { liqCommand } from '../src/liquidsoap.js';

async function listen(server, t) {
  const sockets = new Set();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise((resolve) => {
    for (const socket of sockets) socket.destroy();
    server.close(resolve);
  }));
  return server.address().port;
}

test('liqCommand sends one command and accepts an END-terminated response', async (t) => {
  let received = '';
  const server = createServer((socket) => {
    socket.on('data', (chunk) => {
      received += chunk.toString('utf8');
      if (received.includes('\n')) socket.write('OK\r\nEND\r\n');
    });
  });
  const port = await listen(server, t);
  const response = await liqCommand('127.0.0.1', port, 'live.stop', 1000);
  assert.equal(response, 'OK');
  assert.equal(received, 'live.stop\n');
});

test('liqCommand rejects ERROR responses, incomplete responses, timeouts, and unsafe input', async (t) => {
  const errorServer = createServer((socket) => {
    socket.once('data', () => socket.write('ERROR: no such source\r\nEND\r\n'));
  });
  const errorPort = await listen(errorServer, t);
  await assert.rejects(liqCommand('127.0.0.1', errorPort, 'live.stop', 1000), /rejected the command/);

  const incompleteServer = createServer((socket) => {
    socket.once('data', () => socket.end('partial'));
  });
  const incompletePort = await listen(incompleteServer, t);
  await assert.rejects(liqCommand('127.0.0.1', incompletePort, 'live.stop', 1000), /incomplete/);

  const silentServer = createServer(() => {});
  const silentPort = await listen(silentServer, t);
  await assert.rejects(liqCommand('127.0.0.1', silentPort, 'live.stop', 80), /timeout/);

  await assert.rejects(liqCommand('bad\nhost', 1234, 'live.stop'), /invalid Liquidsoap control host/);
  await assert.rejects(liqCommand('127.0.0.1', 0, 'live.stop'), /invalid Liquidsoap control port/);
  await assert.rejects(liqCommand('127.0.0.1', 1234, 'live.stop\nshutdown'), /invalid Liquidsoap control command/);
});
