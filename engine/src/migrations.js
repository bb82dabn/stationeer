export const MIGRATIONS = [
  {
    version: 1,
    name: 'core',
    sql: `
      CREATE TABLE station_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'admin',
        created_at INTEGER NOT NULL
      );

      CREATE TABLE sessions (
        token_hash TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        csrf_token TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL
      );
      CREATE INDEX idx_sessions_expires ON sessions(expires_at);
      CREATE INDEX idx_sessions_user ON sessions(user_id);

      CREATE TABLE tracks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        filename TEXT NOT NULL UNIQUE,
        original_name TEXT,
        title TEXT NOT NULL,
        artist TEXT NOT NULL,
        album TEXT,
        genre TEXT,
        duration_seconds REAL NOT NULL,
        format TEXT,
        bitrate INTEGER,
        size_bytes INTEGER NOT NULL,
        active INTEGER NOT NULL DEFAULT 1,
        rotation_weight REAL NOT NULL DEFAULT 1,
        energy INTEGER,
        tier TEXT NOT NULL DEFAULT 'Medium',
        play_count INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        last_played_at INTEGER
      );
      CREATE INDEX idx_tracks_active ON tracks(active, genre);

      CREATE TABLE rotation_blocks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        start_minute INTEGER NOT NULL DEFAULT 0,
        end_minute INTEGER NOT NULL DEFAULT 1440,
        days_of_week TEXT NOT NULL DEFAULT '0,1,2,3,4,5,6',
        genres_json TEXT NOT NULL DEFAULT '[]',
        min_energy INTEGER,
        max_energy INTEGER,
        priority INTEGER NOT NULL DEFAULT 0,
        weight REAL NOT NULL DEFAULT 1,
        artist_separation_minutes INTEGER NOT NULL DEFAULT 60,
        track_gap_minutes INTEGER NOT NULL DEFAULT 120,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE schedule_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        channel_id TEXT NOT NULL DEFAULT 'main',
        block_id INTEGER REFERENCES rotation_blocks(id) ON DELETE SET NULL,
        track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
        slot_type TEXT NOT NULL DEFAULT 'music',
        scheduled_start INTEGER NOT NULL,
        scheduled_end INTEGER NOT NULL,
        served_at INTEGER,
        played_at INTEGER,
        skipped_at INTEGER,
        skip_reason TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX idx_schedule_queue
        ON schedule_runs(channel_id, skipped_at, played_at, served_at, scheduled_start);
      CREATE INDEX idx_schedule_track ON schedule_runs(track_id);

      CREATE TABLE play_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        started_at INTEGER NOT NULL,
        track_id INTEGER REFERENCES tracks(id) ON DELETE SET NULL,
        schedule_run_id INTEGER REFERENCES schedule_runs(id) ON DELETE SET NULL,
        title TEXT NOT NULL,
        artist TEXT NOT NULL,
        source TEXT NOT NULL,
        duration_seconds REAL,
        created_at INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX idx_play_log_schedule_run_unique
        ON play_log(schedule_run_id)
        WHERE schedule_run_id IS NOT NULL;
      CREATE INDEX idx_play_log_started ON play_log(started_at);

      CREATE TABLE live_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        live INTEGER NOT NULL,
        source TEXT NOT NULL DEFAULT 'obs',
        occurred_at INTEGER NOT NULL
      );
      CREATE INDEX idx_live_events_occurred ON live_events(occurred_at);
    `
  },
  {
    version: 2,
    name: 'clocks',
    sql: `
      CREATE TABLE clocks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        description TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE clock_slots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        clock_id INTEGER NOT NULL REFERENCES clocks(id) ON DELETE CASCADE,
        position INTEGER NOT NULL,
        slot_type TEXT NOT NULL DEFAULT 'music',
        label TEXT NOT NULL,
        params_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE(clock_id, position)
      );
      CREATE INDEX idx_clock_slots_clock ON clock_slots(clock_id, position);

      ALTER TABLE rotation_blocks
        ADD COLUMN clock_id INTEGER REFERENCES clocks(id) ON DELETE SET NULL;
      CREATE INDEX idx_rotation_blocks_clock ON rotation_blocks(clock_id);

      ALTER TABLE schedule_runs ADD COLUMN clock_id INTEGER REFERENCES clocks(id) ON DELETE SET NULL;
      ALTER TABLE schedule_runs ADD COLUMN clock_slot_id INTEGER REFERENCES clock_slots(id) ON DELETE SET NULL;
      ALTER TABLE schedule_runs ADD COLUMN clock_slot_index INTEGER;
      ALTER TABLE schedule_runs ADD COLUMN slot_label TEXT;
      ALTER TABLE schedule_runs ADD COLUMN slot_fallback INTEGER NOT NULL DEFAULT 0;
      CREATE INDEX idx_schedule_clock ON schedule_runs(clock_id, clock_slot_id);

      INSERT INTO clocks (name, description, created_at, updated_at)
      VALUES (
        'Continuous Music',
        'Default clock: one unconstrained music slot.',
        CAST(strftime('%s', 'now') AS INTEGER) * 1000,
        CAST(strftime('%s', 'now') AS INTEGER) * 1000
      );

      INSERT INTO clock_slots
        (clock_id, position, slot_type, label, params_json, created_at, updated_at)
      VALUES (
        (SELECT id FROM clocks ORDER BY id LIMIT 1),
        0,
        'music',
        'Any track',
        '{}',
        CAST(strftime('%s', 'now') AS INTEGER) * 1000,
        CAST(strftime('%s', 'now') AS INTEGER) * 1000
      );

      UPDATE rotation_blocks
         SET clock_id = (SELECT id FROM clocks ORDER BY id LIMIT 1)
       WHERE clock_id IS NULL;
    `
  },
  {
    version: 3,
    name: 'integrations_and_ai_dj',
    sql: `
      CREATE TABLE secret_settings (
        key TEXT PRIMARY KEY,
        ciphertext TEXT NOT NULL,
        iv TEXT NOT NULL,
        auth_tag TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      ALTER TABLE tracks ADD COLUMN content_hash TEXT;
      ALTER TABLE tracks ADD COLUMN source_type TEXT NOT NULL DEFAULT 'upload';
      ALTER TABLE tracks ADD COLUMN source_path TEXT;
      ALTER TABLE tracks ADD COLUMN musicbrainz_track_id TEXT;
      ALTER TABLE tracks ADD COLUMN musicbrainz_release_id TEXT;
      CREATE UNIQUE INDEX idx_tracks_content_hash_unique
        ON tracks(content_hash)
        WHERE content_hash IS NOT NULL;

      CREATE TABLE import_inbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        source_path TEXT NOT NULL UNIQUE,
        relative_path TEXT NOT NULL,
        filename TEXT NOT NULL,
        source_type TEXT NOT NULL DEFAULT 'watch_folder',
        status TEXT NOT NULL DEFAULT 'pending',
        title TEXT,
        artist TEXT,
        album TEXT,
        genre TEXT,
        duration_seconds REAL,
        format TEXT,
        bitrate INTEGER,
        size_bytes INTEGER NOT NULL,
        content_hash TEXT,
        duplicate_track_id INTEGER REFERENCES tracks(id) ON DELETE SET NULL,
        track_id INTEGER REFERENCES tracks(id) ON DELETE SET NULL,
        error TEXT,
        discovered_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        reviewed_at INTEGER
      );
      CREATE INDEX idx_import_inbox_status ON import_inbox(status, discovered_at);
      CREATE INDEX idx_import_inbox_hash ON import_inbox(content_hash);

      CREATE TABLE voice_segments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL,
        label TEXT NOT NULL,
        script TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'rendering',
        error TEXT,
        track_id INTEGER REFERENCES tracks(id) ON DELETE SET NULL,
        provider TEXT,
        voice TEXT,
        model TEXT,
        played_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX idx_voice_segments_inventory ON voice_segments(status, kind, played_at);
      CREATE INDEX idx_voice_segments_track ON voice_segments(track_id);
    `
  },
  {
    version: 4,
    name: 'album_art_covers',
    sql: `
      ALTER TABLE tracks ADD COLUMN cover_filename TEXT;
      ALTER TABLE tracks ADD COLUMN cover_mime TEXT;
    `
  }
];

export function applyMigrations(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at INTEGER NOT NULL
    );
  `);

  const applied = new Set(
    db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((row) => row.version)
  );
  const insert = db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)');
  const newlyApplied = [];

  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) continue;
    const run = db.transaction(() => {
      db.exec(migration.sql);
      insert.run(migration.version, migration.name, Date.now());
    });
    run();
    newlyApplied.push(migration.version);
  }

  return { currentVersion: MIGRATIONS.at(-1)?.version || 0, newlyApplied };
}
