import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateReadiness, STREAM_READY_MAX_CHUNK_AGE_MS } from '../src/readiness.js';

const now = 1_000_000;

function evaluate({ relay = {}, ...overrides } = {}) {
  return evaluateReadiness({
    databaseReady: true,
    relay: {
      running: true,
      connecting: false,
      primedAt: now - 60_000,
      lastChunkAt: now - 1_000,
      ...relay
    },
    now,
    ...overrides
  });
}

test('readiness fails while the stable relay is unprimed', () => {
  const result = evaluate({ relay: { primedAt: 0 } });
  assert.equal(result.ready, false);
  assert.equal(result.streamReady, false);
  assert.equal(result.streamStatus, 'unavailable');
});

test('readiness fails when the latest Icecast chunk is stale', () => {
  const result = evaluate({ relay: { lastChunkAt: now - STREAM_READY_MAX_CHUNK_AGE_MS } });
  assert.equal(result.ready, false);
  assert.equal(result.streamReady, false);
  assert.equal(result.lastChunkAgeMs, STREAM_READY_MAX_CHUNK_AGE_MS);
});

test('readiness fails when the database is unavailable', () => {
  const result = evaluate({ databaseReady: false });
  assert.equal(result.ready, false);
  assert.equal(result.databaseReady, false);
  assert.equal(result.streamReady, true);
});

test('readiness reports a connecting relay without becoming ready', () => {
  const result = evaluate({ relay: { running: false, connecting: true } });
  assert.equal(result.ready, false);
  assert.equal(result.streamStatus, 'connecting');
});

test('readiness succeeds only with the database and recent primed relay data', () => {
  const result = evaluate();
  assert.deepEqual(result, {
    ready: true,
    databaseReady: true,
    streamReady: true,
    streamStatus: 'ready',
    lastChunkAgeMs: 1_000
  });
});
