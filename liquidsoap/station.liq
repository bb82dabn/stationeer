#!/usr/bin/liquidsoap

# Stationeer airchain
# Liquidsoap pulls scheduled items from the Stationeer backend, accepts an
# optional live Harbor source, reports track/live changes, and publishes one
# MP3 stream to the private Icecast service.

settings.log.level.set(3)
settings.log.stdout.set(true)
settings.frame.audio.samplerate.set(44100)

# The control port is for the backend's live.drop command. It is unauthenticated
# in Liquidsoap 2.2.x, so it must remain on a private network and unpublished.
settings.server.telnet.set(true)
settings.server.telnet.bind_addr.set("0.0.0.0")
settings.server.telnet.port.set(1234)

icecast_password = environment.get(default="", "ICECAST_SOURCE_PASSWORD")
live_password = environment.get(default="", "LIVE_PASSWORD")
internal_token = environment.get(default="", "INTERNAL_TOKEN")
backend_url = environment.get(default="http://stationeer:3000", "BACKEND_URL")
icecast_host = environment.get(default="icecast", "ICECAST_HOST")
icecast_port = int_of_string(environment.get(default="8000", "ICECAST_PORT"))
icecast_mount = environment.get(default="/stream", "ICECAST_MOUNT")
station_name = environment.get(default="Stationeer", "STATION_NAME")
station_description = environment.get(default="Independent internet radio", "STATION_DESCRIPTION")
station_genre = environment.get(default="Various", "STATION_GENRE")
public_site_url = environment.get(default="http://localhost:3738", "PUBLIC_SITE_URL")
harbor_port = int_of_string(environment.get(default="8005", "LIQUIDSOAP_HARBOR_PORT"))

# ---- Source: backend-materialized programming schedule ----------------------
# The backend computes a rolling horizon and returns one annotated source at a
# time. On an empty queue or 404, remain silent rather than falling back to an
# unscheduled library item.
def next_track_uri() =
  try
    response = http.get(
      timeout=3.0,
      headers=[("X-Internal-Token", internal_token)],
      "#{backend_url}/api/internal/next-track"
    )
    body = (response : string)
    code = response.status_code
    if code == 200 and string.length(body) > 0 then
      [request.create(body)]
    else
      []
    end
  catch _ do
    log("next-track fetch failed")
    []
  end
end

scheduled = request.dynamic.list(id="scheduled", retry_delay=2.0, next_track_uri)

music = fallback(
  track_sensitive=true,
  [scheduled, blank(duration=2.0)]
)

automated = music

# ---- Callbacks to the backend ----------------------------------------------
def notify_live_status(status) =
  body = json.stringify({live = status, source = "obs"})
  try
    response = http.post(
      headers=[
        ("Content-Type", "application/json"),
        ("X-Internal-Token", internal_token)
      ],
      data=body,
      timeout=2.0,
      "#{backend_url}/api/internal/live-status"
    )
    ignore(response)
  catch _ do
    log("live-status notify failed")
  end
end

# ---- Source: live DJ via OBS/Harbor ----------------------------------------
live = input.harbor(
  id="live",
  port=harbor_port,
  password=live_password,
  buffer=4.0,
  max=10.0,
  on_connect=fun (_) -> begin
    log("OBS live source connected")
    notify_live_status(true)
  end,
  on_disconnect=fun () -> begin
    log("OBS live source disconnected")
    notify_live_status(false)
  end,
  "live"
)

# Live takes over when present, otherwise automation plays.
radio = fallback(
  track_sensitive=false,
  replay_metadata=true,
  [live, automated]
)

# Normalize and add a small amount of headroom.
radio = normalize(radio, target=-14.0)

# ---- Notify backend on each scheduled track start --------------------------
def notify_track(m) =
  title = m["title"]
  artist = m["artist"]
  source = m["source"]
  filename = m["filename"]
  uri = m["initial_uri"]
  schedule_run_id = m["schedule_run_id"]
  ai_segment_id = m["ai_segment_id"]
  kind = m["kind"]
  body = json.stringify(
    {
      title = title,
      artist = artist,
      source = source,
      filename = filename,
      initial_uri = uri,
      schedule_run_id = schedule_run_id,
      ai_segment_id = ai_segment_id,
      kind = kind
    }
  )
  try
    response = http.post(
      headers=[
        ("Content-Type", "application/json"),
        ("X-Internal-Token", internal_token)
      ],
      data=body,
      timeout=2.0,
      "#{backend_url}/api/internal/track-change"
    )
    ignore(response)
  catch _ do
    log("track-change notify failed")
  end
end

radio = source.on_track(radio, notify_track)

# ---- Output: Icecast --------------------------------------------------------
output.icecast(
  %mp3(bitrate=128, samplerate=44100, stereo=true),
  host=icecast_host,
  port=icecast_port,
  password=icecast_password,
  mount=icecast_mount,
  name=station_name,
  description=station_description,
  genre=station_genre,
  url=public_site_url,
  encoding="UTF-8",
  fallible=true,
  radio
)
