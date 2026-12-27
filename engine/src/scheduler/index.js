import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { getStationSettings } from '../db.js';

const WEEKDAY_INDEX = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const formatterCache = new Map();

function formatterFor(timeZone) {
  if (!formatterCache.has(timeZone)) {
    formatterCache.set(timeZone, new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    }));
  }
  return formatterCache.get(timeZone);
}

export function localClockParts(timestampMs, timeZone = 'UTC') {
  let parts;
  try {
    parts = Object.fromEntries(formatterFor(timeZone).formatToParts(new Date(timestampMs)).map((part) => [part.type, part.value]));
  } catch {
    parts = Object.fromEntries(formatterFor('UTC').formatToParts(new Date(timestampMs)).map((part) => [part.type, part.value]));
  }
  return {
    day: WEEKDAY_INDEX[parts.weekday] ?? 0,
    minute: (Number(parts.hour) % 24) * 60 + Number(parts.minute)
  };
}

export function parseDays(value) {
  if (Array.isArray(value)) return new Set(value.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6));
  return new Set(String(value || '').split(',').map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6));
}

export function isBlockActive(block, day, minute) {
  const start = Number(block.start_minute);
  const end = Number(block.end_minute);
  const days = block.days instanceof Set ? block.days : parseDays(block.days_of_week);
  if (start === end) return false;
  if (start === 0 && end === 1440) return days.has(day);
  if (start < end) return days.has(day) && minute >= start && minute < end;
  // Overnight block: the after-midnight segment belongs to the previous day.
  return (days.has(day) && minute >= start) || (days.has((day + 6) % 7) && minute < end);
}

export function escapeAnnotation(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/[\r\n]+/g, ' ')
    .trim();
}

export function buildAnnotation(track, scheduleRunId, liquidsoapPath) {
  const isVoice = track.source_type === 'ai_voice';
  const fields = {
    title: track.title || 'Unknown Track',
    artist: track.artist || 'Unknown Artist',
    source: isVoice ? 'ai-dj' : 'scheduler',
    filename: track.filename,
    initial_uri: liquidsoapPath,
    schedule_run_id: String(scheduleRunId),
    ai_segment_id: '',
    kind: isVoice ? 'voice' : 'music'
  };
  const encoded = Object.entries(fields)
    .map(([key, value]) => `${key}="${escapeAnnotation(value)}"`)
    .join(',');
  return `annotate:${encoded}:${liquidsoapPath}\n`;
}

function parseGenres(json) {
  try {
    const value = JSON.parse(json || '[]');
    return Array.isArray(value) ? value.map((item) => String(item).trim().toLowerCase()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function normalizeGenre(value) {
  return String(value || '').trim().toLowerCase();
}

function weightedPick(candidates, weightOf, rng) {
  const weighted = candidates.map((candidate) => ({
    candidate,
    weight: Math.max(0.01, Number(weightOf(candidate)) || 1)
  }));
  const total = weighted.reduce((sum, item) => sum + item.weight, 0);
  let cursor = Math.min(0.999999999, Math.max(0, Number(rng()) || 0)) * total;
  for (const item of weighted) {
    cursor -= item.weight;
    if (cursor < 0) return item.candidate;
  }
  return weighted.at(-1)?.candidate || null;
}

export function createScheduler({ db, config, logger = null, rng = Math.random, uploadExists = (path) => {
  try {
    return existsSync(path) && statSync(path).isFile();
  } catch {
    return false;
  }
} }) {
  const channelId = config.channelId || 'main';
  const timeZone = config.stationTimeZone || 'UTC';
  let timer = null;
  let initialTimer = null;
  let ticking = false;
  let lastRun = null;
  let lastResult = null;
  let lastError = null;

  const getBlocks = db.prepare('SELECT * FROM rotation_blocks WHERE enabled = 1 ORDER BY priority DESC, id DESC');
  const getTracks = db.prepare("SELECT * FROM tracks WHERE active = 1 AND source_type != 'ai_voice' ORDER BY id ASC");
  const insertSchedule = db.prepare(`
    INSERT INTO schedule_runs
      (channel_id, block_id, track_id, slot_type, scheduled_start, scheduled_end,
       clock_id, clock_slot_id, clock_slot_index, slot_label, slot_fallback, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  function pickVoiceTrack(kind) {
    return db.prepare(`
      SELECT vs.id AS voice_segment_id, t.*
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
       ORDER BY vs.created_at ASC, vs.id ASC
       LIMIT 1
    `).get(kind) || null;
  }

  function parseClockSlots(clockId) {
    const rows = db.prepare('SELECT * FROM clock_slots WHERE clock_id = ? ORDER BY position ASC, id ASC').all(clockId);
    return rows.map((row) => {
      let params = {};
      try {
        params = JSON.parse(row.params_json || '{}') || {};
      } catch {}
      return {
        id: row.id,
        clockId: row.clock_id,
        position: row.position,
        type: row.slot_type,
        voiceKind: params.kind || 'generic',
        label: row.label,
        genres: (Array.isArray(params.genres) ? params.genres : []).map((genre) => String(genre).trim().toLowerCase()).filter(Boolean),
        tiers: (Array.isArray(params.tiers) ? params.tiers : []).map((tier) => String(tier).trim().toLowerCase()).filter(Boolean),
        minEnergy: params.minEnergy ?? null,
        maxEnergy: params.maxEnergy ?? null,
        weight: Number.isFinite(Number(params.weight)) ? Number(params.weight) : 1
      };
    });
  }

  function loadBlocks() {
    const clocks = new Map();
    return getBlocks.all().map((block) => {
      let slots = [];
      if (block.clock_id) {
        if (!clocks.has(block.clock_id)) clocks.set(block.clock_id, parseClockSlots(block.clock_id));
        slots = clocks.get(block.clock_id);
      }
      return {
        ...block,
        days: parseDays(block.days_of_week),
        genres: parseGenres(block.genres_json),
        slots
      };
    });
  }

  function activeBlockAt(blocks, timestampMs) {
    const { day, minute } = localClockParts(timestampMs, timeZone);
    return blocks.find((block) => isBlockActive(block, day, minute)) || null;
  }

  function cleanupStale(at, transaction = false) {
    const run = () => {
      const abandoned = db.prepare(`
        UPDATE schedule_runs
           SET skipped_at = ?, skip_reason = 'served but never reported'
         WHERE channel_id = ?
           AND played_at IS NULL
           AND served_at IS NOT NULL
           AND skipped_at IS NULL
           AND scheduled_end < ?
      `).run(at, channelId, at - 120_000);

      const missed = db.prepare(`
        UPDATE schedule_runs
           SET skipped_at = ?, skip_reason = 'missed schedule'
         WHERE channel_id = ?
           AND played_at IS NULL
           AND served_at IS NULL
           AND skipped_at IS NULL
           AND scheduled_end < ?
      `).run(at, channelId, at - 60_000);
      return { abandoned: abandoned.changes, missed: missed.changes };
    };
    return transaction ? run() : db.transaction(run)();
  }

  function loadHistory(startAt) {
    const lastTrackAt = new Map();
    const lastArtistAt = new Map();
    const note = (trackId, artist, ts) => {
      if (!Number.isFinite(ts)) return;
      if (trackId) lastTrackAt.set(Number(trackId), Math.max(lastTrackAt.get(Number(trackId)) ?? -Infinity, ts));
      const key = normalizeGenre(artist);
      if (key) lastArtistAt.set(key, Math.max(lastArtistAt.get(key) ?? -Infinity, ts));
    };

    const plays = db.prepare(`
      SELECT pl.track_id, pl.artist, pl.started_at
        FROM play_log pl
       WHERE pl.started_at <= ?
       ORDER BY pl.started_at DESC
       LIMIT 200
    `).all(startAt);
    for (const play of plays) note(play.track_id, play.artist, play.started_at);

    const scheduled = db.prepare(`
      SELECT sr.track_id, t.artist, sr.scheduled_start
        FROM schedule_runs sr
        JOIN tracks t ON t.id = sr.track_id
       WHERE sr.channel_id = ?
         AND sr.skipped_at IS NULL
         AND sr.scheduled_start < ?
       ORDER BY sr.scheduled_start DESC
       LIMIT 200
    `).all(channelId, startAt);
    for (const row of scheduled) note(row.track_id, row.artist, row.scheduled_start);

    const last = scheduled[0] || null;
    const tail = db.prepare(`
      SELECT block_id, clock_id, clock_slot_index, scheduled_end
        FROM schedule_runs
       WHERE channel_id = ?
         AND skipped_at IS NULL
         AND scheduled_end <= ?
       ORDER BY scheduled_end DESC, id DESC
       LIMIT 1
    `).get(channelId, startAt) || null;
    return { lastTrackAt, lastArtistAt, lastTrackId: last?.track_id ?? null, tail };
  }

  function candidateAllowed(track, level, context) {
    const trackLast = Math.max(context.lastTrackAt.get(Number(track.id)) ?? -Infinity, Number(track.last_played_at) || -Infinity);
    const artistLast = context.lastArtistAt.get(normalizeGenre(track.artist)) ?? -Infinity;
    const trackGapOk = context.cursor - trackLast >= context.block.track_gap_minutes * 60_000;
    const artistGapOk = context.cursor - artistLast >= context.block.artist_separation_minutes * 60_000;
    const notImmediate = context.poolSize <= 1 || Number(track.id) !== Number(context.lastTrackId);
    if (level === 0) return trackGapOk && artistGapOk && notImmediate;
    if (level === 1) return trackGapOk && notImmediate;
    if (level === 2) return notImmediate;
    return true;
  }

  function trackMatchesBlock(block, track) {
    const genreSet = new Set(block.genres || []);
    if (genreSet.size && !genreSet.has(normalizeGenre(track.genre))) return false;
    const hasEnergy = track.energy !== null && track.energy !== undefined && Number.isFinite(Number(track.energy));
    if (block.min_energy !== null && block.min_energy !== undefined) {
      if (!hasEnergy || Number(track.energy) < Number(block.min_energy)) return false;
    }
    if (block.max_energy !== null && block.max_energy !== undefined) {
      if (!hasEnergy || Number(track.energy) > Number(block.max_energy)) return false;
    }
    return true;
  }

  function trackMatchesSlot(slot, track) {
    if (!slot) return true;
    if (slot.genres?.length) {
      if (!slot.genres.includes(normalizeGenre(track.genre))) return false;
    }
    if (slot.tiers?.length) {
      if (!slot.tiers.includes(String(track.tier || '').trim().toLowerCase())) return false;
    }
    const hasEnergy = track.energy !== null && track.energy !== undefined && Number.isFinite(Number(track.energy));
    if (slot.minEnergy !== null && slot.minEnergy !== undefined) {
      if (!hasEnergy || Number(track.energy) < Number(slot.minEnergy)) return false;
    }
    if (slot.maxEnergy !== null && slot.maxEnergy !== undefined) {
      if (!hasEnergy || Number(track.energy) > Number(slot.maxEnergy)) return false;
    }
    return true;
  }

  function pickFromPool(block, candidates, cursor, history, lastTrackId, weightMultiplier = 1) {
    if (!candidates.length) return null;
    const context = {
      cursor,
      block,
      lastTrackId,
      lastTrackAt: history.lastTrackAt,
      lastArtistAt: history.lastArtistAt,
      poolSize: candidates.length
    };
    for (let level = 0; level <= 3; level++) {
      const allowed = candidates.filter((track) => candidateAllowed(track, level, context));
      if (allowed.length) {
        return weightedPick(allowed, (track) => (Number(track.rotation_weight) || 1) * weightMultiplier, rng);
      }
    }
    return null;
  }

  function pickTrack(block, pool, cursor, history, lastTrackId, slot = null) {
    const base = pool.filter((track) => trackMatchesBlock(block, track));
    if (!base.length) return { track: null, fallback: false };
    if (!slot) {
      return { track: pickFromPool(block, base, cursor, history, lastTrackId), fallback: false };
    }
    const slotMatches = base.filter((track) => trackMatchesSlot(slot, track));
    if (slotMatches.length) {
      const selected = pickFromPool(block, slotMatches, cursor, history, lastTrackId, slot.weight || 1);
      if (selected) return { track: selected, fallback: false };
    }
    const selected = pickFromPool(block, base, cursor, history, lastTrackId);
    return { track: selected, fallback: Boolean(selected) };
  }

  function generateHorizonRows(startAt, horizonEnd, createdAt) {
    const blocks = loadBlocks();
    if (!blocks.length) return { generated: 0, startAt, horizonEnd, reason: 'no_blocks' };
    const pool = getTracks.all();
    if (!pool.length) return { generated: 0, startAt, horizonEnd, reason: 'no_tracks' };

    const history = loadHistory(startAt);
    let cursor = startAt;
    let generated = 0;
    let iterations = 0;
    let lastBlockId = null;
    let lastTrackId = history.lastTrackId;
    let previousBlockId = null;
    let previousClockId = null;
    let previousEnd = null;
    let nextSlotIndex = 0;

    const tail = history.tail;
    if (tail && Number(tail.scheduled_end) === startAt) {
      previousBlockId = tail.block_id ?? null;
      previousClockId = tail.clock_id ?? null;
      previousEnd = Number(tail.scheduled_end);
      nextSlotIndex = Number.isInteger(tail.clock_slot_index) ? tail.clock_slot_index + 1 : 0;
    }

    const resetSequence = () => {
      previousBlockId = null;
      previousClockId = null;
      previousEnd = null;
      nextSlotIndex = 0;
    };

    while (cursor < horizonEnd && iterations < 10_000) {
      iterations += 1;
      const block = activeBlockAt(blocks, cursor);
      if (!block) {
        resetSequence();
        cursor += 60_000;
        continue;
      }

      let slot = null;
      let slotIndex = null;
      if (block.slots.length) {
        const contiguous = previousEnd === cursor
          && Number(previousBlockId) === Number(block.id)
          && Number(previousClockId ?? 0) === Number(block.clock_id ?? 0);
        slotIndex = contiguous ? ((nextSlotIndex % block.slots.length) + block.slots.length) % block.slots.length : 0;
        slot = block.slots[slotIndex] || null;
      }

      let track = null;
      let fallback = false;
      let slotType = 'music';
      if (slot?.type === 'voice') {
        track = pickVoiceTrack(slot.voiceKind || 'generic');
        if (track) {
          slotType = 'voice';
        } else {
          fallback = true;
        }
      }
      if (!track) {
        const picked = pickTrack(block, pool, cursor, history, lastTrackId, slot?.type === 'voice' ? null : slot);
        track = picked.track;
        if (picked.fallback) fallback = true;
        if (slot?.type === 'voice' && track) fallback = true;
      }
      if (!track) {
        resetSequence();
        cursor += 300_000;
        continue;
      }
      const durationSeconds = Math.max(1, Number(track.duration_seconds) || 180);
      const end = cursor + Math.round(durationSeconds * 1000);
      insertSchedule.run(
        channelId,
        block.id,
        track.id,
        slotType,
        cursor,
        end,
        block.clock_id ?? null,
        slot?.id ?? null,
        slotIndex,
        slot?.label ?? null,
        fallback ? 1 : 0,
        createdAt
      );
      generated += 1;
      lastTrackId = track.id;
      lastBlockId = block.id;
      history.lastTrackAt.set(Number(track.id), cursor);
      history.lastArtistAt.set(normalizeGenre(track.artist), cursor);
      previousBlockId = block.id;
      previousClockId = block.clock_id ?? null;
      previousEnd = end;
      nextSlotIndex = block.slots.length && slotIndex !== null ? (slotIndex + 1) % block.slots.length : 0;
      cursor = end;
    }

    return { generated, startAt, horizonEnd, lastBlockId };
  }

  function ensureHorizon(at = Date.now()) {
    const horizonEnd = at + config.scheduler.horizonHours * 60 * 60 * 1000;
    return db.transaction(() => {
      const stale = cleanupStale(at, true);
      const row = db.prepare(`
        SELECT MAX(scheduled_end) AS max_end
          FROM schedule_runs
         WHERE channel_id = ?
           AND played_at IS NULL
           AND skipped_at IS NULL
      `).get(channelId);
      const lastEnd = Number(row?.max_end) || 0;
      const startAt = lastEnd > at ? lastEnd : at;
      if (startAt >= horizonEnd) return { generated: 0, startAt, horizonEnd, stale };
      const result = generateHorizonRows(startAt, horizonEnd, at);
      return { ...result, stale };
    })();
  }

  function rebuildQueue(at = Date.now()) {
    const horizonEnd = at + config.scheduler.horizonHours * 60 * 60 * 1000;
    return db.transaction(() => {
      cleanupStale(at, true);
      const protectedEnd = at + config.scheduler.leadMs;
      const deletion = db.prepare(`
        DELETE FROM schedule_runs
         WHERE channel_id = ?
           AND played_at IS NULL
           AND served_at IS NULL
           AND skipped_at IS NULL
           AND scheduled_start >= ?
      `).run(channelId, protectedEnd);
      const remaining = db.prepare(`
        SELECT MAX(scheduled_end) AS max_end
          FROM schedule_runs
         WHERE channel_id = ?
           AND played_at IS NULL
           AND skipped_at IS NULL
      `).get(channelId);
      const lastEnd = Number(remaining?.max_end) || 0;
      const startAt = lastEnd > at ? lastEnd : at;
      if (startAt >= horizonEnd) return { deleted: deletion.changes, generated: 0, startAt, horizonEnd };
      const result = generateHorizonRows(startAt, horizonEnd, at);
      return { ...result, deleted: deletion.changes };
    })();
  }

  function nextTrack(at = Date.now()) {
    return db.transaction(() => {
      db.prepare(`
        UPDATE schedule_runs
           SET skipped_at = ?, skip_reason = 'missed schedule'
         WHERE channel_id = ?
           AND played_at IS NULL
           AND served_at IS NULL
           AND skipped_at IS NULL
           AND scheduled_end <= ?
      `).run(at, channelId, at);

      const select = db.prepare(`
        SELECT sr.id, sr.track_id, sr.block_id, sr.scheduled_start, sr.scheduled_end,
               t.filename, t.title, t.artist, t.active, t.source_type
          FROM schedule_runs sr
          JOIN tracks t ON t.id = sr.track_id
         WHERE sr.channel_id = ?
           AND sr.played_at IS NULL
           AND sr.served_at IS NULL
           AND sr.skipped_at IS NULL
           AND sr.scheduled_start <= ?
           AND sr.scheduled_end > ?
         ORDER BY sr.scheduled_start ASC, sr.id ASC
         LIMIT 1
      `);
      const skip = db.prepare('UPDATE schedule_runs SET skipped_at = ?, skip_reason = ? WHERE id = ?');

      for (let attempt = 0; attempt < 50; attempt++) {
        const row = select.get(channelId, at + 5000, at);
        if (!row) return null;
        if (!row.active) {
          skip.run(at, 'track inactive', row.id);
          continue;
        }
        const sourcePath = join(config.uploadDir, row.filename);
        if (!uploadExists(sourcePath)) {
          skip.run(at, 'audio file missing', row.id);
          continue;
        }
        const claimed = db.prepare(`
          UPDATE schedule_runs
             SET served_at = ?
           WHERE id = ?
             AND served_at IS NULL
             AND played_at IS NULL
             AND skipped_at IS NULL
        `).run(at, row.id);
        if (claimed.changes !== 1) return null;
        const liquidPath = join(config.liquidsoapUploadDir, row.filename);
        return {
          scheduleRunId: row.id,
          trackId: row.track_id,
          title: row.title,
          artist: row.artist,
          filename: row.filename,
          liquidsoapPath: liquidPath,
          body: buildAnnotation(row, row.id, liquidPath)
        };
      }
      return null;
    })();
  }

  function handleTrackChange(payload = {}, at = Date.now()) {
    const rawId = payload.schedule_run_id ?? payload.scheduleRunId;
    const scheduleRunId = Number(rawId);
    if (!Number.isInteger(scheduleRunId) || scheduleRunId <= 0) {
      return { ok: true, ignored: 'missing-schedule-run' };
    }
    return db.transaction(() => {
      const existing = db.prepare('SELECT id FROM play_log WHERE schedule_run_id = ?').get(scheduleRunId);
      if (existing) return { ok: true, duplicate: true, play_log_id: existing.id };
      const row = db.prepare(`
        SELECT sr.id, sr.track_id, t.title, t.artist, t.duration_seconds
          FROM schedule_runs sr
          JOIN tracks t ON t.id = sr.track_id
         WHERE sr.id = ?
      `).get(scheduleRunId);
      if (!row) return { ok: true, ignored: 'unknown-schedule-run' };
      const title = String(payload.title || row.title || 'Unknown Track').trim() || row.title;
      const artist = String(payload.artist || row.artist || 'Unknown Artist').trim() || row.artist;
      db.prepare(`
        UPDATE schedule_runs
           SET played_at = ?, served_at = COALESCE(served_at, ?)
         WHERE id = ?
           AND played_at IS NULL
      `).run(at, at, scheduleRunId);
      const info = db.prepare(`
        INSERT INTO play_log
          (started_at, track_id, schedule_run_id, title, artist, source, duration_seconds, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(at, row.track_id, scheduleRunId, title, artist, String(payload.source || 'scheduler'), row.duration_seconds, at);
      db.prepare(`
        UPDATE tracks
           SET last_played_at = ?, play_count = play_count + 1, updated_at = ?
         WHERE id = ?
      `).run(at, at, row.track_id);
      db.prepare('UPDATE voice_segments SET played_at = COALESCE(played_at, ?) WHERE track_id = ?')
        .run(at, row.track_id);
      return { ok: true, play_log_id: Number(info.lastInsertRowid), schedule_run_id: scheduleRunId };
    })();
  }

  function setLiveState(live, source = 'obs', at = Date.now()) {
    return db.transaction(() => {
      const latest = db.prepare('SELECT live FROM live_events ORDER BY occurred_at DESC, id DESC LIMIT 1').get();
      const next = live ? 1 : 0;
      if (latest && Number(latest.live) === next) return { ok: true, changed: false, live: Boolean(next) };
      db.prepare('INSERT INTO live_events (live, source, occurred_at) VALUES (?, ?, ?)').run(next, String(source || 'obs'), at);
      return { ok: true, changed: true, live: Boolean(next) };
    })();
  }

  function getLiveState(at = null) {
    const row = at === null
      ? db.prepare('SELECT live, source, occurred_at FROM live_events ORDER BY occurred_at DESC, id DESC LIMIT 1').get()
      : db.prepare('SELECT live, source, occurred_at FROM live_events WHERE occurred_at <= ? ORDER BY occurred_at DESC, id DESC LIMIT 1').get(at);
    return row ? { live: Number(row.live) === 1, source: row.source, occurredAt: row.occurred_at } : { live: false, source: null, occurredAt: null };
  }

  function getNowPlaying(at = Date.now()) {
    const cutoff = at - config.stableStreamDelayMs - config.stableMetadataLagMs;
    const live = getLiveState(cutoff);
    if (live.live) {
      const station = getStationSettings(db, config);
      return { live: true, title: 'Live broadcast', artist: station.name, source: live.source, startedAt: live.occurredAt };
    }
    const row = db.prepare(`
      SELECT pl.id, pl.track_id, pl.title, pl.artist, pl.started_at, pl.duration_seconds, pl.source,
             t.cover_filename
        FROM play_log pl
        LEFT JOIN tracks t ON t.id = pl.track_id
       WHERE pl.started_at <= ?
         AND (pl.duration_seconds IS NULL OR pl.started_at + (pl.duration_seconds * 1000) + 15000 > ?)
       ORDER BY pl.started_at DESC, pl.id DESC
       LIMIT 1
    `).get(cutoff, cutoff);
    if (!row) return { live: false, title: null, artist: null, source: null, startedAt: null, coverUrl: null };
    return {
      live: false,
      trackId: row.track_id,
      title: row.title,
      artist: row.artist,
      source: row.source,
      startedAt: row.started_at,
      coverUrl: row.cover_filename ? `/covers/${encodeURIComponent(row.cover_filename)}` : null
    };
  }

  function getQueue({ limit = 20, at = Date.now() } = {}) {
    const safeLimit = Math.max(1, Math.min(100, Number(limit) || 20));
    return db.prepare(`
      SELECT sr.id, sr.block_id, sr.track_id, sr.scheduled_start, sr.scheduled_end,
             sr.served_at, sr.played_at, sr.skipped_at, sr.skip_reason,
             sr.clock_id, sr.clock_slot_id, sr.clock_slot_index, sr.slot_label, sr.slot_fallback,
             t.title, t.artist, t.duration_seconds, t.filename,
             b.name AS block_name, c.name AS clock_name
        FROM schedule_runs sr
        JOIN tracks t ON t.id = sr.track_id
        LEFT JOIN rotation_blocks b ON b.id = sr.block_id
        LEFT JOIN clocks c ON c.id = sr.clock_id
       WHERE sr.channel_id = ?
         AND sr.played_at IS NULL
         AND sr.skipped_at IS NULL
         AND sr.scheduled_end > ?
       ORDER BY sr.scheduled_start ASC, sr.id ASC
       LIMIT ?
    `).all(channelId, at, safeLimit);
  }

  function status() {
    return {
      running: Boolean(timer),
      ticking,
      lastRun,
      lastRunAt: lastRun,
      lastResult,
      lastError,
      horizonHours: config.scheduler.horizonHours,
      tickMinutes: config.scheduler.tickMs / 60_000,
      leadMinutes: config.scheduler.leadMs / 60_000
    };
  }

  function tick() {
    if (ticking) {
      logger?.info?.('[scheduler] tick skipped (single-flight)');
      return status();
    }
    ticking = true;
    try {
      const result = ensureHorizon(Date.now());
      lastRun = Date.now();
      lastResult = result;
      lastError = null;
      logger?.info?.({ result }, '[scheduler] horizon ensured');
    } catch (err) {
      lastError = err?.message || String(err);
      logger?.error?.({ err }, '[scheduler] horizon generation failed');
    } finally {
      ticking = false;
    }
    return status();
  }

  function start(log = logger) {
    if (timer || !config.scheduler.startRunner) return;
    if (log) logger = log;
    timer = setInterval(tick, config.scheduler.tickMs);
    timer.unref?.();
    initialTimer = setTimeout(() => {
      initialTimer = null;
      tick();
    }, config.scheduler.initialDelayMs);
    initialTimer.unref?.();
  }

  function stop() {
    if (timer) clearInterval(timer);
    if (initialTimer) clearTimeout(initialTimer);
    timer = null;
    initialTimer = null;
  }

  function runOnce() {
    return tick();
  }

  return {
    ensureHorizon,
    rebuildQueue,
    nextTrack,
    handleTrackChange,
    setLiveState,
    getLiveState,
    getNowPlaying,
    getQueue,
    status,
    start,
    stop,
    runOnce,
    tick
  };
}
