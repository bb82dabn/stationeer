import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { adminHeaders, createTestApp, makeWav, setupStation } from './helpers.mjs';

async function startAiMocks(t) {
  const calls = { llm: [], tts: [] };
  const wav = makeWav({ seconds: 3, frequency: 440 });
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString('utf8');
    let body = {};
    try { body = JSON.parse(raw); } catch {}
    if (req.url === '/llm') {
      calls.llm.push({ headers: req.headers, body });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: "You're listening to Test FM. Nova is on the air." } }] }));
      return;
    }
    if (req.url === '/tts') {
      calls.tts.push({ headers: req.headers, body });
      res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': String(wav.length) });
      res.end(wav);
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end('{}');
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { calls, base: `http://127.0.0.1:${server.address().port}` };
}

test('AI DJ encrypts provider keys, renders a voice segment, and keeps voice tracks out of the music library', async (t) => {
  const mock = await startAiMocks(t);
  const { app, db } = await createTestApp(t);
  const session = await setupStation(app);

  const save = await app.inject({
    method: 'PATCH',
    url: '/api/admin/ai-dj',
    headers: adminHeaders(session),
    payload: {
      enabled: true,
      personaName: 'Nova',
      scriptMode: 'openai',
      llmUrl: `${mock.base}/llm`,
      llmModel: 'local-model',
      llmApiKey: 'llm-super-secret',
      ttsProvider: 'openai',
      ttsUrl: `${mock.base}/tts`,
      ttsModel: 'kokoro',
      ttsVoice: 'af_heart',
      ttsApiKey: 'tts-super-secret',
      maxWords: 25,
      inventoryPerKind: 1,
      autoRender: false
    }
  });
  assert.equal(save.statusCode, 200);
  assert.equal(save.json().profile.enabled, true);
  assert.equal(save.json().profile.personaName, 'Nova');
  assert.equal(save.json().profile.llmApiKeyConfigured, true);
  assert.equal(save.json().profile.ttsApiKeyConfigured, true);
  assert.equal(JSON.stringify(save.json()).includes('llm-super-secret'), false);
  assert.equal(JSON.stringify(save.json()).includes('tts-super-secret'), false);
  const storedSecrets = db.prepare('SELECT * FROM secret_settings').all();
  assert.equal(JSON.stringify(storedSecrets).includes('super-secret'), false);

  const render = await app.inject({
    method: 'POST',
    url: '/api/admin/ai-dj/render',
    headers: adminHeaders(session),
    payload: { kind: 'station_id' }
  });
  assert.equal(render.statusCode, 200);
  const segment = render.json().segment;
  assert.equal(segment.status, 'ready');
  assert.equal(segment.kind, 'station_id');
  assert.equal(segment.script, "You're listening to Test FM. Nova is on the air.");
  assert.equal(segment.generator, 'llm');
  assert.ok(segment.durationSeconds > 0.5);
  assert.equal(mock.calls.llm.length, 1);
  assert.equal(mock.calls.llm[0].headers.authorization, 'Bearer llm-super-secret');
  assert.equal(mock.calls.llm[0].body.model, 'local-model');
  assert.equal(mock.calls.tts.length, 1);
  assert.equal(mock.calls.tts[0].headers.authorization, 'Bearer tts-super-secret');
  assert.equal(mock.calls.tts[0].body.input, segment.script);
  assert.equal(mock.calls.tts[0].body.voice, 'af_heart');

  const library = await app.inject({ method: 'GET', url: '/api/admin/tracks', headers: { cookie: session.cookie } });
  assert.equal(library.statusCode, 200);
  assert.equal(library.json().tracks.length, 0);
  const status = await app.inject({ method: 'GET', url: '/api/admin/ai-dj', headers: { cookie: session.cookie } });
  assert.equal(status.statusCode, 200);
  assert.equal(status.json().segments.some((item) => item.id === segment.id && item.status === 'ready'), true);
  assert.equal(status.json().inventory.station_id, 1);

  const voiceClock = await app.inject({
    method: 'POST',
    url: '/api/admin/clocks',
    headers: adminHeaders(session),
    payload: {
      name: 'Voice Clock',
      slots: [
        { label: 'Station ID', type: 'voice', voiceKind: 'station_id' },
        { label: 'Music', type: 'music', genres: [], tiers: [] }
      ]
    }
  });
  assert.equal(voiceClock.statusCode, 201);
  assert.equal(voiceClock.json().clock.slots[0].type, 'voice');
  assert.equal(voiceClock.json().clock.slots[0].voiceKind, 'station_id');
  assert.equal(voiceClock.json().clock.slots[1].type, 'music');
});

test('AI DJ template mode works without an LLM and falls back to templates when the LLM is unreachable', async (t) => {
  const mock = await startAiMocks(t);
  const { app } = await createTestApp(t);
  const session = await setupStation(app);

  const templateSave = await app.inject({
    method: 'PATCH',
    url: '/api/admin/ai-dj',
    headers: adminHeaders(session),
    payload: {
      enabled: true,
      personaName: 'Nova',
      scriptMode: 'template',
      ttsProvider: 'openai',
      ttsUrl: `${mock.base}/tts`,
      maxWords: 25
    }
  });
  assert.equal(templateSave.statusCode, 200);
  const render = await app.inject({
    method: 'POST',
    url: '/api/admin/ai-dj/render',
    headers: adminHeaders(session),
    payload: { kind: 'station_id', script: 'This is a custom station ID.' }
  });
  assert.equal(render.statusCode, 200);
  assert.equal(render.json().segment.script, 'This is a custom station ID.');
  assert.equal(render.json().segment.generator, 'custom');
  assert.equal(mock.calls.llm.length, 0);
  assert.equal(mock.calls.tts.length, 1);

  const llmSave = await app.inject({
    method: 'PATCH',
    url: '/api/admin/ai-dj',
    headers: adminHeaders(session),
    payload: {
      scriptMode: 'openai',
      llmUrl: 'http://127.0.0.1:1/llm'
    }
  });
  assert.equal(llmSave.statusCode, 200);
  const fallbackRender = await app.inject({
    method: 'POST',
    url: '/api/admin/ai-dj/render',
    headers: adminHeaders(session),
    payload: { kind: 'time_check' }
  });
  assert.equal(fallbackRender.statusCode, 200);
  assert.equal(fallbackRender.json().segment.generator, 'template');
  assert.match(fallbackRender.json().segment.warning, /fetch failed|ECONNREFUSED|LLM/i);
  assert.match(fallbackRender.json().segment.script, /Test FM/);
});
