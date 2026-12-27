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
