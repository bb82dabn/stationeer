import http from 'node:http';
import { StableRelayBuffer, writeStableClient, validStableUpstream } from './stable_relay_buffer.js';
import { STREAM_READY_MAX_CHUNK_AGE_MS } from '../readiness.js';

export function createStableRelay({ config, logger = null }) {
  const delayMs = config.stableStreamDelayMs;
  const url = new URL(config.icecastUrl);
  const relay = {
    clients: new Set(),
    audioBuffer: new StableRelayBuffer({ delayMs, maxBytes: config.stableRelay.maxBytes }),
    upstream: null,
    response: null,
    responseHeaders: {},
    running: false,
    connecting: false,
    stopped: true,
    pumpTimer: null,
    reconnectTimer: null,
    lastChunkAt: 0,
    primedAt: 0
  };

  function headers() {
    const upstreamHeaders = relay.responseHeaders || {};
    return {
      'Content-Type': upstreamHeaders['content-type'] || 'audio/mpeg',
      'Cache-Control': 'no-cache, no-store',
      'X-Accel-Buffering': 'no',
      'X-Stationeer-Stream-Mode': 'stable',
      'X-Stationeer-Stable-Delay': String(Math.round(delayMs / 1000)),
      ...(upstreamHeaders['icy-br'] ? { 'icy-br': upstreamHeaders['icy-br'] } : {}),
      ...(upstreamHeaders['ice-audio-info'] ? { 'ice-audio-info': upstreamHeaders['ice-audio-info'] } : {})
    };
  }

  function disconnectClients() {
    for (const client of Array.from(relay.clients)) client.destroy();
    relay.clients.clear();
  }

  function pump() {
    for (const chunk of relay.audioBuffer.release(Date.now())) {
      if (!relay.primedAt) relay.primedAt = Date.now();
      for (const client of Array.from(relay.clients)) {
        if (!writeStableClient(client, chunk)) relay.clients.delete(client);
      }
    }
  }

  function ensurePump() {
    if (relay.pumpTimer) return;
    relay.pumpTimer = setInterval(pump, 100);
    relay.pumpTimer.unref?.();
  }

  function clearUpstream() {
    const response = relay.response;
    const upstream = relay.upstream;
    relay.response = null;
    relay.upstream = null;
    response?.destroy?.();
    upstream?.destroy?.();
  }

  function scheduleReconnect(reason) {
    if (relay.stopped || relay.reconnectTimer) return;
    relay.running = false;
    relay.connecting = false;
    relay.primedAt = 0;
    relay.lastChunkAt = 0;
    relay.audioBuffer.reset();
    clearUpstream();
    disconnectClients();
    relay.reconnectTimer = setTimeout(() => {
      relay.reconnectTimer = null;
      connect(reason);
    }, config.stableRelay.reconnectMs);
    relay.reconnectTimer.unref?.();
  }

  function connect(reason = 'stable relay start') {
    if (relay.stopped || relay.running || relay.connecting || relay.reconnectTimer) return;
    relay.connecting = true;
    ensurePump();
    const upstream = http.request({
      hostname: url.hostname,
      port: Number(url.port || (url.protocol === 'https:' ? 443 : 80)),
      path: config.icecastMount,
      method: 'GET',
      headers: { 'User-Agent': 'Stationeer-StableRelay/0.1', 'Icy-MetaData': '0' }
    }, (res) => {
      if (relay.upstream !== upstream) {
        res.destroy();
        return;
      }
      if (!validStableUpstream(res.statusCode, res.headers)) {
        logger?.warn?.({ statusCode: res.statusCode }, '[relay] rejected non-MP3 Icecast response');
        res.destroy();
        scheduleReconnect('invalid upstream');
        return;
      }
      relay.response = res;
      relay.responseHeaders = res.headers || {};
      relay.running = true;
      relay.connecting = false;
      res.on('data', (chunk) => {
        if (relay.response !== res) return;
        relay.lastChunkAt = Date.now();
        relay.audioBuffer.push(chunk, relay.lastChunkAt);
      });
      res.on('close', () => {
        if (relay.response === res) scheduleReconnect('upstream closed');
      });
      res.on('error', (err) => {
        if (relay.response !== res) return;
        logger?.warn?.({ err }, '[relay] upstream response error');
        scheduleReconnect('upstream response error');
      });
    });
    relay.upstream = upstream;
    upstream.setTimeout(15_000, () => {
      if (relay.upstream === upstream) scheduleReconnect('upstream timeout');
    });
    upstream.on('error', (err) => {
      if (relay.upstream !== upstream) return;
      logger?.debug?.({ err, reason }, '[relay] Icecast connection failed');
      scheduleReconnect('request error');
    });
    upstream.end();
  }

  function start() {
    relay.stopped = false;
    connect('startup');
  }

  function stop() {
    relay.stopped = true;
    if (relay.pumpTimer) clearInterval(relay.pumpTimer);
    if (relay.reconnectTimer) clearTimeout(relay.reconnectTimer);
    if (relay.reconnectTimer) clearTimeout(relay.reconnectTimer);
    relay.pumpTimer = null;
    relay.reconnectTimer = null;
    clearUpstream();
    disconnectClients();
    relay.running = false;
    relay.connecting = false;
    relay.primedAt = 0;
    relay.lastChunkAt = 0;
    relay.audioBuffer.reset();
  }

  function isPrimed(now = Date.now()) {
    return relay.primedAt > 0
      && relay.running
      && relay.lastChunkAt > 0
      && now - relay.lastChunkAt < STREAM_READY_MAX_CHUNK_AGE_MS;
  }

  function snapshot() {
    return {
      running: relay.running,
      connecting: relay.connecting,
      primedAt: relay.primedAt,
      lastChunkAt: relay.lastChunkAt,
      clients: relay.clients.size,
      bufferBytes: relay.audioBuffer.bytes,
      delaySeconds: Math.round(delayMs / 1000)
    };
  }

  function handleRequest(req, reply) {
    if (relay.stopped) start();
    if (!isPrimed()) {
      reply
        .code(503)
        .header('Retry-After', '2')
        .header('Cache-Control', 'no-store')
        .type('text/plain; charset=utf-8')
        .send('The delayed stream is warming up. Retry shortly.\n');
      return;
    }
    reply.hijack();
    reply.raw.writeHead(200, headers());
    reply.raw.flushHeaders?.();
    relay.clients.add(reply.raw);
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      relay.clients.delete(reply.raw);
    };
    req.raw.on('close', close);
    reply.raw.on('close', close);
    reply.raw.on('error', close);
    const burst = relay.audioBuffer.startupBurst(Date.now());
    if (burst.length && !writeStableClient(reply.raw, burst)) close();
  }

  return { start, stop, snapshot, isPrimed, handleRequest };
}
