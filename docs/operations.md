# Operating Stationeer

## Health and readiness

- `GET /healthz` proves the backend process and SQLite connection are alive.
- `GET /readyz` is the meaningful stream check. It returns `503` until:
  - SQLite is readable
  - the delayed relay is connected to Icecast
  - the relay has produced a startup-delayed audio buffer
  - a recent MP3 chunk arrived from Icecast

```bash
curl -fsS http://127.0.0.1:3738/healthz
curl -fsS http://127.0.0.1:3738/readyz
```

A missing Icecast mount or a stopped Liquidsoap container keeps `/readyz` unready while `/healthz` remains alive.

## Logs

```bash
docker compose ps
docker compose logs -f stationeer
docker compose logs -f liquidsoap
docker compose logs -f icecast
```

The backend logs request completion and playout callbacks. Liquidsoap logs playlist requests, Harbor connects/disconnects, and Icecast connection state. Do not paste `.env`, session cookies, setup tokens, or full Icecast configuration into issue reports.

## Library behavior

Supported extensions are `.mp3`, `.flac`, `.m4a`, `.aac`, `.ogg`, `.oga`, `.opus`, and `.wav`. Files are saved under generated filenames in `data/uploads/`; the original filename is retained only as metadata. The public web server never serves raw uploads. Liquidsoap reads the mounted upload directory directly.

Uploads are parsed with `music-metadata`; files whose duration cannot be determined are rejected. Metadata fields can be overridden on upload or later in the track editor.

Deleting a track removes its future scheduled rows and its audio file. A track that has been served to Liquidsoap but has not yet reported playback is protected from deletion and returns `409`.

## Themes and station styling

The **Settings** tab includes a **Station look** panel that styles the public listener page:

- Built-in station themes: Midnight Amber, Electric Cyan, Sunset Coral, Forest Signal, Royal Purple, Daylight
- **Custom look** with brand color, background color, text color, font style (Modern, Serif, Retro Mono), and corner style (Rounded, Soft, Square)
- Live preview before saving
- `PATCH /api/admin/station/style` validates hex colors, enums, and CSRF before saving
- Public `/api/station` returns a resolved theme; the listener page applies the palette as CSS variables

The admin itself has an independent **Admin theme** picker in the header: Console Dark, Paper Light, Ocean, Sunset, and High Contrast. The admin theme is stored per browser in local storage and does not change the public station theme. Operator credentials, status data, and layout remain unchanged across admin themes.

Custom station themes derive panel, border, and muted colors from the chosen background/text pair and automatically pick a readable accent text color and light/dark browser color scheme. The public stream URL and playback behavior do not change with themes.

### Logo, photo backgrounds, and album art

The Station look panel also manages branding assets:

- **Station logo:** PNG, JPG, WebP, or GIF up to 2 MB, shown in the listener header and UI preview. Served only through `/branding/logo`; old files are replaced and removed.
- **Background photo:** PNG, JPG, WebP, or GIF up to 8 MB, stored under `data/branding/` and served through `/branding/background`.
- **Background style:** Theme colors (default), My photo (custom photo with a readability overlay and translucent player card), or Now-playing album art (uses the current track's extracted cover art, falling back to theme colors when none exists).
- **Album art extraction:** Uploaded audio and approved Inbox imports save embedded cover art under `data/covers/` and expose it via `/covers/<filename>`. Now-playing API responses include `coverUrl`. Files are validated by magic bytes, not file extension.

Branding files and cover art are stored under the `data/` tree and must be included in any filesystem backup alongside the database and uploads. Only PNG, JPG, WebP, and GIF raster images are accepted; SVG and other active content are rejected. Upload endpoints require admin authentication and CSRF.

## On Air control and live-source drop

The admin **On Air** tab is the broadcast control center. It shows the delayed public now-playing item, public stream readiness, current delayed relay listeners, live-input state, scheduler state, configured stream delay, the next items from the protected queue, and recent Liquidsoap playback reports.

**Listeners** is the number of clients currently attached to the backend's stable relay. It is a live connection count, not a unique-visitor or historical analytics figure, and resets when the backend restarts.

**Drop live source** is available while a live source is active. It sends `live.stop` to Liquidsoap over the private Compose `control` network and only reports success after Liquidsoap returns a complete, non-error response. On success the backend records a live-off event and automation returns to the stream. If the control socket is unavailable, times out, or returns `ERROR:`, the API returns `502` and leaves live state unchanged. The Liquidsoap control port (`1234`) must never be published.

The backend reads these private control settings from Compose environment:

- `LIQUIDSOAP_HOST` (default `liquidsoap`)
- `LIQUIDSOAP_TELNET_PORT` (default `1234`)
- `LIQUIDSOAP_CONTROL_TIMEOUT_MS` (default `2000`)

## Secure integration settings

Lidarr API keys, LLM API keys, and TTS API keys are stored in the `secret_settings` table encrypted with AES-256-GCM. The key comes from `SETTINGS_ENCRYPTION_KEY`, a 64-hex-character secret generated by `scripts/init.mjs` and kept only in `.env`. The API exposes only `*Configured` booleans and never returns secret values.

Back up the database and keep `.env` safe together: restoring a database without the matching `SETTINGS_ENCRYPTION_KEY` means integration keys must be entered again. Rotating `SETTINGS_ENCRYPTION_KEY` has the same effect.

## Acquisition Inbox and Lidarr

- Watch folder: `IMPORT_DIR` (default `/data/import`, host `data/import`).
- Files under `<watch>/lidarr/` get source type `lidarr`; all other files get `watch_folder`.
- Scans run periodically (`IMPORTER_POLL_MS`, default 30s, plus a manual **Scan now** button) and skip hidden files, symlinks, files still changing (`IMPORTER_STABILITY_MS`), unsupported extensions, and files over `MAX_UPLOAD_MB`.
- Metadata and duration are parsed before an item becomes pending. Invalid files appear as `failed`; files whose SHA-256 matches an existing library track appear as `duplicate`; source files are never changed or deleted.
- Approving copies the source into Stationeer's private upload directory, records provenance and the content hash, and rebuilds the queue. Auto-approve is available but off by default.
- Lidarr URL and API key are configured in the **Inbox** tab. **Test connection** calls Lidarr `/api/v1/system/status` with the saved key. The key is encrypted and never returned.
- Prowlarr, Sonarr, Radarr, etc. do not need direct credentials. Any audio file placed in the watch folder is handled by the same Inbox. Stationeer does not manage indexers, download clients, or Lidarr libraries and does not extract audio from video.

Example bind mount for a Lidarr library or export folder (read-only, mounted inside the Stationeer data directory):

```yaml
volumes:
  - ./data:/data
  - /srv/lidarr/radio-import:/data/import/lidarr:ro
```

If you change Compose mounts, recreate the `stationeer` service. Ensure the host UID/GID (`STATIONEER_UID`/`STATIONEER_GID`) can read the mounted files.

## AI DJ / Station Voice

The AI DJ profile is configured in the **AI DJ** tab:

- **Script mode `template`** needs no LLM. Default templates substitute station name, tagline, persona, local day, and time.
- **Script mode `openai`** posts a bounded, grounded prompt to an OpenAI-compatible chat completions endpoint. If the endpoint fails, the render falls back to the template and returns a warning.
- **TTS `openai`** posts `{model, voice, input, response_format:"wav"}` to the configured endpoint (for example a local Kokoro OpenAI-compatible server) with optional Bearer key.
- **TTS `selfhosted`** posts `{text, kind, voice, style, model, format:"wav"}` to a Stationeer-compatible `/synthesize` service with optional `X-Internal-Token`.
- `AI_REQUEST_TIMEOUT_MS` bounds LLM requests; TTS requests allow up to 120 seconds. Keep this generous for CPU/GPU local TTS.
- Auto-render maintains `inventoryPerKind` ready segments for station ID, time check, and generic kinds. Manual **Render voice segment** always works when AI DJ is enabled.

Rendered audio is stored with private uploads and tracked in `voice_segments`; voice tracks are hidden from the music library and music selection pool. Clock slots of type `voice` consume ready matching segments in order and fall back to music (marked in the Queue view) when none is ready. A failed render never blocks playout.

Add a voice slot in the **Clocks** tab: choose slot type **AI DJ voice**, pick station ID, time check, or generic break, then save. Rebuild the queue or let the scheduler horizon refresh to place ready segments.

Do not enable cloud providers unless you intend to send station copy and track context over the network. The core engine has no telemetry; AI DJ only contacts the endpoints you configure.

## Clocks

A clock is a reusable, ordered sequence of **music** slots. Each slot can define:

- a display label shown in the queue
- a genre allow-list
- a tier allow-list (`Power`, `Heavy`, `Medium`, `Light`, `Specialty`, `Recurrent`)
- minimum and maximum energy
- a selection weight multiplier

Assign a clock to a rotation block to make the scheduler repeat its slots in order for that block. The block's own genres and energy range still apply first; clock slots narrow that eligible pool further. When a slot has no matching tracks, the scheduler falls back to the block pool, records the row with `slot_fallback=1`, and shows **(fallback)** in the queue view. Slot order is preserved across protected queue rebuilds.

A clock can be edited, duplicated, or deleted in the admin **Clocks** tab. Deleting a clock leaves its blocks connected to free rotation rather than deleting the blocks.

Clocks currently contain music slots only. Shared schedules/templates that group multiple blocks and non-music slot types are future work.

## Rotation and scheduling

Each enabled rotation block defines:

- start and end minute of day (`0`–`1440`, with `1440` meaning midnight at the end of the day)
- weekday set, `0` Sunday through `6` Saturday
- optional genre allow-list; blank means every genre
- optional energy range
- priority; higher priority wins for overlapping blocks
- block weight and per-track rotation weights
- optional clock assignment; without a clock, the block uses free rotation across its eligible track pool

The scheduler works in the station timezone (`TZ`, default `UTC`) and maintains a four-hour horizon. It runs every 30 minutes, only one tick at a time, and defers the initial tick until after the HTTP server starts listening.

Queue safety rules:

- Clock slots run in order and persist their slot index and label on scheduled rows.
- Each slot narrows the block pool by genre, tier, energy, or weight; if no track matches, the block pool is used and the fallback is marked.
- Each track is selected with weighted rotation.
- The immediate previous track is avoided whenever alternatives exist.
- Artist separation and per-track gap are relaxed progressively if the eligible pool is too small.
- Rows already served to Liquidsoap are never deleted or rewritten by a rebuild.
- A rebuild deletes only unserved, unplayed rows at or beyond the eight-minute lead window, then regenerates from the end of the remaining queue.
- If no eligible item exists, Liquidsoap receives `404` and stays on brief silence. It never falls back to an unscheduled library file.

Use **Rebuild queue** in the admin Queue tab after unusual programming changes or stale queue conditions. The scheduler also tops up the horizon automatically.

## Stream delay and metadata

The public listener uses only `/stream-stable`. The backend reads the private Icecast mount `/stream` and releases audio after `STABLE_STREAM_DELAY_SECONDS` (30 seconds by default). New listeners receive a bounded startup burst behind the delayed cursor so players can prime without hearing audio ahead of the delay.

Public now-playing metadata is aligned to the delayed stream using the configured delay plus `STABLE_METADATA_LAG_SECONDS`. Live-input transitions are recorded as timestamped events so they are delayed consistently with audio.

Readiness will remain `stream: unavailable` or `stream: connecting` when:

- Liquidsoap is still loading
- Liquidsoap cannot connect to Icecast
- Icecast credentials do not match between generated config and `.env`
- the container cannot reach the backend over the Compose network

Check Liquidsoap and Icecast logs first.

## Backups and restore

Create an online SQLite backup:

```bash
docker compose exec stationeer node scripts/backup.mjs
```

On the host, equivalent invocation after loading `.env` is:

```bash
node scripts/backup.mjs
```

Backups are named `stationeer-<timestamp>.sqlite` under `data/backups/` and pruned by `BACKUP_RETENTION_COUNT` (default 14). The backup uses SQLite's backup API, so it is safe while the station is running. Audio files under `data/uploads/` are not part of the database backup; back them up separately or snapshot the whole `data/` directory.

Restore procedure:

```bash
docker compose stop
# Keep the current database aside for investigation.
mkdir -p data/restore-safety
cp data/stationeer.sqlite data/stationeer.sqlite-wal data/stationeer.sqlite-shm data/restore-safety/ 2>/dev/null || true
rm -f data/stationeer.sqlite-wal data/stationeer.sqlite-shm
cp data/backups/stationeer-<timestamp>.sqlite data/stationeer.sqlite
chmod 600 data/stationeer.sqlite
docker compose start
curl -fsS http://127.0.0.1:3738/healthz
```

Test a restore periodically on a non-production copy. Audio files must also exist for restored scheduled rows; missing files are skipped and marked with `audio file missing`.

## Secret rotation

Secrets are generated by `scripts/init.mjs` and stored in `.env`. To rotate a secret:

1. Back up the database.
2. Edit the value in `.env` to a new strong random value.
3. Run `node scripts/init.mjs` to regenerate `data/private/icecast.xml` with the new Icecast credentials. The initializer retains values that are already present in `.env`.
4. Recreate the affected services:

   ```bash
   docker compose up -d --force-recreate stationeer liquidsoap icecast
   ```

Affected services:

- `SETTINGS_ENCRYPTION_KEY`: backend only; existing encrypted integration keys become unreadable and must be re-entered in the Inbox and AI DJ tabs
- `INTERNAL_TOKEN`: backend and Liquidsoap
- `LIVE_PASSWORD`: Liquidsoap and every OBS/Harbor client
- `ICECAST_SOURCE_PASSWORD`: Icecast and Liquidsoap
- `ICECAST_RELAY_PASSWORD`, `ICECAST_ADMIN_PASSWORD`: Icecast
- `SETUP_TOKEN`: only used before first-run setup; it can be removed or rotated after setup, but leaving a random value in `.env` is harmless

Rotating secrets invalidates active live-source sessions and requires clients to reconnect. Existing browser sessions remain valid unless the database is restored.

## Resetting a station

There is no factory-reset endpoint. To deliberately start over, stop the stack and remove the runtime state:

```bash
docker compose down
# Inspect before removing. Audio uploads and the database will be lost.
ls -la data
rm -f data/stationeer.sqlite data/stationeer.sqlite-wal data/stationeer.sqlite-shm
# Remove uploaded files only when you intend to delete them.
# rm -f data/uploads/<file>
node scripts/init.mjs
docker compose up -d
```

Never run `git clean -x` on a live station checkout; ignored paths contain the database, audio uploads, backups, and private configuration.

## Security notes

- No default administrator password exists.
- First-run setup is protected by the generated `SETUP_TOKEN` and is disabled once complete.
- Admin sessions are stored hashed in SQLite; cookies are HTTP-only and SameSite=Lax. Set `COOKIE_SECURE=true` behind HTTPS.
- State-changing admin routes require the per-session CSRF token.
- Internal playout routes require `X-Internal-Token`; comparison is constant-time.
- Uploaded content is parsed and stored with generated names; raw uploads are not statically served.
- The public API emits security headers with a same-origin content security policy. HSTS is emitted only when `COOKIE_SECURE=true`.
- No telemetry or outbound service is required for the core engine.
- Keep the host and container images updated and run `npm audit --omit=dev` as part of dependency review.

## Music and content rights

Stationeer does not grant rights to audio. Only upload and broadcast material you are allowed to use. Station operators are responsible for licensing, royalties, takedowns, and compliance in their jurisdiction.
