import { createWriteStream, existsSync, statSync, unlinkSync } from 'node:fs';
import { rename, rm, stat, unlink } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { parseFile } from 'music-metadata';
import { getStationSettings, isSetupComplete, setStationSettings } from '../db.js';
import {
  TRACK_TIERS,
  serializeClock,
  serializeRotationBlock,
  validateClockInput,
  validateRotationInput,
  validateStationInput,
  validateTrackPatch
} from '../validation.js';
import { errorMessage, positiveId, requireAdmin } from './helpers.js';
import { dropLiveSource } from '../liquidsoap.js';
import { sha256File } from '../files.js';
import { listStationThemes, resolveStationTheme, validateStationStyle } from '../themes.js';
import { getBrandingState, removeBrandingAsset, saveBrandingAsset, writeCoverFile } from '../branding.js';

function stationResponse(db, config) {
  const station = getStationSettings(db, config);
  return {
    station,
    style: station.style,
    theme: resolveStationTheme(station.style),
    themes: listStationThemes(),
    branding: getBrandingState(db, station.style)
  };
}

const ALLOWED_EXTENSIONS = new Set(['.mp3', '.flac', '.m4a', '.aac', '.ogg', '.oga', '.opus', '.wav']);

function serializeTrack(row) {
  return {
    id: row.id,
    title: row.title,
    artist: row.artist,
    album: row.album,
    genre: row.genre,
    durationSeconds: row.duration_seconds,
    format: row.format,
    bitrate: row.bitrate,
    sizeBytes: row.size_bytes,
    active: Boolean(row.active),
    rotationWeight: row.rotation_weight,
    energy: row.energy,
    tier: row.tier,
    playCount: row.play_count,
    originalName: row.original_name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastPlayedAt: row.last_played_at
  };
}

function serializeQueueRow(row) {
  return {
    id: row.id,
    blockId: row.block_id,
    blockName: row.block_name,
    clockId: row.clock_id ?? null,
    clockName: row.clock_name || null,
    clockSlotId: row.clock_slot_id ?? null,
    clockSlotIndex: row.clock_slot_index ?? null,
    slotLabel: row.slot_label || null,
    slotFallback: Boolean(row.slot_fallback),
    trackId: row.track_id,
    title: row.title,
    artist: row.artist,
    durationSeconds: row.duration_seconds,
    scheduledStart: row.scheduled_start,
    scheduledEnd: row.scheduled_end,
    servedAt: row.served_at,
    playedAt: row.played_at
  };
}

function safeUnlinkSync(path) {
  try {
    if (path && existsSync(path)) unlinkSync(path);
  } catch {}
}

function cleanText(value, max, fallback = '') {
  const textValue = String(value ?? '').trim();
  return (textValue || fallback).slice(0, max);
}

function clockWithSlots(db, id) {
  const row = db.prepare('SELECT * FROM clocks WHERE id = ?').get(id);
  if (!row) return null;
  const slots = db.prepare('SELECT * FROM clock_slots WHERE clock_id = ? ORDER BY position ASC, id ASC').all(id);
  return serializeClock(row, slots);
}

function listClocks(db) {
  const rows = db.prepare('SELECT * FROM clocks ORDER BY name COLLATE NOCASE ASC, id ASC').all();
  const slotsStmt = db.prepare('SELECT * FROM clock_slots WHERE clock_id = ? ORDER BY position ASC, id ASC');
  return rows.map((row) => serializeClock(row, slotsStmt.all(row.id)));
}

function rotationBlockById(db, id) {
  return db.prepare(`
    SELECT rb.*, c.name AS clock_name
      FROM rotation_blocks rb
      LEFT JOIN clocks c ON c.id = rb.clock_id
     WHERE rb.id = ?
  `).get(id);
}

function saveClock(db, values, existingId = null, now = Date.now()) {
  return db.transaction(() => {
    let clockId = existingId;
    if (existingId) {
      const updated = db.prepare('UPDATE clocks SET name = ?, description = ?, updated_at = ? WHERE id = ?')
        .run(values.name, values.description, now, existingId);
      if (!updated.changes) return null;
      db.prepare('DELETE FROM clock_slots WHERE clock_id = ?').run(existingId);
    } else {
      const inserted = db.prepare('INSERT INTO clocks (name, description, created_at, updated_at) VALUES (?, ?, ?, ?)')
        .run(values.name, values.description, now, now);
      clockId = Number(inserted.lastInsertRowid);
    }
    const insertSlot = db.prepare(`
      INSERT INTO clock_slots
        (clock_id, position, slot_type, label, params_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    for (const slot of values.slots) {
      insertSlot.run(
        clockId,
        slot.position,
        slot.slot_type,
        slot.label,
        JSON.stringify(slot.params),
        now,
        now
      );
    }
    return clockWithSlots(db, clockId);
  })();
}

export function registerAdminRoutes(app, { db, config, scheduler, relay }) {
  app.register(async (admin) => {
    admin.addHook('preHandler', requireAdmin);

    admin.get('/api/admin/status', async (_req, reply) => {
      reply.header('Cache-Control', 'no-store');
      const now = Date.now();
      return {
        setupComplete: isSetupComplete(db),
        station: getStationSettings(db, config),
        counts: {
          tracks: db.prepare("SELECT COUNT(*) AS n FROM tracks WHERE source_type != 'ai_voice'").get().n,
          activeTracks: db.prepare("SELECT COUNT(*) AS n FROM tracks WHERE active = 1 AND source_type != 'ai_voice'").get().n,
          rotationBlocks: db.prepare('SELECT COUNT(*) AS n FROM rotation_blocks').get().n,
          clocks: db.prepare('SELECT COUNT(*) AS n FROM clocks').get().n,
          queued: db.prepare(`
            SELECT COUNT(*) AS n FROM schedule_runs
             WHERE channel_id = ? AND played_at IS NULL AND skipped_at IS NULL AND scheduled_end > ?
          `).get(config.channelId, now).n
        },
        scheduler: scheduler.status(),
        relay: relay.snapshot(),
        live: scheduler.getLiveState(),
        nowPlaying: scheduler.getNowPlaying(now),
        timezone: config.stationTimeZone
      };
    });

    admin.post('/api/admin/live/drop', async (_req, reply) => {
      let controlResponse;
      try {
        controlResponse = await dropLiveSource(config);
      } catch (err) {
        app.log.warn({ err }, '[admin] live source drop failed');
        return reply.code(502).send({
          ok: false,
          error: 'Liquidsoap control is unavailable. Live state was not changed.'
        });
      }
      const now = Date.now();
      scheduler.setLiveState(false, 'admin-drop', now);
      return {
        ok: true,
        response: controlResponse,
        live: scheduler.getLiveState(),
        droppedAt: now
      };
    });

    admin.post('/api/admin/recover', async (_req, reply) => {
      const now = Date.now();
      const activeTracks = Number(db.prepare(`
        SELECT COUNT(*) AS n FROM tracks WHERE active = 1 AND source_type != 'ai_voice'
      `).get().n);
      if (!activeTracks) {
        return reply.send({
          ok: false,
          action: 'no_music',
          message: 'Add some music first, then press Fix my station again.'
        });
      }
      const repairs = [];
      const clockId = db.prepare('SELECT id FROM clocks ORDER BY id LIMIT 1').get()?.id ?? null;
      let blocks = db.prepare('SELECT * FROM rotation_blocks ORDER BY priority DESC, id ASC').all();
      if (!blocks.length) {
        db.prepare(`
          INSERT INTO rotation_blocks
            (name, start_minute, end_minute, days_of_week, genres_json, priority, weight,
             artist_separation_minutes, track_gap_minutes, clock_id, enabled, created_at, updated_at)
          VALUES ('Always On', 0, 1440, '0,1,2,3,4,5,6', '[]', 0, 1, 60, 120, ?, 1, ?, ?)
        `).run(clockId, now, now);
        blocks = db.prepare('SELECT * FROM rotation_blocks ORDER BY priority DESC, id ASC').all();
        repairs.push('Created an automatic schedule');
      }
      if (!blocks.some((block) => Number(block.enabled) === 1)) {
        const chosen = blocks.find((block) => block.name === 'Always On') || blocks[0];
        db.prepare('UPDATE rotation_blocks SET enabled = 1, updated_at = ? WHERE id = ?').run(now, chosen.id);
        repairs.push('Turned automatic play back on');
      }

      const countQueued = () => Number(db.prepare(`
        SELECT COUNT(*) AS n FROM schedule_runs
         WHERE channel_id = ? AND played_at IS NULL AND skipped_at IS NULL AND scheduled_end > ?
      `).get(config.channelId, now).n);

      let queueResult = scheduler.rebuildQueue(now);
      let queued = countQueued();
      if (queued === 0) {
        const always = db.prepare("SELECT id FROM rotation_blocks WHERE name = 'Always On' ORDER BY id LIMIT 1").get();
        if (always) {
          db.prepare(`
            UPDATE rotation_blocks
               SET enabled = 1, start_minute = 0, end_minute = 1440,
                   days_of_week = '0,1,2,3,4,5,6', genres_json = '[]',
                   min_energy = NULL, max_energy = NULL, clock_id = NULL, updated_at = ?
             WHERE id = ?
          `).run(now, always.id);
        } else {
          db.prepare(`
            INSERT INTO rotation_blocks
              (name, start_minute, end_minute, days_of_week, genres_json, priority, weight,
               artist_separation_minutes, track_gap_minutes, clock_id, enabled, created_at, updated_at)
            VALUES ('Always On', 0, 1440, '0,1,2,3,4,5,6', '[]', 0, 1, 60, 120, NULL, 1, ?, ?)
          `).run(now, now);
        }
        repairs.push('Reset the default schedule so all music can play');
        queueResult = scheduler.rebuildQueue(now);
        queued = countQueued();
      }
      return {
        ok: queued > 0,
        action: 'repaired',
        repairs,
        queued,
        generated: queueResult.generated,
        message: queued > 0
          ? 'Your station is playing again. Give the stream up to 30 seconds to catch up.'
          : 'Could not find music to play yet. Add another song and try again.'
      };
    });

    admin.get('/api/admin/station', async (_req, reply) => {
      reply.header('Cache-Control', 'no-store');
      return { ...stationResponse(db, config), timezone: config.stationTimeZone };
    });

    admin.patch('/api/admin/station', async (req, reply) => {
      const current = getStationSettings(db, config);
      const result = validateStationInput(req.body || {}, current);
      if (result.error) return reply.code(400).send({ error: result.error });
      setStationSettings(db, result.values);
      return { ...stationResponse(db, config), timezone: config.stationTimeZone };
    });

    admin.patch('/api/admin/station/style', async (req, reply) => {
      const current = getStationSettings(db, config);
      const result = validateStationStyle(req.body || {}, current.style);
      if (result.error) return reply.code(400).send({ error: result.error });
      setStationSettings(db, { style: result.style });
      return stationResponse(db, config);
    });

    admin.post('/api/admin/station/:asset', async (req, reply) => {
      const asset = String(req.params.asset || '');
      if (!['logo', 'background'].includes(asset)) return reply.code(404).send({ error: 'Unknown branding asset' });
      if (!req.isMultipart?.()) return reply.code(415).send({ error: 'Expected image upload' });
      try {
        const file = await req.file({
          limits: {
            fileSize: asset === 'logo' ? 2 * 1024 * 1024 : 8 * 1024 * 1024,
            files: 1
          }
        });
        if (!file) return reply.code(400).send({ error: 'Choose an image to upload' });
        const bytes = await file.toBuffer();
        if (file.file?.truncated) {
          return reply.code(413).send({ error: asset === 'logo' ? 'Logo must be 2 MB or smaller' : 'Background image must be 8 MB or smaller' });
        }
        await saveBrandingAsset(db, config, asset, bytes);
        return stationResponse(db, config);
      } catch (err) {
        const message = errorMessage(err) || err.message || 'Could not upload image';
        const code = err?.statusCode && err.statusCode < 500 ? err.statusCode : /smaller|Images must/i.test(message) ? 400 : 500;
        if (code >= 500) app.log.error({ err }, '[admin] branding upload failed');
        return reply.code(code === 413 ? 413 : code).send({ error: message });
      }
    });

    admin.delete('/api/admin/station/:asset', async (req, reply) => {
      const asset = String(req.params.asset || '');
      if (!['logo', 'background'].includes(asset)) return reply.code(404).send({ error: 'Unknown branding asset' });
      await removeBrandingAsset(db, config, asset);
      return stationResponse(db, config);
    });

    admin.get('/api/admin/tracks', async (_req, reply) => {
      reply.header('Cache-Control', 'no-store');
      const rows = db.prepare("SELECT * FROM tracks WHERE source_type != 'ai_voice' ORDER BY created_at DESC, id DESC").all();
      return { tracks: rows.map(serializeTrack) };
    });

    admin.post('/api/admin/tracks', async (req, reply) => {
      if (!req.isMultipart?.()) return reply.code(415).send({ error: 'Expected multipart/form-data upload' });
      const fields = {};
      let tempPath = null;
      let originalName = '';
      let mimeType = '';
      let fileSeen = false;
      let committed = false;

      try {
        for await (const part of req.parts()) {
          if (part.type === 'file') {
            if (fileSeen) {
              part.file.resume();
              return reply.code(400).send({ error: 'Upload one audio file at a time' });
            }
            fileSeen = true;
            originalName = cleanText(part.filename, 255);
            mimeType = cleanText(part.mimetype, 100);
            tempPath = join(config.uploadDir, `.upload-${randomUUID()}.tmp`);
            await pipeline(part.file, createWriteStream(tempPath, { mode: 0o600, flags: 'wx' }));
            if (part.file.truncated) {
              return reply.code(413).send({ error: 'Uploaded file exceeds the configured size limit' });
            }
          } else if (part.type === 'field') {
            if (Object.keys(fields).length < 30) fields[part.fieldname] = String(part.value);
          }
        }

        if (!fileSeen || !tempPath) return reply.code(400).send({ error: 'No audio file was uploaded' });
        const ext = extname(originalName).toLowerCase();
        if (!ALLOWED_EXTENSIONS.has(ext)) {
          return reply.code(400).send({ error: 'That file type is not supported. Try MP3, WAV, FLAC, M4A, OGG, or Opus.' });
        }

        let metadata;
        try {
          metadata = await parseFile(tempPath, { duration: true });
        } catch {
          return reply.code(400).send({ error: 'That file does not look like a song we can play.' });
        }
        const duration = Number(metadata.format?.duration);
        if (!Number.isFinite(duration) || duration <= 0) {
          return reply.code(400).send({ error: 'That file does not look like a song we can play.' });
        }

        let energy = null;
        if (fields.energy !== undefined && fields.energy !== '') {
          const parsedEnergy = Number(fields.energy);
          if (!Number.isInteger(parsedEnergy) || parsedEnergy < 1 || parsedEnergy > 100) {
            return reply.code(400).send({ error: 'Energy must be an integer from 1 to 100' });
          }
          energy = parsedEnergy;
        }
        let rotationWeight = 1;
        if (fields.rotation_weight !== undefined && fields.rotation_weight !== '') {
          rotationWeight = Number(fields.rotation_weight);
          if (!Number.isFinite(rotationWeight) || rotationWeight < 0.01 || rotationWeight > 100) {
            return reply.code(400).send({ error: 'Rotation weight must be between 0.01 and 100' });
          }
        }
        const tier = fields.tier ? String(fields.tier) : 'Medium';
        if (!TRACK_TIERS.includes(tier)) {
          return reply.code(400).send({ error: `Tier must be one of: ${TRACK_TIERS.join(', ')}` });
        }

        const contentHash = await sha256File(tempPath);
        const duplicate = db.prepare('SELECT id, title, artist FROM tracks WHERE content_hash = ?').get(contentHash);
        if (duplicate) {
          return reply.code(409).send({
            error: `You already added this song as "${duplicate.title}" by ${duplicate.artist}.`,
            trackId: duplicate.id
          });
        }
        const common = metadata.common || {};
        const fallbackTitle = originalName.replace(/\.[^.]+$/, '') || 'Unknown Track';
        const parsedGenre = Array.isArray(common.genre) ? common.genre.join(', ') : common.genre;
        const title = cleanText(fields.title || common.title, 250, cleanText(fallbackTitle, 250, 'Unknown Track'));
        const artist = cleanText(fields.artist || common.artist, 250, 'Unknown Artist');
        const album = cleanText(fields.album || common.album, 250) || null;
        const genre = cleanText(fields.genre || parsedGenre, 100) || null;
        const fileStat = await stat(tempPath);
        const filename = `${randomUUID()}${ext}`;
        const targetPath = join(config.uploadDir, filename);
        let cover = null;

        await rename(tempPath, targetPath);
        tempPath = null;
        committed = true;
        try {
          cover = await writeCoverFile(config, metadata);
        } catch (err) {
          app.log.warn({ err }, '[admin] cover extraction failed; continuing without artwork');
        }
        const now = Date.now();
        let info;
        try {
          info = db.prepare(`
            INSERT INTO tracks
              (filename, original_name, title, artist, album, genre, duration_seconds, format,
               bitrate, size_bytes, active, rotation_weight, energy, tier, content_hash,
               source_type, musicbrainz_track_id, musicbrainz_release_id, cover_filename, cover_mime,
               created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, 'upload', ?, ?, ?, ?, ?, ?)
          `).run(
            filename,
            originalName || null,
            title,
            artist,
            album,
            genre,
            duration,
            cleanText(metadata.format?.container || ext.slice(1), 50) || ext.slice(1),
            Number.isFinite(Number(metadata.format?.bitrate)) ? Math.round(Number(metadata.format.bitrate)) : null,
            fileStat.size,
            rotationWeight,
            energy,
            tier,
            contentHash,
            common.musicbrainz_recordingid ? String(common.musicbrainz_recordingid).slice(0, 100) : null,
            common.musicbrainz_albumid ? String(common.musicbrainz_albumid).slice(0, 100) : null,
            cover?.filename || null,
            cover?.mime || null,
            now,
            now
          );
        } catch (err) {
          safeUnlinkSync(targetPath);
          if (cover?.filename) await unlink(join(config.coversDir, cover.filename)).catch(() => {});
          throw err;
        }
        const row = db.prepare('SELECT * FROM tracks WHERE id = ?').get(Number(info.lastInsertRowid));
        let queue;
        try {
          queue = scheduler.rebuildQueue(Date.now());
        } catch (err) {
          app.log.error({ err }, '[admin] queue rebuild failed after upload');
          queue = { error: 'queue rebuild failed' };
        }
        return reply.code(201).send({ track: serializeTrack(row), queue, mimeType });
      } catch (err) {
        const message = errorMessage(err);
        if (message) return reply.code(err.statusCode || 400).send({ error: message });
        throw err;
      } finally {
        if (tempPath && !committed) {
          try { await rm(tempPath, { force: true }); } catch {}
        }
        if (!committed && tempPath) safeUnlinkSync(tempPath);
      }
    });

    admin.patch('/api/admin/tracks/:id', async (req, reply) => {
      const id = positiveId(req.params.id);
      if (!id) return reply.code(400).send({ error: 'Invalid track id' });
      const existing = db.prepare('SELECT * FROM tracks WHERE id = ?').get(id);
      if (!existing) return reply.code(404).send({ error: 'Track not found' });
      const result = validateTrackPatch(req.body || {});
      if (result.error) return reply.code(400).send({ error: result.error });
      const entries = Object.entries(result.updates);
      const assignments = entries.map(([column]) => `${column} = ?`).join(', ');
      const values = entries.map(([, value]) => value);
      db.prepare(`UPDATE tracks SET ${assignments}, updated_at = ? WHERE id = ?`).run(...values, Date.now(), id);
      const row = db.prepare('SELECT * FROM tracks WHERE id = ?').get(id);
      try {
        scheduler.rebuildQueue(Date.now());
      } catch (err) {
        app.log.error({ err }, '[admin] queue rebuild failed after track update');
      }
      return { track: serializeTrack(row) };
    });

    admin.delete('/api/admin/tracks/:id', async (req, reply) => {
      const id = positiveId(req.params.id);
      if (!id) return reply.code(400).send({ error: 'Invalid track id' });
      const row = db.prepare('SELECT * FROM tracks WHERE id = ?').get(id);
      if (!row) return reply.code(404).send({ error: 'Track not found' });
      const onAir = db.prepare(`
        SELECT 1 AS active FROM schedule_runs
         WHERE track_id = ? AND served_at IS NOT NULL AND played_at IS NULL AND skipped_at IS NULL
         LIMIT 1
      `).get(id);
      if (onAir) return reply.code(409).send({ error: 'This track is currently on air and cannot be deleted' });
      db.prepare('DELETE FROM tracks WHERE id = ?').run(id);
      safeUnlinkSync(join(config.uploadDir, row.filename));
      try {
        scheduler.rebuildQueue(Date.now());
      } catch (err) {
        app.log.error({ err }, '[admin] queue rebuild failed after track delete');
      }
      return { ok: true };
    });

    admin.get('/api/admin/clocks', async (_req, reply) => {
      reply.header('Cache-Control', 'no-store');
      return { clocks: listClocks(db) };
    });

    admin.post('/api/admin/clocks', async (req, reply) => {
      const result = validateClockInput(req.body || {}, null);
      if (result.error) return reply.code(400).send({ error: result.error });
      const clock = saveClock(db, result.values, null, Date.now());
      return reply.code(201).send({ clock });
    });

    admin.patch('/api/admin/clocks/:id', async (req, reply) => {
      const id = positiveId(req.params.id);
      if (!id) return reply.code(400).send({ error: 'Invalid clock id' });
      const existing = clockWithSlots(db, id);
      if (!existing) return reply.code(404).send({ error: 'Clock not found' });
      const result = validateClockInput(req.body || {}, existing);
      if (result.error) return reply.code(400).send({ error: result.error });
      const now = Date.now();
      const clock = saveClock(db, result.values, id, now);
      try {
        scheduler.rebuildQueue(now);
      } catch (err) {
        app.log.error({ err }, '[admin] queue rebuild failed after clock update');
      }
      return { clock };
    });

    admin.delete('/api/admin/clocks/:id', async (req, reply) => {
      const id = positiveId(req.params.id);
      if (!id) return reply.code(400).send({ error: 'Invalid clock id' });
      const info = db.prepare('DELETE FROM clocks WHERE id = ?').run(id);
      if (!info.changes) return reply.code(404).send({ error: 'Clock not found' });
      try {
        scheduler.rebuildQueue(Date.now());
      } catch (err) {
        app.log.error({ err }, '[admin] queue rebuild failed after clock delete');
      }
      return { ok: true };
    });

    admin.post('/api/admin/clocks/:id/duplicate', async (req, reply) => {
      const id = positiveId(req.params.id);
      if (!id) return reply.code(400).send({ error: 'Invalid clock id' });
      const existing = clockWithSlots(db, id);
      if (!existing) return reply.code(404).send({ error: 'Clock not found' });
      const copyName = `${existing.name} copy`.slice(0, 100);
      const result = validateClockInput({
        name: copyName,
        description: existing.description,
        slots: existing.slots.map((slot) => ({
          label: slot.label,
          genres: slot.genres,
          tiers: slot.tiers,
          minEnergy: slot.minEnergy,
          maxEnergy: slot.maxEnergy,
          weight: slot.weight
        }))
      }, null);
      if (result.error) return reply.code(400).send({ error: result.error });
      const clock = saveClock(db, result.values, null, Date.now());
      return reply.code(201).send({ clock });
    });

    admin.get('/api/admin/rotation', async (_req, reply) => {
      reply.header('Cache-Control', 'no-store');
      const rows = db.prepare(`
        SELECT rb.*, c.name AS clock_name
          FROM rotation_blocks rb
          LEFT JOIN clocks c ON c.id = rb.clock_id
         ORDER BY rb.priority DESC, rb.id ASC
      `).all();
      return { blocks: rows.map(serializeRotationBlock), timezone: config.stationTimeZone };
    });

    admin.post('/api/admin/rotation', async (req, reply) => {
      const result = validateRotationInput(req.body || {}, null);
      if (result.error) return reply.code(400).send({ error: result.error });
      const now = Date.now();
      const v = result.values;
      if (v.clock_id && !db.prepare('SELECT 1 AS ok FROM clocks WHERE id = ?').get(v.clock_id)) {
        return reply.code(400).send({ error: 'Selected clock does not exist' });
      }
      const info = db.prepare(`
        INSERT INTO rotation_blocks
          (name, start_minute, end_minute, days_of_week, genres_json, min_energy, max_energy,
           priority, weight, artist_separation_minutes, track_gap_minutes, clock_id, enabled, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        v.name, v.start_minute, v.end_minute, v.days_of_week, v.genres_json, v.min_energy, v.max_energy,
        v.priority, v.weight, v.artist_separation_minutes, v.track_gap_minutes, v.clock_id, v.enabled, now, now
      );
      const row = rotationBlockById(db, Number(info.lastInsertRowid));
      try {
        scheduler.rebuildQueue(now);
      } catch (err) {
        app.log.error({ err }, '[admin] queue rebuild failed after rotation create');
      }
      return reply.code(201).send({ block: serializeRotationBlock(row) });
    });

    admin.patch('/api/admin/rotation/:id', async (req, reply) => {
      const id = positiveId(req.params.id);
      if (!id) return reply.code(400).send({ error: 'Invalid rotation block id' });
      const existing = db.prepare('SELECT * FROM rotation_blocks WHERE id = ?').get(id);
      if (!existing) return reply.code(404).send({ error: 'Rotation block not found' });
      const result = validateRotationInput(req.body || {}, existing);
      if (result.error) return reply.code(400).send({ error: result.error });
      const v = result.values;
      if (v.clock_id && !db.prepare('SELECT 1 AS ok FROM clocks WHERE id = ?').get(v.clock_id)) {
        return reply.code(400).send({ error: 'Selected clock does not exist' });
      }
      db.prepare(`
        UPDATE rotation_blocks
           SET name = ?, start_minute = ?, end_minute = ?, days_of_week = ?, genres_json = ?,
               min_energy = ?, max_energy = ?, priority = ?, weight = ?,
               artist_separation_minutes = ?, track_gap_minutes = ?, clock_id = ?, enabled = ?, updated_at = ?
         WHERE id = ?
      `).run(
        v.name, v.start_minute, v.end_minute, v.days_of_week, v.genres_json, v.min_energy, v.max_energy,
        v.priority, v.weight, v.artist_separation_minutes, v.track_gap_minutes, v.clock_id, v.enabled, Date.now(), id
      );
      const row = rotationBlockById(db, id);
      try {
        scheduler.rebuildQueue(Date.now());
      } catch (err) {
        app.log.error({ err }, '[admin] queue rebuild failed after rotation update');
      }
      return { block: serializeRotationBlock(row) };
    });

    admin.delete('/api/admin/rotation/:id', async (req, reply) => {
      const id = positiveId(req.params.id);
      if (!id) return reply.code(400).send({ error: 'Invalid rotation block id' });
      const info = db.prepare('DELETE FROM rotation_blocks WHERE id = ?').run(id);
      if (!info.changes) return reply.code(404).send({ error: 'Rotation block not found' });
      try {
        scheduler.rebuildQueue(Date.now());
      } catch (err) {
        app.log.error({ err }, '[admin] queue rebuild failed after rotation delete');
      }
      return { ok: true };
    });

    admin.get('/api/admin/queue', async (req, reply) => {
      reply.header('Cache-Control', 'no-store');
      const limit = Math.max(1, Math.min(100, Number(req.query?.limit) || 25));
      const rows = scheduler.getQueue({ limit, at: Date.now() });
      return { queue: rows.map(serializeQueueRow) };
    });

    admin.post('/api/admin/queue/rebuild', async (_req, reply) => {
      const result = scheduler.rebuildQueue(Date.now());
      return { ok: true, result, scheduler: scheduler.status() };
    });

    admin.get('/api/admin/plays', async (req, reply) => {
      reply.header('Cache-Control', 'no-store');
      const limit = Math.max(1, Math.min(100, Number(req.query?.limit) || 20));
      const rows = db.prepare(`
        SELECT id, started_at, title, artist, source, duration_seconds, track_id
          FROM play_log
         ORDER BY started_at DESC, id DESC
         LIMIT ?
      `).all(limit);
      return {
        plays: rows.map((row) => ({
          id: row.id,
          startedAt: row.started_at,
          title: row.title,
          artist: row.artist,
          source: row.source,
          durationSeconds: row.duration_seconds,
          trackId: row.track_id
        }))
      };
    });
  });
}
