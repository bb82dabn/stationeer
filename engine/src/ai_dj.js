import { chmod, mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseFile } from 'music-metadata';
import { getSettingJson, getStationSettings, setSetting } from './db.js';
import { deleteSecret, getSecret, hasSecret, setSecret } from './secrets.js';

export const AI_DJ_KINDS = ['station_id', 'time_check', 'generic'];
export const AI_LLM_SECRET_KEY = 'integrations.ai.llmApiKey';
export const AI_TTS_SECRET_KEY = 'integrations.ai.ttsApiKey';
const PROFILE_KEY = 'integrations.ai.profile';

const DEFAULT_TEMPLATES = {
  station_id: "You're listening to {station}. {tagline}",
  time_check: "It's {time} on {station}. {persona} here — {tagline}",
  generic: '{station}. {tagline}'
};

const DEFAULT_PROFILE = {
  enabled: false,
  personaName: 'Station DJ',
  scriptMode: 'template',
  llmUrl: '',
  llmModel: '',
  maxWords: 30,
  ttsProvider: 'openai',
  ttsUrl: '',
  ttsModel: '',
  ttsVoice: '',
  autoRender: false,
  inventoryPerKind: 1,
  templates: DEFAULT_TEMPLATES
};

function aiError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function normalizeEndpoint(value, label) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw aiError(`${label} must be a valid http:// or https:// URL`);
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw aiError(`${label} must use http:// or https://`);
  return parsed.href;
}

function cleanScript(value, maxWords = 60) {
  let text = String(value || '')
    .replace(/```[\s\S]*?```/g, (block) => block.replace(/```/g, ' '))
    .replace(/[*_`#>]+/g, '')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  text = text.replace(/^["'“”]+|["'“”]+$/g, '').trim();
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length > maxWords) text = words.slice(0, maxWords).join(' ');
  return text.slice(0, 800);
}

function kindLabel(kind) {
  return kind === 'station_id' ? 'Station ID' : kind === 'time_check' ? 'Time check' : 'Voice break';
}

function serializeSegment(row) {
  return {
    id: row.id,
    kind: row.kind,
    label: row.label,
    script: row.script,
    status: row.status,
    error: row.error,
    trackId: row.track_id,
    durationSeconds: row.duration_seconds ?? null,
    scheduled: Boolean(row.scheduled),
    playedAt: row.played_at,
    provider: row.provider,
    voice: row.voice,
    model: row.model,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export function createAiDj({ db, config, logger = null, fetchFn = fetch, parseFileFn = parseFile }) {
  let timer = null;
  let initialTimer = null;
  let rendering = false;

  function getProfile() {
    const stored = getSettingJson(db, PROFILE_KEY, {}) || {};
    const templates = { ...DEFAULT_TEMPLATES };
    if (stored.templates && typeof stored.templates === 'object') {
      for (const kind of AI_DJ_KINDS) {
        if (typeof stored.templates[kind] === 'string' && stored.templates[kind].trim()) templates[kind] = stored.templates[kind];
      }
    }
    return {
      enabled: stored.enabled === true,
      personaName: String(stored.personaName || DEFAULT_PROFILE.personaName),
      scriptMode: stored.scriptMode === 'openai' ? 'openai' : 'template',
      llmUrl: stored.llmUrl || '',
      llmModel: stored.llmModel || '',
      maxWords: Math.max(5, Math.min(120, Number(stored.maxWords) || DEFAULT_PROFILE.maxWords)),
      ttsProvider: stored.ttsProvider === 'selfhosted' ? 'selfhosted' : 'openai',
      ttsUrl: stored.ttsUrl || '',
      ttsModel: stored.ttsModel || '',
      ttsVoice: stored.ttsVoice || '',
      autoRender: stored.autoRender === true,
      inventoryPerKind: Math.max(0, Math.min(5, Number.isInteger(stored.inventoryPerKind) ? stored.inventoryPerKind : DEFAULT_PROFILE.inventoryPerKind)),
      templates,
      llmApiKeyConfigured: hasSecret(db, AI_LLM_SECRET_KEY),
      ttsApiKeyConfigured: hasSecret(db, AI_TTS_SECRET_KEY)
    };
  }

  function updateProfile(input = {}) {
    const current = getProfile();
    const next = {
      enabled: input.enabled !== undefined ? input.enabled === true : current.enabled,
      personaName: input.personaName !== undefined ? String(input.personaName).trim() : current.personaName,
      scriptMode: input.scriptMode !== undefined ? (input.scriptMode === 'openai' ? 'openai' : 'template') : current.scriptMode,
      llmUrl: input.llmUrl !== undefined ? normalizeEndpoint(input.llmUrl, 'LLM endpoint') : current.llmUrl,
      llmModel: input.llmModel !== undefined ? String(input.llmModel).trim().slice(0, 120) : current.llmModel,
      maxWords: input.maxWords !== undefined ? Number(input.maxWords) : current.maxWords,
      ttsProvider: input.ttsProvider !== undefined ? (input.ttsProvider === 'selfhosted' ? 'selfhosted' : 'openai') : current.ttsProvider,
      ttsUrl: input.ttsUrl !== undefined ? normalizeEndpoint(input.ttsUrl, 'TTS endpoint') : current.ttsUrl,
      ttsModel: input.ttsModel !== undefined ? String(input.ttsModel).trim().slice(0, 120) : current.ttsModel,
      ttsVoice: input.ttsVoice !== undefined ? String(input.ttsVoice).trim().slice(0, 120) : current.ttsVoice,
      autoRender: input.autoRender !== undefined ? input.autoRender === true : current.autoRender,
      inventoryPerKind: input.inventoryPerKind !== undefined ? Number(input.inventoryPerKind) : current.inventoryPerKind,
      templates: { ...current.templates }
    };
    if (!next.personaName || next.personaName.length > 80) throw aiError('Persona name must be 1-80 characters');
    if (!Number.isInteger(next.maxWords) || next.maxWords < 5 || next.maxWords > 120) throw aiError('Max words must be an integer from 5 to 120');
    if (!Number.isInteger(next.inventoryPerKind) || next.inventoryPerKind < 0 || next.inventoryPerKind > 5) throw aiError('Inventory per kind must be an integer from 0 to 5');
    if (next.scriptMode === 'openai' && !next.llmUrl) throw aiError('An LLM endpoint is required for AI scripting mode');
    if (input.templates && typeof input.templates === 'object') {
      for (const kind of AI_DJ_KINDS) {
        if (input.templates[kind] !== undefined) {
          const value = String(input.templates[kind]).trim();
          if (!value || value.length > 500) throw aiError(`Template for ${kind} must be 1-500 characters`);
          next.templates[kind] = value;
        }
      }
    }
    setSetting(db, PROFILE_KEY, {
      enabled: next.enabled,
      personaName: next.personaName,
      scriptMode: next.scriptMode,
      llmUrl: next.llmUrl,
      llmModel: next.llmModel,
      maxWords: next.maxWords,
      ttsProvider: next.ttsProvider,
      ttsUrl: next.ttsUrl,
      ttsModel: next.ttsModel,
      ttsVoice: next.ttsVoice,
      autoRender: next.autoRender,
      inventoryPerKind: next.inventoryPerKind,
      templates: next.templates
    });
    if (input.clearLlmApiKey === true) deleteSecret(db, AI_LLM_SECRET_KEY);
    if (typeof input.llmApiKey === 'string' && input.llmApiKey.trim()) setSecret(db, config, AI_LLM_SECRET_KEY, input.llmApiKey.trim());
    if (input.clearTtsApiKey === true) deleteSecret(db, AI_TTS_SECRET_KEY);
    if (typeof input.ttsApiKey === 'string' && input.ttsApiKey.trim()) setSecret(db, config, AI_TTS_SECRET_KEY, input.ttsApiKey.trim());
    return getProfile();
  }

  function templateContext(kind) {
    const station = getStationSettings(db, config);
    const now = new Date();
    const time = new Intl.DateTimeFormat('en-US', { timeZone: config.stationTimeZone || 'UTC', hour: 'numeric', minute: '2-digit' }).format(now);
    const day = new Intl.DateTimeFormat('en-US', { timeZone: config.stationTimeZone || 'UTC', weekday: 'long' }).format(now);
    const profile = getProfile();
    const tagline = station.description ? station.description.replace(/[.]+$/, '') + '.' : '';
    return { station: station.name, tagline, persona: profile.personaName, time, day, kind };
  }

  function renderTemplate(template, context) {
    return cleanScript(String(template || '')
      .replace(/\{station\}/g, context.station)
      .replace(/\{tagline\}/g, context.tagline)
      .replace(/\{persona\}/g, context.persona)
      .replace(/\{time\}/g, context.time)
      .replace(/\{day\}/g, context.day)
      .replace(/\s+([.,!?])/g, '$1')
      .replace(/\s{2,}/g, ' '));
  }

  async function generateScript(kind) {
    if (!AI_DJ_KINDS.includes(kind)) throw aiError('Unknown voice segment kind');
    const profile = getProfile();
    const context = templateContext(kind);
    const fallback = renderTemplate(profile.templates[kind], context);
    if (profile.scriptMode !== 'openai' || !profile.llmUrl) return { script: fallback, generator: 'template' };
    const apiKey = getSecret(db, config, AI_LLM_SECRET_KEY) || '';
    const system = `You are ${profile.personaName}, the radio host for ${context.station}. Write one concise, natural radio voice break of type ${kind}. Use only the supplied station facts. Do not invent news, contests, artist facts, or listener claims. No markdown, emojis, stage directions, URLs, or quotation marks. Return only spoken copy.`;
    const user = `Station: ${context.station}\nTagline: ${context.tagline || 'Independent internet radio'}\nLocal time: ${context.day}, ${context.time}\nMaximum length: ${profile.maxWords} words.`;
    try {
      const response = await fetchFn(profile.llmUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {})
        },
        body: JSON.stringify({
          model: profile.llmModel || 'llama3.1',
          messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
          temperature: 0.7,
          max_tokens: 220,
          stream: false
        }),
        signal: AbortSignal.timeout(config.aiDj.timeoutMs)
      });
      if (!response.ok) throw new Error(`LLM HTTP ${response.status}`);
      const body = await response.json();
      const text = cleanScript(body?.choices?.[0]?.message?.content, profile.maxWords);
      if (!text) throw new Error('LLM returned no script');
      return { script: text, generator: 'llm' };
    } catch (err) {
      logger?.warn?.({ err }, '[ai-dj] LLM script failed; using template');
      return { script: fallback, generator: 'template', warning: String(err.message || err) };
    }
  }

  async function synthesize(profile, script) {
    if (!profile.ttsUrl) throw aiError('A TTS endpoint is required before rendering voice segments', 409);
    const apiKey = getSecret(db, config, AI_TTS_SECRET_KEY) || '';
    let response;
    let body;
    let headers;
    if (profile.ttsProvider === 'selfhosted') {
      headers = { 'Content-Type': 'application/json', ...(apiKey ? { 'X-Internal-Token': apiKey } : {}) };
      body = JSON.stringify({
        text: script,
        kind: 'voice_break',
        voice: profile.ttsVoice || 'am_onyx',
        style: 'clean',
        model: profile.ttsModel || 'kokoro',
        format: 'wav'
      });
    } else {
      headers = { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) };
      body = JSON.stringify({
        model: profile.ttsModel || 'kokoro',
        voice: profile.ttsVoice || 'af_heart',
        input: script,
        response_format: 'wav'
      });
    }
    try {
      response = await fetchFn(profile.ttsUrl, {
        method: 'POST',
        headers,
        body,
        signal: AbortSignal.timeout(Math.max(config.aiDj.timeoutMs, 120_000))
      });
    } catch (err) {
      throw aiError(`TTS request failed: ${err.message || err}`, 502);
    }
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw aiError(`TTS service returned HTTP ${response.status}${detail ? `: ${detail.slice(0, 160)}` : ''}`, 502);
    }
    const contentType = String(response.headers.get('content-type') || '').toLowerCase();
    if (contentType && !contentType.startsWith('audio/') && !contentType.startsWith('application/octet-stream')) {
      throw aiError(`TTS service returned unexpected content type: ${contentType}`, 502);
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length < 44) throw aiError('TTS service returned empty audio', 502);
    const ext = contentType.includes('mpeg') || contentType.includes('mp3') ? '.mp3' : '.wav';
    return { bytes, ext, format: ext.slice(1) };
  }

  async function renderSegment({ kind = 'generic', script: scriptOverride = null } = {}) {
    if (!AI_DJ_KINDS.includes(kind)) throw aiError('Unknown voice segment kind');
    const profile = getProfile();
    if (!profile.enabled) throw aiError('Enable AI DJ before rendering voice segments', 409);
    if (rendering) throw aiError('A voice render is already in progress', 409);
    rendering = true;
    const now = Date.now();
    const label = kindLabel(kind);
    let segmentId = null;
    let tempPath = null;
    try {
      let script;
      let generator = 'custom';
      let warning = null;
      if (scriptOverride && String(scriptOverride).trim()) {
        script = cleanScript(scriptOverride, profile.maxWords);
      } else {
        const generated = await generateScript(kind);
        script = generated.script;
        generator = generated.generator;
        warning = generated.warning || null;
      }
      if (!script) throw aiError('The voice script is empty', 400);
      const created = db.prepare(`
        INSERT INTO voice_segments (kind, label, script, status, provider, voice, model, created_at, updated_at)
        VALUES (?, ?, ?, 'rendering', ?, ?, ?, ?, ?)
      `).run(kind, label, script, profile.ttsProvider, profile.ttsVoice || null, profile.ttsModel || null, now, now);
      segmentId = Number(created.lastInsertRowid);
      const audio = await synthesize(profile, script);
      await mkdir(config.uploadDir, { recursive: true, mode: 0o750 });
      tempPath = join(config.uploadDir, `.ai-voice-${randomUUID()}.tmp`);
      await writeFile(tempPath, audio.bytes, { mode: 0o600 });
      let metadata;
      try {
        metadata = await parseFileFn(tempPath, { duration: true });
      } catch {
        throw aiError('TTS audio could not be parsed', 502);
      }
      const duration = Number(metadata.format?.duration);
      if (!Number.isFinite(duration) || duration <= 0) throw aiError('TTS audio has no readable duration', 502);
      const filename = `${randomUUID()}${audio.ext}`;
      const target = join(config.uploadDir, filename);
      await rename(tempPath, target);
      tempPath = null;
      await chmod(target, 0o600);
      const finishedAt = Date.now();
      const trackId = db.transaction(() => {
        const info = db.prepare(`
          INSERT INTO tracks
            (filename, original_name, title, artist, album, genre, duration_seconds, format,
             bitrate, size_bytes, active, rotation_weight, tier, source_type, created_at, updated_at)
          VALUES (?, ?, ?, ?, 'AI DJ', 'Voice', ?, ?, ?, ?, 1, 1, 'Specialty', 'ai_voice', ?, ?)
        `).run(
          filename,
          `${kind}.${audio.format}`,
          `AI DJ: ${label}`,
          profile.personaName,
          duration,
          audio.format,
          Number.isFinite(Number(metadata.format?.bitrate)) ? Math.round(Number(metadata.format.bitrate)) : null,
          audio.bytes.length,
          finishedAt,
          finishedAt
        );
        const newTrackId = Number(info.lastInsertRowid);
        db.prepare(`
          UPDATE voice_segments
             SET status = 'ready', track_id = ?, error = NULL, updated_at = ?
           WHERE id = ?
        `).run(newTrackId, finishedAt, segmentId);
        return newTrackId;
      })();
      logger?.info?.({ segmentId, trackId, kind, generator }, '[ai-dj] voice segment ready');
      const row = db.prepare(`
        SELECT vs.*, t.duration_seconds, 0 AS scheduled
          FROM voice_segments vs LEFT JOIN tracks t ON t.id = vs.track_id
         WHERE vs.id = ?
      `).get(segmentId);
      return { ...serializeSegment(row), generator, warning };
    } catch (err) {
      if (tempPath) await unlink(tempPath).catch(() => {});
      if (segmentId) {
        db.prepare("UPDATE voice_segments SET status = 'failed', error = ?, updated_at = ? WHERE id = ?")
          .run(String(err.message || err).slice(0, 500), Date.now(), segmentId);
      }
      throw err;
    } finally {
      rendering = false;
    }
  }

  function listSegments(limit = 50) {
    const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
    const rows = db.prepare(`
      SELECT vs.*, t.duration_seconds,
             EXISTS(
               SELECT 1 FROM schedule_runs sr
                WHERE sr.track_id = vs.track_id
                  AND sr.played_at IS NULL
                  AND sr.skipped_at IS NULL
             ) AS scheduled
        FROM voice_segments vs
        LEFT JOIN tracks t ON t.id = vs.track_id
       ORDER BY vs.created_at DESC, vs.id DESC
       LIMIT ?
    `).all(safeLimit);
    return rows.map(serializeSegment);
  }

  function inventoryCount(kind) {
    return Number(db.prepare(`
      SELECT COUNT(*) AS n
        FROM voice_segments vs
        JOIN tracks t ON t.id = vs.track_id
       WHERE vs.status = 'ready'
         AND vs.kind = ?
         AND vs.played_at IS NULL
         AND t.active = 1
         AND NOT EXISTS (
           SELECT 1 FROM schedule_runs sr
            WHERE sr.track_id = t.id
              AND sr.played_at IS NULL
              AND sr.skipped_at IS NULL
         )
    `).get(kind)?.n || 0);
  }

  function status() {
    const profile = getProfile();
    return {
      profile,
      inventory: Object.fromEntries(AI_DJ_KINDS.map((kind) => [kind, inventoryCount(kind)])),
      rendering,
      schedulerRunning: Boolean(timer || initialTimer)
    };
  }

  async function maintainInventory() {
    if (rendering) return { skipped: 'busy' };
    const profile = getProfile();
    if (!profile.enabled || !profile.autoRender || !profile.ttsUrl || profile.inventoryPerKind <= 0) return { skipped: 'disabled' };
    let created = 0;
    for (const kind of AI_DJ_KINDS) {
      while (!rendering && inventoryCount(kind) < profile.inventoryPerKind) {
        try {
          await renderSegment({ kind });
          created += 1;
        } catch (err) {
          logger?.warn?.({ err, kind }, '[ai-dj] auto-render failed');
          break;
        }
      }
    }
    return { created };
  }

  async function deleteSegment(id) {
    const row = db.prepare('SELECT * FROM voice_segments WHERE id = ?').get(id);
    if (!row) throw aiError('Voice segment not found', 404);
    if (row.track_id) {
      const scheduled = db.prepare(`
        SELECT 1 AS present FROM schedule_runs
         WHERE track_id = ? AND played_at IS NULL AND skipped_at IS NULL LIMIT 1
      `).get(row.track_id);
      if (scheduled) throw aiError('This voice segment is scheduled in the queue and cannot be deleted', 409);
    }
    const track = row.track_id ? db.prepare('SELECT filename FROM tracks WHERE id = ?').get(row.track_id) : null;
    db.transaction(() => {
      db.prepare('DELETE FROM voice_segments WHERE id = ?').run(id);
      if (row.track_id) db.prepare('DELETE FROM tracks WHERE id = ?').run(row.track_id);
    })();
    if (track?.filename) await unlink(join(config.uploadDir, track.filename)).catch(() => {});
    return { ok: true };
  }

  function start(log = logger) {
    if (!config.aiDj.startWorker) return;
    if (log) logger = log;
    initialTimer = setTimeout(() => {
      initialTimer = null;
      maintainInventory().catch((err) => logger?.warn?.({ err }, '[ai-dj] inventory tick failed'));
    }, config.aiDj.renderInitialDelayMs);
    initialTimer.unref?.();
    timer = setInterval(() => {
      maintainInventory().catch((err) => logger?.warn?.({ err }, '[ai-dj] inventory tick failed'));
    }, config.aiDj.renderIntervalMs);
    timer.unref?.();
  }

  function stop() {
    if (initialTimer) clearTimeout(initialTimer);
    if (timer) clearInterval(timer);
    initialTimer = null;
    timer = null;
  }

  return { getProfile, updateProfile, generateScript, renderSegment, listSegments, inventoryCount, status, maintainInventory, deleteSegment, start, stop };
}
