(() => {
  'use strict';

  const audio = document.getElementById('radio-audio');
  const playButton = document.getElementById('play-button');
  const playLabel = document.getElementById('play-label');
  const playStatus = document.getElementById('play-status');
  const livePill = document.getElementById('live-pill');
  const nowTitle = document.getElementById('now-title');
  const nowArtist = document.getElementById('now-artist');
  const stationName = document.getElementById('station-name');
  const stationDescription = document.getElementById('station-description');
  const streamMode = document.getElementById('stream-mode');
  const footerStation = document.getElementById('footer-station');
  const brandLogo = document.getElementById('brand-logo');
  const brandMark = document.getElementById('brand-mark');
  const brandName = document.getElementById('brand-name');

  const state = {
    station: null,
    nowPlaying: null,
    wantsToPlay: false,
    playing: false,
    startedAt: 0,
    retryTimer: null,
    pollTimer: null,
    retries: 0
  };

  async function getJson(url) {
    const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(body.error || `Request failed (${response.status})`);
    }
    return response.json();
  }

  function setStreamStatus(message) {
    playStatus.textContent = message;
  }

  function setPlayingUi(playing) {
    state.playing = playing;
    playButton.classList.toggle('is-playing', playing);
    playButton.setAttribute('aria-pressed', playing ? 'true' : 'false');
    playLabel.textContent = playing ? 'Stop' : 'Listen';
  }

  function clearRetry() {
    if (state.retryTimer) clearTimeout(state.retryTimer);
    state.retryTimer = null;
  }

  function stopPlayback(message = 'Stopped.') {
    state.wantsToPlay = false;
    state.retries = 0;
    clearRetry();
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    setPlayingUi(false);
    setStreamStatus(message);
  }

  function scheduleRetry() {
    if (!state.wantsToPlay) return;
    clearRetry();
    state.retries += 1;
    const delay = Math.min(8000, 2000 + state.retries * 1000);
    setStreamStatus(`Stream unavailable. Retrying in ${Math.round(delay / 1000)} seconds…`);
    state.retryTimer = setTimeout(startStream, delay);
  }

  function startStream() {
    if (!state.station || state.station.setupRequired) return;
    if (!state.wantsToPlay) {
      state.wantsToPlay = true;
      state.retries = 0;
    }
    clearRetry();
    const cacheBust = `t=${Date.now()}`;
    audio.src = `/stream-stable?${cacheBust}`;
    setStreamStatus('Connecting to the delayed stream…');
    const playPromise = audio.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch((err) => {
        if (!state.wantsToPlay) return;
        if (err && err.name === 'NotAllowedError') {
          state.wantsToPlay = false;
          setStreamStatus('Your browser blocked playback. Press Listen again to allow audio.');
          return;
        }
        scheduleRetry();
      });
    }
  }

  audio.addEventListener('playing', () => {
    state.retries = 0;
    setPlayingUi(true);
    setStreamStatus('Listening to the delayed public stream.');
  });
  audio.addEventListener('waiting', () => {
    if (state.wantsToPlay) setStreamStatus('Buffering…');
  });
  audio.addEventListener('stalled', () => {
    if (state.wantsToPlay) setStreamStatus('Stream stalled. Waiting for audio…');
  });
  audio.addEventListener('error', () => {
    if (!state.wantsToPlay) return;
    setPlayingUi(false);
    scheduleRetry();
  });
  audio.addEventListener('ended', () => {
    if (!state.wantsToPlay) return;
    setPlayingUi(false);
    scheduleRetry();
  });

  playButton.addEventListener('click', () => {
    if (state.wantsToPlay || state.playing) {
      stopPlayback();
      return;
    }
    if (!state.station || state.station.setupRequired) {
      setStreamStatus('This station has not completed setup yet.');
      return;
    }
    startStream();
  });

  function applyStationTheme(theme) {
    const vars = theme?.vars || {};
    const root = document.documentElement;
    const mappings = {
      '--bg': vars.bg,
      '--panel': vars.panel,
      '--panel-2': vars.panel2,
      '--ink': vars.ink,
      '--muted': vars.muted,
      '--line': vars.line,
      '--accent': vars.accent,
      '--accent-ink': vars.accentInk,
      '--soft': vars.soft,
      '--input-bg': vars.inputBg,
      '--radius': vars.radius,
      '--font-public': vars.font
    };
    for (const [property, value] of Object.entries(mappings)) {
      if (value) root.style.setProperty(property, value);
    }
    if (theme?.scheme) root.style.colorScheme = theme.scheme;
  }

  function applyBranding() {
    const station = state.station;
    if (!station) return;
    const branding = station.branding || {};
    const name = station.name || 'Stationeer';
    brandName.textContent = name;
    if (branding.logoUrl) {
      brandLogo.src = branding.logoUrl;
      brandLogo.alt = `${name} logo`;
      brandLogo.hidden = false;
      brandMark.hidden = true;
    } else {
      brandLogo.hidden = true;
      brandLogo.removeAttribute('src');
      brandMark.hidden = false;
      brandMark.textContent = name.trim().charAt(0).toUpperCase() || 'S';
    }

    let photoUrl = null;
    if (branding.backgroundMode === 'photo') photoUrl = branding.backgroundUrl || null;
    if (branding.backgroundMode === 'album-art') photoUrl = state.nowPlaying?.coverUrl || null;
    if (photoUrl) {
      document.body.classList.add('has-photo-bg');
      document.body.style.setProperty('--page-photo', `url("${String(photoUrl).replace(/"/g, '%22')}")`);
    } else {
      document.body.classList.remove('has-photo-bg');
      document.body.style.removeProperty('--page-photo');
    }
  }

  function renderStation(station) {
    state.station = station;
    applyStationTheme(station.theme);
    applyBranding();
    stationName.textContent = station.name || 'Stationeer';
    stationDescription.textContent = station.description || 'Independent internet radio';
    footerStation.textContent = station.name ? `${station.name} · Self-hosted radio` : 'Self-hosted internet radio';
    document.title = `${station.name || 'Stationeer'} — Listen`;
    streamMode.textContent = `Delayed public stream · ${station.stableDelaySeconds || 30}s`;
    if (station.setupRequired) {
      playButton.disabled = true;
      setStreamStatus('Station setup is not complete. Open Station admin to finish setup.');
    } else {
      playButton.disabled = false;
      if (!state.wantsToPlay && !state.playing) setStreamStatus('Press Listen to start the stream.');
    }
  }

  function renderNowPlaying(now) {
    state.nowPlaying = now;
    applyBranding();
    if (now.live) {
      livePill.textContent = 'Live now';
      livePill.classList.add('is-live');
    } else {
      livePill.textContent = 'Automated';
      livePill.classList.remove('is-live');
    }
    if (now.title) {
      nowTitle.textContent = now.title;
      nowArtist.textContent = now.artist || '';
    } else {
      nowTitle.textContent = 'Waiting for scheduled audio';
      nowArtist.textContent = 'The station may be silent while its library is being prepared.';
    }
  }

  async function refresh() {
    try {
      const station = await getJson('/api/station');
      renderStation(station);
      const now = await getJson('/api/now-playing');
      renderNowPlaying(now);
    } catch {
      if (!state.station) {
        stationDescription.textContent = 'Unable to reach the station service. Retrying…';
      }
    }
  }

  refresh();
  state.pollTimer = setInterval(refresh, 10_000);
  window.addEventListener('pagehide', () => {
    clearInterval(state.pollTimer);
    clearRetry();
  });
})();
