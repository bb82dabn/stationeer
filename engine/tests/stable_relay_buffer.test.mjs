import test from 'node:test';
import assert from 'node:assert/strict';
import {
  StableRelayBuffer,
  STABLE_STARTUP_BYTES,
  STABLE_CLIENT_MAX_PENDING_BYTES,
  mp3FrameStart,
  writeStableClient,
  validStableUpstream
} from '../src/stream/stable_relay_buffer.js';

function frame(value = 0) {
  const bytes = Buffer.alloc(417, value);
  Buffer.from([0xff, 0xfb, 0x90, 0x00]).copy(bytes);
  return bytes;
}

const createBuffer = (options = {}) => new StableRelayBuffer({ delayMs: 30_000, maxBytes: 1024 * 1024, ...options });

test('relay releases audio only after its delay, exactly once', () => {
  const buffer = createBuffer();
  const chunk = Buffer.concat([frame(1), frame(2)]);
  buffer.push(chunk, 1000);
  assert.deepEqual(buffer.release(30_999), []);
  assert.equal(buffer.startupBurst(30_999).length, 0);
  assert.deepEqual(buffer.release(31_000), [chunk]);
  assert.deepEqual(buffer.release(31_100), []);
  assert.deepEqual(buffer.startupBurst(31_100), chunk);
});

test('startup burst is bounded, frame-aligned, delayed and continuous with the next broadcast', () => {
  const buffer = createBuffer();
  const eligible = Buffer.concat(Array.from({ length: 400 }, (_, i) => frame(i % 128)));
  const future = Buffer.concat([frame(99), frame(100)]);
  buffer.push(eligible.subarray(0, 173), 1000);
  buffer.push(eligible.subarray(173), 1001);
  buffer.push(future, 2000);
  buffer.release(31_001);
  const burst = buffer.startupBurst(31_001);
  assert.ok(burst.length > STABLE_STARTUP_BYTES - 417);
  assert.ok(burst.length <= STABLE_STARTUP_BYTES);
  assert.equal(mp3FrameStart(burst), 0);
  assert.deepEqual(burst, eligible.subarray(eligible.length - burst.length));
  assert.deepEqual(buffer.release(31_999), []);
  assert.deepEqual(buffer.release(32_000), [future]);
  assert.deepEqual(buffer.release(32_001), []);
});

test('history and byte caps bound retention and reset prevents old audio after reconnect', () => {
  const buffer = createBuffer({ maxBytes: 1700 });
  const chunk = Buffer.concat([frame(), frame()]);
  for (let ts = 0; ts < 10; ts++) buffer.push(chunk, ts);
  assert.ok(buffer.bytes <= 1700);
  buffer.release(30_010);
  assert.ok(buffer.startupBurst(30_010).length > 0);
  buffer.prune(41_000);
  assert.equal(buffer.bytes, 0);
  buffer.reset();
  assert.equal(buffer.bytes, 0);
  assert.deepEqual(buffer.release(100_000), []);
});

test('invalid MP3 data cannot become a startup burst', () => {
  assert.equal(mp3FrameStart(Buffer.alloc(1000, 0xff)), -1);
  const buffer = createBuffer();
  buffer.push(Buffer.from('<html>upstream unavailable</html>'), 0);
  buffer.release(30_000);
  assert.equal(buffer.startupBurst(30_000).length, 0);
});

test('slow and broken listeners are isolated and pending bytes are bounded', () => {
  const client = {
    writableLength: 0,
    destroyed: false,
    writes: [],
    write(chunk) { this.writes.push(chunk); this.writableLength += chunk.length; return false; },
    destroy() { this.destroyed = true; }
  };
  assert.equal(writeStableClient(client, Buffer.alloc(STABLE_STARTUP_BYTES)), true);
  assert.equal(writeStableClient(client, Buffer.alloc(STABLE_STARTUP_BYTES)), true);
  assert.equal(client.writableLength, STABLE_CLIENT_MAX_PENDING_BYTES);
  assert.equal(writeStableClient(client, Buffer.alloc(1)), false);
  assert.equal(client.destroyed, true);
  const good = { writableLength: 0, write() {}, destroy() { assert.fail('healthy client destroyed'); } };
  assert.equal(writeStableClient(good, frame()), true);
  const broken = { writableLength: 0, write() { throw new Error('closed'); }, destroy() { this.destroyed = true; } };
  assert.equal(writeStableClient(broken, frame()), false);
  assert.equal(broken.destroyed, true);
});

test('relay accepts only successful MP3 responses without interleaved ICY metadata', () => {
  assert.equal(validStableUpstream(200, { 'content-type': 'audio/mpeg' }), true);
  assert.equal(validStableUpstream(200, { 'content-type': 'audio/mpeg; charset=binary' }), true);
  assert.equal(validStableUpstream(404, { 'content-type': 'audio/mpeg' }), false);
  assert.equal(validStableUpstream(200, { 'content-type': 'text/html' }), false);
  assert.equal(validStableUpstream(200, { 'content-type': 'audio/mpeg', 'icy-metaint': '16000' }), false);
  assert.equal(validStableUpstream(200), false);
});
