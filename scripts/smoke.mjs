#!/usr/bin/env node
// End-to-end smoke check for a running Stationeer stack.
// Requires an administrator account. Safe to run repeatedly; it uploads a
// generated 30-second test tone and leaves it in the library by default.
//
// Example:
//   STATIONEER_ADMIN_USERNAME=admin STATIONEER_ADMIN_PASSWORD='...' node scripts/smoke.mjs

import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const envPath = resolve(ROOT, '.env');
const fileEnv = {};
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/);
    if (!match) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    fileEnv[match[1]] = value;
  }
}

const value = (key, fallback = '') => process.env[key] ?? fileEnv[key] ?? fallback;
const base = String(process.env.STATIONEER_URL || `http://127.0.0.1:${value('STATIONEER_PORT', '3738')}`).replace(/\/+$/, '');
const username = process.env.STATIONEER_ADMIN_USERNAME || '';
const password = process.env.STATIONEER_ADMIN_PASSWORD || '';
const setupToken = process.env.SETUP_TOKEN || fileEnv.SETUP_TOKEN || '';
const cleanup = /^(1|true|yes)$/i.test(process.env.STATIONEER_SMOKE_CLEANUP || '');

if (!username || !password) {
  console.error('Set STATIONEER_ADMIN_USERNAME and STATIONEER_ADMIN_PASSWORD to run the smoke check.');
  process.exit(2);
}

let cookie = '';
let csrfToken = '';

function rememberSession(res, body) {
  const setCookie = res.headers.getSetCookie?.() || [res.headers.get('set-cookie') || ''];
  const match = setCookie.join(';').match(/stationeer_session=([^;]+)/);
  if (match) cookie = `stationeer_session=${match[1]}`;
  csrfToken = body.csrfToken || '';
}

async function requestJson(path, { method = 'GET', body, headers = {}, allowError = false } = {}) {
  const requestHeaders = { ...headers };
  if (cookie && path.startsWith('/api/admin/')) requestHeaders.cookie = cookie;
  if (csrfToken && !['GET', 'HEAD'].includes(method)) requestHeaders['x-csrf-token'] = csrfToken;
  let payload;
  if (body instanceof FormData) {
    payload = body;
  } else if (body !== undefined) {
    requestHeaders['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const response = await fetch(`${base}${path}`, { method, headers: requestHeaders, body: payload });
  const data = await response.json().catch(() => ({}));
  if (!response.ok && !allowError) {
    throw new Error(`${method} ${path} returned ${response.status}: ${data.error || response.statusText}`);
  }
  return { response, data };
}

function makeWav(seconds = 30, sampleRate = 8000, frequency = 330) {
  const samples = seconds * sampleRate;
  const dataSize = samples * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < samples; i++) {
    buffer.writeInt16LE(Math.round(Math.sin((2 * Math.PI * frequency * i) / sampleRate) * 2500), 44 + i * 2);
  }
  return buffer;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  const health = await requestJson('/healthz');
  if (!health.data.ok) throw new Error('Health check did not report ok');
  console.log(`Health: ${base} (${health.data.service}, build ${health.data.build})`);

  const setup = await requestJson('/api/setup/status');
  if (setup.data.setupRequired) {
    if (!setupToken) throw new Error('Station is not set up and SETUP_TOKEN is not available');
    const result = await requestJson('/api/setup', {
      method: 'POST',
      body: {
        token: setupToken,
        username,
        password,
        stationName: value('STATION_NAME', 'My Station'),
        stationDescription: value('STATION_DESCRIPTION', 'Independent internet radio'),
        stationGenre: value('STATION_GENRE', 'Various'),
        publicUrl: base
      }
    });
    rememberSession(result.response, result.data);
    console.log('First-run setup: complete');
  } else {
    const result = await requestJson('/api/login', { method: 'POST', body: { username, password } });
    rememberSession(result.response, result.data);
    console.log('Administrator login: complete');
  }

  const station = await requestJson('/api/station');
  if (station.data.setupRequired) throw new Error('Station reports setup is still required');

  const toneTitle = 'Stationeer Smoke Tone';
  const form = new FormData();
  form.append('title', toneTitle);
  form.append('artist', 'Stationeer Test Signal');
  form.append('genre', 'Test');
  form.append('energy', '50');
  form.append('tier', 'Power');
  form.append('file', new Blob([makeWav(30)], { type: 'audio/wav' }), 'stationeer-smoke-tone.wav');
  const upload = await requestJson('/api/admin/tracks', { method: 'POST', body: form });
  console.log(`Upload: ${upload.data.track.title} (${upload.data.track.durationSeconds.toFixed(1)}s), queue generated ${upload.data.queue.generated} item(s)`);

  const delayMs = Number(station.data.stableDelaySeconds || 30) * 1000;
  const nowPlaying = await requestJson('/api/now-playing');
  const deadline = Date.now() + delayMs + 55_000;
  let current = null;
  while (Date.now() < deadline) {
    const update = await requestJson('/api/now-playing');
    if (update.data.title === toneTitle) {
      current = update.data;
      break;
    }
    await sleep(2000);
  }
  if (!current) {
    throw new Error(`Timed out waiting for delayed now-playing metadata (initial now-playing was ${JSON.stringify(nowPlaying.data)})`);
  }
  console.log(`Delayed now-playing: ${current.title} / ${current.artist}`);

  const ready = await requestJson('/readyz');
  if (!ready.data.ok) throw new Error(`Ready check failed: ${JSON.stringify(ready.data)}`);
  console.log(`Readiness: stream=${ready.data.stream}, last chunk age=${ready.data.lastChunkAgeMs}ms`);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  let streamBytes = 0;
  try {
    const stream = await fetch(`${base}/stream-stable?smoke=${Date.now()}`, { signal: controller.signal });
    if (stream.status !== 200) throw new Error(`/stream-stable returned ${stream.status}`);
    if (!/^audio\/mpeg/i.test(stream.headers.get('content-type') || '')) {
      throw new Error(`/stream-stable returned unexpected content type ${stream.headers.get('content-type')}`);
    }
    const reader = stream.body.getReader();
    const first = await reader.read();
    if (!first.value?.length) throw new Error('/stream-stable returned no audio bytes');
    streamBytes = first.value.length;
    await reader.cancel().catch(() => {});
  } finally {
    clearTimeout(timer);
  }
  console.log(`Delayed stream: 200 audio/mpeg, first chunk ${streamBytes} bytes, delay ${station.data.stableDelaySeconds}s`);

  const plays = await requestJson('/api/admin/plays?limit=10');
  const seen = plays.data.plays.some((play) => play.title === toneTitle);
  if (!seen) throw new Error('Playback report was not recorded');
  console.log('Playback report: recorded');

  if (cleanup) {
    await requestJson(`/api/admin/tracks/${upload.data.track.id}`, { method: 'PATCH', body: { active: false } }).catch(() => {});
    const deletion = await requestJson(`/api/admin/tracks/${upload.data.track.id}`, { method: 'DELETE', allowError: true });
    if (deletion.response.ok) console.log('Cleanup: smoke tone removed');
    else console.log(`Cleanup: smoke tone deactivated but not deleted (${deletion.data.error || deletion.response.status})`);
  }

  console.log('Smoke check passed.');
}

main().catch((err) => {
  console.error(`Smoke check failed: ${err.message}`);
  process.exit(1);
});
