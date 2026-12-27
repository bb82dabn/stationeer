export const STREAM_READY_MAX_CHUNK_AGE_MS = 30_000;

export function evaluateReadiness({ databaseReady = false, relay = {}, now = Date.now(), maxChunkAgeMs = STREAM_READY_MAX_CHUNK_AGE_MS } = {}) {
  const lastChunkAgeMs = relay.lastChunkAt ? now - relay.lastChunkAt : null;
  const streamReady = relay.running === true
    && relay.primedAt > 0
    && lastChunkAgeMs !== null
    && lastChunkAgeMs >= 0
    && lastChunkAgeMs < maxChunkAgeMs;
  return {
    ready: databaseReady === true && streamReady,
    databaseReady: databaseReady === true,
    streamReady,
    streamStatus: streamReady ? 'ready' : relay.connecting ? 'connecting' : 'unavailable',
    lastChunkAgeMs
  };
}
