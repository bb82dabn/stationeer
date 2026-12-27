import { chmod, copyFile, mkdir, readdir, stat, unlink } from 'node:fs/promises';
import { extname, join, relative } from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseFile } from 'music-metadata';
import { ALLOWED_AUDIO_EXTENSIONS, sha256File } from '../files.js';
import { getSettingJson, setSetting } from '../db.js';
import { writeCoverFile } from '../branding.js';

function importError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function serializeImport(row) {
  return {
    id: row.id,
    sourcePath: row.source_path,
    relativePath: row.relative_path,
    filename: row.filename,
    sourceType: row.source_type,
    status: row.status,
    title: row.title,
    artist: row.artist,
    album: row.album,
    genre: row.genre,
    durationSeconds: row.duration_seconds,
    format: row.format,
    bitrate: row.bitrate,
    sizeBytes: row.size_bytes,
    contentHash: row.content_hash,
    duplicateTrackId: row.duplicate_track_id,
    trackId: row.track_id,
    error: row.error,
    discoveredAt: row.discovered_at,
    updatedAt: row.updated_at,
    reviewedAt: row.reviewed_at
  };
}

export function createImporter({ db, config, scheduler, logger = null, parseFileFn = parseFile, hashFileFn = sha256File }) {
  const importDir = config.importDir;
  let ticking = false;
  let timer = null;
  let initialTimer = null;

  db.prepare(`
    INSERT OR IGNORE INTO station_settings (key, value, updated_at)
    VALUES ('integrations.import', '{"autoApprove":false}', ?)
  `).run(Date.now());

  function getSettings() {
    const stored = getSettingJson(db, 'integrations.import', {}) || {};
    return {
      autoApprove: stored.autoApprove === true,
      watchDir: importDir,
      lastScan: getSettingJson(db, 'integrations.import.lastScan', null)
    };
  }

  function updateSettings(input = {}) {
    const current = getSettings();
    const autoApprove = input.autoApprove !== undefined ? input.autoApprove === true : current.autoApprove;
    setSetting(db, 'integrations.import', { autoApprove });
    return getSettings();
  }

  function list({ status = null, limit = 100 } = {}) {
    const safeLimit = Math.max(1, Math.min(250, Number(limit) || 100));
    const rows = status
      ? db.prepare('SELECT * FROM import_inbox WHERE status = ? ORDER BY discovered_at DESC, id DESC LIMIT ?').all(status, safeLimit)
      : db.prepare('SELECT * FROM import_inbox ORDER BY discovered_at DESC, id DESC LIMIT ?').all(safeLimit);
    const counts = Object.fromEntries(
      db.prepare('SELECT status, COUNT(*) AS n FROM import_inbox GROUP BY status').all().map((row) => [row.status, Number(row.n)])
    );
    return { imports: rows.map(serializeImport), counts };
  }

  async function walk(dir, depth, files) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (err) {
      if (err?.code === 'ENOENT') return;
      throw err;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (depth < config.importer.maxDepth) await walk(full, depth + 1, files);
      } else if (entry.isFile() && ALLOWED_AUDIO_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
        files.push(full);
      }
    }
  }

  async function scanOnce() {
    if (ticking) return { skipped: true };
    ticking = true;
    await mkdir(importDir, { recursive: true });
    const settings = getSettings();
    const result = { discovered: 0, pending: 0, approved: 0, duplicates: 0, failed: 0, skipped: 0 };
    try {
      const files = [];
      await walk(importDir, 0, files);
      files.sort();
      for (const file of files) {
        const existing = db.prepare('SELECT id FROM import_inbox WHERE source_path = ?').get(file);
        if (existing) {
          result.skipped += 1;
          continue;
        }
        let fileStat;
        try {
          fileStat = await stat(file);
        } catch {
          result.skipped += 1;
          continue;
        }
        if (!fileStat.isFile() || fileStat.size <= 0 || fileStat.size > config.maxUploadBytes) {
          result.skipped += 1;
          continue;
        }
        if (config.importer.stabilityMs > 0 && Date.now() - fileStat.mtimeMs < config.importer.stabilityMs) {
          result.skipped += 1;
          continue;
        }
        result.discovered += 1;
        const relativePath = relative(importDir, file).replace(/\\/g, '/');
        const filename = relativePath.split('/').at(-1) || 'audio';
        const sourceType = relativePath.startsWith('lidarr/') ? 'lidarr' : 'watch_folder';
        const now = Date.now();
        let contentHash;
        try {
          contentHash = await hashFileFn(file);
        } catch (err) {
          insertInbox({
            file, relativePath, filename, sourceType, sizeBytes: fileStat.size,
            status: 'failed', error: `Could not read file: ${err.message}`, now
          });
          result.failed += 1;
          continue;
        }
        const duplicate = db.prepare('SELECT id, title, artist FROM tracks WHERE content_hash = ?').get(contentHash);
        if (duplicate) {
          insertInbox({
            file, relativePath, filename, sourceType, sizeBytes: fileStat.size,
            title: duplicate.title, artist: duplicate.artist, contentHash,
            status: 'duplicate', duplicateTrackId: duplicate.id,
            error: `Already in library as "${duplicate.title}" by ${duplicate.artist}`, now
          });
          result.duplicates += 1;
          continue;
        }
        let metadata;
        try {
          metadata = await parseFileFn(file, { duration: true });
        } catch {
          insertInbox({
            file, relativePath, filename, sourceType, sizeBytes: fileStat.size,
            contentHash, status: 'failed', error: 'The file is not readable audio', now
          });
          result.failed += 1;
          continue;
        }
        const duration = Number(metadata.format?.duration);
        if (!Number.isFinite(duration) || duration <= 0) {
          insertInbox({
            file, relativePath, filename, sourceType, sizeBytes: fileStat.size,
            contentHash, status: 'failed', error: 'Could not determine audio duration', now
          });
          result.failed += 1;
          continue;
        }
        const common = metadata.common || {};
        const fallbackTitle = filename.replace(/\.[^.]+$/, '') || 'Unknown Track';
        const parsedGenre = Array.isArray(common.genre) ? common.genre.join(', ') : common.genre;
        const inboxId = insertInbox({
          file, relativePath, filename, sourceType, sizeBytes: fileStat.size,
          title: String(common.title || fallbackTitle).trim().slice(0, 250) || fallbackTitle,
          artist: String(common.artist || 'Unknown Artist').trim().slice(0, 250) || 'Unknown Artist',
          album: common.album ? String(common.album).trim().slice(0, 250) : null,
          genre: parsedGenre ? String(parsedGenre).trim().slice(0, 100) : null,
          durationSeconds: duration,
          format: String(metadata.format?.container || extname(filename).slice(1)).slice(0, 50),
          bitrate: Number.isFinite(Number(metadata.format?.bitrate)) ? Math.round(Number(metadata.format.bitrate)) : null,
          contentHash, status: 'pending', now
        });
        result.pending += 1;
        if (settings.autoApprove) {
          try {
            await approveImport(inboxId, { actor: 'auto-import' });
            result.approved += 1;
            result.pending -= 1;
          } catch (err) {
            db.prepare('UPDATE import_inbox SET error = ?, updated_at = ? WHERE id = ?')
              .run(String(err.message || err).slice(0, 500), Date.now(), inboxId);
          }
        }
      }
      const scanInfo = { at: Date.now(), ...result };
      setSetting(db, 'integrations.import.lastScan', scanInfo);
      logger?.info?.({ result }, '[importer] inbox scan complete');
      return result;
    } catch (err) {
      const scanInfo = { at: Date.now(), error: String(err.message || err), ...result };
      setSetting(db, 'integrations.import.lastScan', scanInfo);
      logger?.error?.({ err }, '[importer] inbox scan failed');
      throw err;
    } finally {
      ticking = false;
    }
  }

  function insertInbox({ file, relativePath, filename, sourceType, sizeBytes, title = null, artist = null, album = null, genre = null, durationSeconds = null, format = null, bitrate = null, contentHash = null, status = 'pending', duplicateTrackId = null, error = null, now = Date.now() }) {
    const info = db.prepare(`
      INSERT INTO import_inbox
        (source_path, relative_path, filename, source_type, status, title, artist, album, genre,
         duration_seconds, format, bitrate, size_bytes, content_hash, duplicate_track_id, error,
         discovered_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      file, relativePath, filename, sourceType, status, title, artist, album, genre,
      durationSeconds, format, bitrate, sizeBytes, contentHash, duplicateTrackId, error,
      now, now
    );
    return Number(info.lastInsertRowid);
  }

  async function approveImport(id, { actor = 'admin' } = {}) {
    const row = db.prepare('SELECT * FROM import_inbox WHERE id = ?').get(id);
    if (!row) throw importError('Import not found', 404);
    if (row.status === 'approved' && row.track_id) {
      return db.prepare('SELECT * FROM tracks WHERE id = ?').get(row.track_id);
    }
    if (row.status !== 'pending') throw importError(`Only pending imports can be approved (current: ${row.status})`, 409);
    const duplicate = row.content_hash
      ? db.prepare('SELECT id, title, artist FROM tracks WHERE content_hash = ?').get(row.content_hash)
      : null;
    if (duplicate) {
      db.prepare(`
        UPDATE import_inbox
           SET status = 'duplicate', duplicate_track_id = ?, error = ?, updated_at = ?, reviewed_at = ?
         WHERE id = ?
      `).run(duplicate.id, `Already in library as "${duplicate.title}" by ${duplicate.artist}`, Date.now(), Date.now(), id);
      throw importError('This audio file is already in the library', 409);
    }
    let sourceStat;
    try {
      sourceStat = await stat(row.source_path);
    } catch {
      throw importError('Source file is no longer available. Rescan the inbox folder.', 409);
    }
    if (!sourceStat.isFile()) throw importError('Source path is not a file', 409);
    const ext = extname(row.filename).toLowerCase();
    if (!ALLOWED_AUDIO_EXTENSIONS.has(ext)) throw importError('Unsupported audio extension', 400);
    const filename = `${randomUUID()}${ext}`;
    const target = join(config.uploadDir, filename);
    await copyFile(row.source_path, target);
    let cover = null;
    try {
      await chmod(target, 0o600);
      try {
        const metadata = await parseFileFn(row.source_path, { duration: true });
        cover = await writeCoverFile(config, metadata);
      } catch (err) {
        logger?.warn?.({ err, importId: id }, '[importer] cover extraction failed');
      }
      const now = Date.now();
      let trackId;
      try {
        trackId = db.transaction(() => {
          const info = db.prepare(`
            INSERT INTO tracks
              (filename, original_name, title, artist, album, genre, duration_seconds, format,
               bitrate, size_bytes, active, rotation_weight, tier, content_hash, source_type,
               source_path, cover_filename, cover_mime, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 'Medium', ?, ?, ?, ?, ?, ?, ?)
          `).run(
            filename,
            row.filename,
            row.title || row.filename.replace(/\.[^.]+$/, '') || 'Unknown Track',
            row.artist || 'Unknown Artist',
            row.album,
            row.genre,
            Number(row.duration_seconds) || 1,
            row.format,
            row.bitrate,
            Number(row.size_bytes) || sourceStat.size,
            row.content_hash,
            row.source_type,
            row.source_path,
            cover?.filename || null,
            cover?.mime || null,
            now,
            now
          );
          const newTrackId = Number(info.lastInsertRowid);
          db.prepare(`
            UPDATE import_inbox
               SET status = 'approved', track_id = ?, error = NULL, updated_at = ?, reviewed_at = ?
             WHERE id = ?
          `).run(newTrackId, now, now, id);
          return newTrackId;
        })();
      } catch (err) {
        await unlink(target).catch(() => {});
        if (cover?.filename) await unlink(join(config.coversDir, cover.filename)).catch(() => {});
        if (/UNIQUE constraint failed: tracks\.content_hash/.test(String(err.message))) {
          throw importError('This audio file is already in the library', 409);
        }
        throw err;
      }
      try {
        scheduler.rebuildQueue(Date.now());
      } catch (err) {
        logger?.error?.({ err }, '[importer] queue rebuild failed after approval');
      }
      logger?.info?.({ importId: id, trackId, actor }, '[importer] import approved');
      return db.prepare('SELECT * FROM tracks WHERE id = ?').get(trackId);
    } catch (err) {
      if (err?.statusCode) throw err;
      await unlink(target).catch(() => {});
      throw err;
    }
  }

  function rejectImport(id) {
    const row = db.prepare('SELECT status FROM import_inbox WHERE id = ?').get(id);
    if (!row) throw importError('Import not found', 404);
    if (row.status !== 'pending' && row.status !== 'duplicate' && row.status !== 'failed') {
      throw importError(`Only pending, duplicate, or failed imports can be rejected (current: ${row.status})`, 409);
    }
    const now = Date.now();
    db.prepare("UPDATE import_inbox SET status = 'rejected', updated_at = ?, reviewed_at = ? WHERE id = ?")
      .run(now, now, id);
    return db.prepare('SELECT * FROM import_inbox WHERE id = ?').get(id);
  }

  function start(log = logger) {
    if (!config.importer.startScanner) return;
    if (log) logger = log;
    initialTimer = setTimeout(() => {
      initialTimer = null;
      scanOnce().catch((err) => logger?.error?.({ err }, '[importer] initial scan failed'));
    }, 5000);
    initialTimer.unref?.();
    timer = setInterval(() => {
      scanOnce().catch((err) => logger?.error?.({ err }, '[importer] scan failed'));
    }, config.importer.pollMs);
    timer.unref?.();
  }

  function stop() {
    if (initialTimer) clearTimeout(initialTimer);
    if (timer) clearInterval(timer);
    initialTimer = null;
    timer = null;
  }

  return { getSettings, updateSettings, list, scanOnce, approveImport, rejectImport, start, stop };
}
