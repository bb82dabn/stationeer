# Stationeer — Self-hosted internet radio automation

**Run a radio station from your own server.** Add tracks, listen to the automatic rotation powered by Liquidsoap and Icecast, then build a schedule or take over live. Listeners tune in through a branded web player with a configurable broadcast delay.

**[Download v0.1.0 (source ZIP)](https://github.com/bb82dabn/stationeer/releases/download/v0.1.0/stationeer-v0.1.0.zip)** · [Release notes](https://github.com/bb82dabn/stationeer/releases/tag/v0.1.0)

Extract the ZIP and skip the Git clone and directory change in the quick start.

[Quick start](#quick-start) · [Screenshots](#screenshots) · [Backup](#backup) · [Deployment](#deployment) · [Full installation guide](docs/install.md)

You supply the server, the audio and the rights to broadcast it. For synchronized TV and radio channels, see [StreamTumi](https://github.com/bb82dabn/streamtumi).

## Screenshots

Screenshots show the **Night Signal Radio** demo station running on Stationeer.

![Stationeer public listener page](docs/screenshots/listener.png)

![Stationeer On Air broadcast control](docs/screenshots/admin-onair.png)

| Acquisition Inbox and Lidarr bridge | AI DJ / Station Voice |
| --- | --- |
| ![Stationeer acquisition inbox](docs/screenshots/admin-inbox.png) | ![Stationeer AI DJ control](docs/screenshots/admin-aidj.png) |

| Station look studio | Photo background + logo theme |
| --- | --- |
| ![Stationeer theme studio](docs/screenshots/admin-settings.png) | ![Stationeer logo and photo background](docs/screenshots/listener-photo-theme.png) |

| Daylight listener theme | Mobile listener |
| --- | --- |
| ![Stationeer Daylight listener theme](docs/screenshots/listener-daylight.png) | <img src="docs/screenshots/listener-mobile.png" alt="Stationeer mobile listener" width="280"> |

| Music library and upload | Clock editor (advanced) |
| --- | --- |
| ![Stationeer music library admin](docs/screenshots/admin-library.png) | ![Stationeer clock editor](docs/screenshots/admin-clocks.png) |

![Stationeer queue and history](docs/screenshots/admin-queue.png)

## Themes

- **Station themes:** Midnight Amber, Electric Cyan, Sunset Coral, Forest Signal, Royal Purple, Daylight, and a Custom look with your own colors, font, and corners — previewed live in **Settings**.
- **Admin themes:** Console Dark, Paper Light, Ocean, Sunset, and High Contrast, selected independently in the header.

## Station controls

- First-run setup with a generated one-time token and no default password
- Beginner-friendly admin with only **Home**, **Music**, and **Settings** up front, a guided four-step checklist, drag-and-drop multi-song uploads, plain-language labels, a **Fix my station** recovery button, and all other tabs/fields behind **Show advanced**
- Theme studio with six built-in station themes, custom brand/background/text colors, serif/sans/mono font styles, rounded/soft/square corners, live preview, and five operator admin themes (Console Dark, Paper Light, Ocean, Sunset, High Contrast)
- Branding uploads: custom station logo, custom photo background, or now-playing album-art background with readable overlays; embedded cover art is imported from uploaded and Inbox audio
- Administrator login, database-backed sessions, CSRF protection, and rate-limited authentication
- Audio upload and metadata parsing for MP3, FLAC, M4A/AAC, OGG/Opus, and WAV, with SHA-256 duplicate detection
- Track editing, activation, deletion, and private audio storage
- On Air broadcast control center with delayed now-playing, stream/listener/scheduler health, listener count, upcoming queue, recent plays, and fail-closed live-source drop
- Acquisition Inbox with read-only watch folders, Lidarr connection testing, encrypted API key storage, content-hash dedupe, manual approval, auto-approve, and rejected/duplicate/failed diagnostics
- AI DJ / Station Voice with encrypted provider keys, local templates or OpenAI-compatible LLM scripts, local/cloud TTS adapters, prepared voice inventory, voice clock slots, and automatic music fallback when a voice break is unavailable
- Reusable clocks with ordered music slots, per-slot genre/tier/energy filters, slot weights, duplication, AI voice slots, and automatic fallback marking
- Rotation blocks with time windows, weekdays, genre filters, energy filters, priorities, weights, artist/track separation, and optional clock assignment
- A rolling scheduler that materializes a four-hour horizon, repeats clock slots in order, respects an eight-minute lead window, and never overwrites items already served to playout
- Liquidsoap playout through private Icecast with backend track-change reporting
- Optional OBS/Harbor live input with priority over automation and one-click return to automation from On Air
- A delayed public stream at `/stream-stable` with delayed now-playing metadata
- Health and readiness endpoints, SQLite backups, and a draft admin/listener interface

Shared multi-block schedule templates, bundled GPU TTS models, news/weather feeds, track-intro scripting, submissions, artist accounts, charts, requests, voting, analytics, email, payments, Reddit ingestion, native apps, and Roku are intentionally not part of this slice.

## Requirements

- Linux host or virtual machine (a small VPS or home server is enough)
- Docker Engine with Docker Compose v2
- Node.js 20 or newer for the initializer, backup script, and local checks

## Quick start

With Git installed, start on the machine running Docker. If you already have the project, skip the first two lines.

```bash
git clone https://github.com/bb82dabn/stationeer.git
cd stationeer
node scripts/init.mjs
docker compose up -d --build

# Read the setup token only when you are ready to create the administrator.
grep '^SETUP_TOKEN=' .env
```

Open <http://localhost:3738/admin>, paste the setup token, choose a password, and name your station. Then follow the **Home** checklist:

1. Drop one or more songs into **Music** (or choose them).
2. Open <http://localhost:3738> and press **Listen**.

Songs play automatically once added. If anything looks stuck, press **Fix my station** on Home.

Schedule, Inbox, AI DJ, Clocks, and Queue are available under **Show advanced**. Optional fields and provider details stay inside collapsed panels.

The stream takes up to about 40 seconds to become ready after startup: Liquidsoap starts, connects to Icecast, and the backend fills the configured delay window.

The generated `.env` and `data/` directory contain secrets and runtime state. They are ignored by git and Docker build context. Do not commit them.

## How the airchain works

```text
Admin UI / API
      |
      v
Stationeer backend (Fastify + SQLite)
  | library, rotation blocks, rolling queue, play history, stable relay
  |
  |-- GET /api/internal/next-track ------> Liquidsoap
  |-- POST /api/internal/track-change <--- Liquidsoap
  |-- POST /api/internal/live-status <---- Liquidsoap
                                              |
                                              v
                                         Icecast (private)
                                              |
                                              v
                                      GET /stream-stable
                                      (backend-delayed public stream)
```

Only the Stationeer backend publishes host ports by default:

- `127.0.0.1:3738` — web, API, and `/stream-stable`
- `127.0.0.1:8005` — optional local live-input Harbor port for OBS; not for public exposure

Icecast, the Liquidsoap control port, and the internal backend port stay on private Compose networks.

## Configuration

`node scripts/init.mjs` generates secrets and the Icecast configuration. It is safe to run again; it keeps strong existing values.

Common `.env` values:

| Variable | Default | Purpose |
| --- | --- | --- |
| `STATIONEER_PORT` | `3738` | Host port bound to the backend web/API |
| `PUBLIC_SITE_URL` | `http://localhost:3738` | Public station URL |
| `STATION_NAME` | `My Station` | Encoder/station label fallback |
| `STATION_DESCRIPTION` | `Independent internet radio` | Station description fallback |
| `STATION_GENRE` | `Various` | Station genre fallback |
| `TZ` | `UTC` | Rotation-block timezone |
| `STABLE_STREAM_DELAY_SECONDS` | `30` | Delay of the public stream and metadata alignment |
| `STABLE_METADATA_LAG_SECONDS` | `5` | Extra metadata headroom |
| `MAX_UPLOAD_MB` | `200` | Per-file upload limit |
| `COOKIE_SECURE` | `false` | Set `true` when served over HTTPS |
| `TRUST_PROXY` | `false` | Set `true` behind a trusted reverse proxy |
| `STATIONEER_UID` / `STATIONEER_GID` | Current host user | UID/GID used by backend and Liquidsoap so audio files are readable |

Generated secret variables (`INTERNAL_TOKEN`, `SETUP_TOKEN`, `SETTINGS_ENCRYPTION_KEY`, Icecast passwords, and `LIVE_PASSWORD`) should be left to the initializer. Rotating a secret requires recreating the affected services; read `docs/operations.md`. Changing `SETTINGS_ENCRYPTION_KEY` makes saved Lidarr, LLM, and TTS keys unreadable until they are entered again.

Settings changed in the admin **Settings** tab update the public station API and listener page. Encoder labels and Liquidsoap settings come from `.env` and require container recreation.

## Acquisition Inbox and Lidarr

Mount or copy audio into `data/import/`. Files under `data/import/lidarr/` are tagged with Lidarr provenance; other files are tagged as a generic watch folder. On each scan Stationeer:

- validates the audio and reads metadata
- computes a SHA-256 content hash
- checks the library and inbox for duplicates
- creates a pending Inbox row for review, or approves it automatically if enabled
- copies approved files into Stationeer's own library and rebuilds the queue
- leaves the source file untouched

The **Inbox** tab (under **Show advanced**) also stores a Lidarr URL and API key for a live connection test (`GET /api/v1/system/status`). The API key is encrypted at rest and never returned by the API. Stationeer never handles indexers, download clients, or deletion of Lidarr media.

## AI DJ / Station Voice

The **AI DJ** tab (under **Show advanced**) configures one station voice:

- **Script mode:** safe templates (no LLM required) or an OpenAI-compatible chat endpoint with automatic fallback to templates.
- **TTS provider:** OpenAI-compatible `/v1/audio/speech` or Stationeer self-hosted `/synthesize`.
- **API keys:** encrypted at rest with `SETTINGS_ENCRYPTION_KEY` and never returned by the API.
- **Inventory:** optionally auto-render ready breaks. Rendered voice files are normalized into Stationeer's private upload storage and hidden from the music library.

Add a **Voice** slot to a clock (Station ID, time check, or generic break). If a matching ready voice segment exists, the scheduler places it in the queue. If none is available, it falls back to music and marks the queue row instead of leaving dead air.

The repository does not bundle a GPU TTS model. Point the TTS URL at a local service such as an OpenAI-compatible Kokoro server, or at a Stationeer-compatible `/synthesize` service. Template mode works with any such local endpoint and no cloud LLM.

See `docs/operations.md` for provider examples and safety details.

## Verification

Run the backend gate from `engine/`:

```bash
cd engine
npm ci
npm run ci
```

With the stack running, the end-to-end smoke check needs an administrator account:

```bash
cd ..
STATIONEER_ADMIN_USERNAME=admin \
STATIONEER_ADMIN_PASSWORD='your-password' \
node scripts/smoke.mjs
```

It uploads a generated 30-second test tone, waits for delayed now-playing metadata, reads bytes from `/stream-stable`, and verifies play history. By default the test tone stays in the library. Set `STATIONEER_SMOKE_CLEANUP=1` to deactivate and attempt to remove it afterward.

## Backup

With the stack running:

```bash
docker compose exec stationeer node scripts/backup.mjs
```

Backups are written to `data/backups/` and pruned to the configured retention count. To restore, stop the stack, replace `data/stationeer.sqlite` with a backup, remove the old `-wal` and `-shm` files, and start the stack again.

## Deployment

The default Compose file binds only to localhost. Put a TLS reverse proxy such as Caddy or nginx in front of `127.0.0.1:3738` and set `PUBLIC_SITE_URL`, `COOKIE_SECURE=true`, and `TRUST_PROXY=true` in `.env`. See [docs/install.md](docs/install.md) for a Caddy example, reverse-proxy checklist, and upgrade steps.

For remote OBS or another Harbor source, tunnel port 8005 over SSH/VPN or expose it through a TLS TCP proxy. Never publish the Liquidsoap control port (1234).

## Project layout

```text
engine/       Fastify application, SQLite migrations, scheduler, stream relay, tests
web/          Dependency-free public player and admin console
liquidsoap/   Station airchain configuration
icecast/      Icecast configuration template
scripts/      Initializer, smoke check, backup, and repository checks
docs/         Installation and operations guides
data/         Generated runtime state (ignored by git)
```

## License and content

Stationeer is released under the [MIT License](LICENSE). The license covers the software only. Station operators are responsible for the rights to audio they upload and broadcast and for the security and operation of their own deployments.
