# Installing Stationeer

## Prerequisites

- A Linux host with Docker Engine and Docker Compose v2
- Node.js 20+ to run the initializer and helper scripts
- A domain name and TLS reverse proxy for a public deployment
- Enough disk space for your audio library, SQLite database, and backups

Stationeer runs one station per Compose project. You can host multiple stations on one server by using separate directories, ports, and Compose project names.

## First installation

Place the repository in a durable location such as `/opt/stationeer`:

```bash
sudo mkdir -p /opt/stationeer
sudo chown "$USER":"$USER" /opt/stationeer
# clone or copy the release into /opt/stationeer
cd /opt/stationeer

node scripts/init.mjs
docker compose up -d --build
```

`init.mjs` creates:

- `.env` with random internal, setup, Icecast, and live-input secrets
- `data/uploads/` for uploaded audio
- `data/backups/` for database backups
- `data/private/icecast.xml` generated from the Icecast template
- restrictive permissions on `.env` and the generated Icecast file

It never prints secret values. To obtain the one-time setup token:

```bash
grep '^SETUP_TOKEN=' .env
```

Open the admin URL printed by the initializer, normally <http://localhost:3738/admin>. Enter the setup token, choose the administrator username and a password of at least 12 characters, and save the station identity.

Then upload at least one audio file. The default **Always On** rotation block becomes active once tracks exist. The queue is rebuilt automatically after uploads and programming changes.

### First audio checklist

1. Open **Library** and upload an audio file (MP3, FLAC, M4A/AAC, OGG/Opus, or WAV).
2. Wait for the upload response and confirm the track appears in the library.
3. Open **Queue & history** and confirm upcoming scheduled items exist.
4. Wait for Liquidsoap and the stable relay to warm up.
5. Check readiness:

   ```bash
   curl -fsS http://127.0.0.1:3738/readyz
   ```

6. Open <http://localhost:3738>, press **Listen**, and confirm audio and delayed now-playing metadata.

The stable stream intentionally reports `503` with a short retry hint until the configured delay window has filled. This usually takes 30–40 seconds after the stack starts.

## Reverse proxy and HTTPS

Compose binds the backend and live-input port to loopback only. For a public station, put a TLS reverse proxy in front of `127.0.0.1:3738`.

Example Caddyfile:

```caddyfile
radio.example.com {
    reverse_proxy 127.0.0.1:3738
}
```

Set these values in `.env`:

```dotenv
PUBLIC_SITE_URL=https://radio.example.com
COOKIE_SECURE=true
TRUST_PROXY=true
STATION_NAME=Your Station Name
STATION_DESCRIPTION=Your station description
STATION_GENRE=Your genre
```

Recreate the services so the new environment is loaded:

```bash
docker compose up -d --force-recreate stationeer liquidsoap
```

`COOKIE_SECURE=true` enables secure cookies and HSTS. Only enable `TRUST_PROXY=true` when a trusted proxy overwrites forwarding headers. Do not expose port `3000`, `8000`, or `1234` directly.

For a local or LAN-only installation, keep `COOKIE_SECURE=false`; browsers will still work over HTTP on `localhost`.

## Live input with OBS/Harbor

Liquidsoap exposes a Harbor input on container port `8005`, configured with `LIVE_PASSWORD` from `.env`. Compose publishes it only on `127.0.0.1:8005`.

For OBS on the same machine, use a Harbor-compatible Icecast source connection to `http://127.0.0.1:8005`, mount `/live`, with the `LIVE_PASSWORD` value as the source password.

For OBS on another machine, use one of:

- An SSH tunnel:

  ```bash
  ssh -L 8005:127.0.0.1:8005 user@radio.example.com
  ```

  Then point OBS at `http://127.0.0.1:8005` on the operator machine.

- A VPN that reaches the server loopback or private network.

- A dedicated TLS TCP proxy that forwards only to `127.0.0.1:8005`.

Never publish Liquidsoap's telnet control port (`1234`). It is intentionally left on the private Compose `control` network and has no authentication in Liquidsoap 2.2.x.

Live input takes priority over automation and returns to automation when the Harbor source disconnects. The admin **On Air** tab shows live state and provides a guarded **Drop live source** control that asks Liquidsoap to disconnect the active Harbor client and return to automation. If Liquidsoap's private control socket is unavailable, the drop fails closed and live state is left unchanged. The public now-playing state uses the same delayed timing as the public stream.

## Upgrades

Back up the database before upgrading:

```bash
docker compose exec stationeer node scripts/backup.mjs
```

Then update the source and restart:

```bash
# update repository files or pull a newer release
node scripts/init.mjs
docker compose build --pull
docker compose up -d
```

`init.mjs` keeps existing strong secrets and refreshes generated runtime files. Database migrations run when the backend starts. If a migration fails, stop the stack, restore the pre-upgrade backup, and investigate before retrying.

Before the first public release, verify custom image tags or digests for Icecast and Liquidsoap if your deployment policy requires immutable infrastructure.

## Local development

Run the Fastify application directly for backend work:

```bash
cd engine
npm install
npm run dev
```

Local development expects `INTERNAL_TOKEN`, `SETUP_TOKEN`, data paths, and other settings in the environment or `.env` loaded by your process manager. Tests create isolated temporary databases and do not require Docker:

```bash
cd engine
npm test
npm run check:syntax
npm run check:runtime-artifacts
```

To validate the complete stack, use Compose and the smoke check from the repository root:

```bash
STATIONEER_ADMIN_USERNAME=admin \
STATIONEER_ADMIN_PASSWORD='your-password' \
node scripts/smoke.mjs
```

## Firewall and exposed ports

A typical production host exposes only:

- `80/tcp` and `443/tcp` to your reverse proxy
- SSH on your chosen administrative port

The Compose stack publishes `127.0.0.1:3738` and `127.0.0.1:8005` only for the host proxy and local live-input tooling. The following must stay private:

- Icecast `8000/tcp`
- Liquidsoap Harbor except through a deliberate TLS/VPN tunnel
- Liquidsoap control/telnet `1234/tcp`
- Backend container port `3000/tcp`

## Data directory

All runtime state lives under `data/`:

```text
data/
  stationeer.sqlite       SQLite database (WAL and SHM files may appear)
  uploads/                Uploaded audio files
  backups/                SQLite backups
  private/icecast.xml     Generated Icecast credentials/config
```

The directory is ignored by git and Docker build context. Never commit it, and never use `git clean -x` on a running station.
