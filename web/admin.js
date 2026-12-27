(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const state = {
    csrfToken: null,
    user: null,
    station: null,
    stationThemes: [],
    stationTheme: null,
    stationStyle: null,
    branding: null,
    tracks: [],
    blocks: [],
    clocks: [],
    imports: [],
    ai: null,
    statusTimer: null,
    activeTab: 'onair',
    showAdvanced: (() => {
      try { return localStorage.getItem('stationeer.admin.advanced') === '1'; } catch { return false; }
    })()
  };
  const ADVANCED_TABS = ['rotation', 'inbox', 'aidj', 'clocks', 'queue'];
  const ADMIN_THEMES = ['console', 'paper', 'ocean', 'sunset', 'contrast'];
  const STYLE_FONTS = {
    modern: "Inter, ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif",
    serif: "Georgia, Cambria, 'Times New Roman', serif",
    mono: "'Courier New', ui-monospace, SFMono-Regular, Menlo, monospace"
  };
  const STYLE_RADII = { round: '16px', soft: '11px', square: '4px' };

  function applyAdminTheme(name) {
    const theme = ADMIN_THEMES.includes(name) ? name : 'console';
    document.documentElement.dataset.uiTheme = theme;
    const select = $('ui-theme-select');
    if (select) select.value = theme;
    try { localStorage.setItem('stationeer.admin.uiTheme', theme); } catch {}
  }

  let toastTimer = null;

  function toast(message, kind = 'good') {
    const el = $('toast');
    el.textContent = message;
    el.className = `toast ${kind}`;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 4500);
  }

  function errorText(err) {
    return err?.message || 'Something went wrong';
  }

  async function api(url, { method = 'GET', body, formData } = {}) {
    const headers = {};
    if (state.csrfToken && !['GET', 'HEAD'].includes(method)) headers['x-csrf-token'] = state.csrfToken;
    let payload;
    if (formData) {
      payload = formData;
    } else if (body !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const response = await fetch(url, { method, headers, body: payload, credentials: 'same-origin', cache: 'no-store' });
    const data = await response.json().catch(() => ({}));
    if (response.status === 401 && state.user) {
      resetAuth();
      showView('login');
    }
    if (!response.ok) {
      const error = new Error(data.error || `Request failed (${response.status})`);
      error.status = response.status;
      throw error;
    }
    return data;
  }

  function showView(name) {
    $('setup-view').classList.toggle('hidden', name !== 'setup');
    $('login-view').classList.toggle('hidden', name !== 'login');
    $('app-view').classList.toggle('hidden', name !== 'app');
    if (name === 'login') {
      let remembered = '';
      try { remembered = localStorage.getItem('stationeer.admin.username') || ''; } catch {}
      if (remembered && !$('login-username').value) {
        $('login-username').value = remembered;
        setTimeout(() => $('login-password').focus(), 30);
      }
    }
  }

  function resetAuth() {
    state.user = null;
    state.csrfToken = null;
    if (state.statusTimer) clearInterval(state.statusTimer);
    state.statusTimer = null;
  }

  function formatDuration(seconds) {
    const value = Math.max(0, Math.round(Number(seconds) || 0));
    const mins = Math.floor(value / 60);
    const secs = String(value % 60).padStart(2, '0');
    return `${mins}:${secs}`;
  }

  function formatDate(ms) {
    if (!ms) return '—';
    const date = new Date(Number(ms));
    return date.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  function formatMinutes(minute) {
    const m = Number(minute);
    return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  }

  function cell(text, className) {
    const td = document.createElement('td');
    if (className) td.className = className;
    td.textContent = text ?? '';
    return td;
  }

  function badge(text, kind = '') {
    const span = document.createElement('span');
    span.className = `badge ${kind}`.trim();
    span.textContent = text;
    return span;
  }

  function button(label, className, onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = className;
    btn.textContent = label;
    btn.addEventListener('click', onClick);
    return btn;
  }

  function emptyRow(colspan, message) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = colspan;
    td.className = 'empty';
    td.textContent = message;
    tr.appendChild(td);
    return tr;
  }

  function renderTracks() {
    const body = $('tracks-body');
    body.replaceChildren();
    if (!state.tracks.length) {
      body.appendChild(emptyRow(5, 'No songs yet. Drop songs above to get started.'));
      return;
    }
    for (const track of state.tracks) {
      const tr = document.createElement('tr');
      tr.appendChild(cell(track.title));
      tr.appendChild(cell(track.artist));
      tr.appendChild(cell(formatDuration(track.durationSeconds)));
      const statusCell = document.createElement('td');
      statusCell.appendChild(badge(track.active ? 'On' : 'Off', track.active ? 'good' : ''));
      tr.appendChild(statusCell);
      const actions = document.createElement('td');
      const row = document.createElement('div');
      row.className = 'row';
      row.appendChild(button('Edit', 'btn-small btn-quiet', () => openTrackDialog(track)));
      row.appendChild(button(track.active ? 'Turn off' : 'Turn on', 'btn-small btn-quiet', () => toggleTrack(track)));
      row.appendChild(button('Remove', 'btn-small btn-danger', () => deleteTrack(track)));
      actions.appendChild(row);
      tr.appendChild(actions);
      body.appendChild(tr);
    }
  }

  async function loadTracks() {
    const data = await api('/api/admin/tracks');
    state.tracks = data.tracks || [];
    renderTracks();
  }

  function openTrackDialog(track) {
    $('edit-track-id').value = track.id;
    $('edit-title').value = track.title || '';
    $('edit-artist').value = track.artist || '';
    $('edit-album').value = track.album || '';
    $('edit-genre').value = track.genre || '';
    $('edit-energy').value = track.energy ?? '';
    $('edit-weight').value = track.rotationWeight;
    $('edit-tier').value = track.tier || 'Medium';
    $('edit-active').checked = Boolean(track.active);
    $('track-dialog').showModal();
  }

  async function saveTrackEdit(event) {
    event.preventDefault();
    const id = Number($('edit-track-id').value);
    const energyRaw = $('edit-energy').value;
    try {
      await api(`/api/admin/tracks/${id}`, {
        method: 'PATCH',
        body: {
          title: $('edit-title').value,
          artist: $('edit-artist').value,
          album: $('edit-album').value,
          genre: $('edit-genre').value,
          energy: energyRaw === '' ? null : Number(energyRaw),
          rotation_weight: Number($('edit-weight').value),
          tier: $('edit-tier').value,
          active: $('edit-active').checked
        }
      });
      $('track-dialog').close();
      toast('Song saved.');
      await Promise.all([loadTracks(), loadQueue(), refreshStatus()]);
    } catch (err) {
      toast(errorText(err), 'error');
    }
  }

  async function toggleTrack(track) {
    try {
      await api(`/api/admin/tracks/${track.id}`, { method: 'PATCH', body: { active: !track.active } });
      toast(track.active ? 'Song turned off. It will not play until you turn it back on.' : 'Song is back on.');
      await Promise.all([loadTracks(), loadQueue(), refreshStatus()]);
    } catch (err) {
      toast(errorText(err), 'error');
    }
  }

  async function deleteTrack(track) {
    if (!window.confirm(`Remove "${track.title}" from your library? This cannot be undone.`)) return;
    try {
      await api(`/api/admin/tracks/${track.id}`, { method: 'DELETE' });
      toast('Song removed.');
      await Promise.all([loadTracks(), loadQueue(), refreshStatus()]);
    } catch (err) {
      toast(errorText(err), 'error');
    }
  }

  async function uploadFiles(fileList) {
    const files = [...fileList];
    if (!files.length) return;
    const choose = $('choose-songs-button');
    const progress = $('upload-progress');
    choose.disabled = true;
    progress.className = 'drop-progress';
    let added = 0;
    const errors = [];
    for (let index = 0; index < files.length; index++) {
      const file = files[index];
      progress.textContent = `Adding ${index + 1} of ${files.length}: ${file.name}`;
      const formData = new FormData();
      formData.append('file', file, file.name);
      try {
        await api('/api/admin/tracks', { method: 'POST', formData });
        added += 1;
      } catch (err) {
        errors.push(`${file.name}: ${errorText(err)}`);
      }
    }
    choose.disabled = false;
    $('upload-files').value = '';
    if (errors.length) {
      progress.className = 'drop-progress error';
      progress.textContent = `${added ? `Added ${added} song${added === 1 ? '' : 's'}. ` : ''}${errors.length} file${errors.length === 1 ? '' : 's'} skipped. ${errors[0]}`;
      toast(added ? `Added ${added}, skipped ${errors.length}.` : 'Those songs could not be added.', 'error');
    } else {
      progress.className = 'drop-progress good';
      progress.textContent = `Added ${added} song${added === 1 ? '' : 's'}. Your station will play ${added === 1 ? 'it' : 'them'} soon.`;
      toast(`Added ${added} song${added === 1 ? '' : 's'}.`);
    }
    await Promise.all([loadTracks(), loadQueue(), refreshStatus()]);
  }

  function bindDropZone() {
    const zone = $('drop-zone');
    const input = $('upload-files');
    const choose = $('choose-songs-button');
    choose.addEventListener('click', (event) => {
      event.stopPropagation();
      input.click();
    });
    zone.addEventListener('click', (event) => {
      if (event.target.closest('button')) return;
      input.click();
    });
    zone.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        input.click();
      }
    });
    input.addEventListener('change', () => uploadFiles(input.files));
    for (const name of ['dragenter', 'dragover']) {
      zone.addEventListener(name, (event) => {
        event.preventDefault();
        zone.classList.add('dragging');
      });
    }
    for (const name of ['dragleave', 'drop']) {
      zone.addEventListener(name, (event) => {
        event.preventDefault();
        zone.classList.remove('dragging');
      });
    }
    zone.addEventListener('drop', (event) => {
      if (event.dataTransfer?.files?.length) uploadFiles(event.dataTransfer.files);
    });
  }

  function populateTimeSelects() {
    const start = $('rotation-start');
    const end = $('rotation-end');
    for (let minute = 0; minute <= 1410; minute += 30) {
      const option = document.createElement('option');
      option.value = String(minute);
      option.textContent = formatMinutes(minute);
      start.appendChild(option);
    }
    for (let minute = 0; minute <= 1440; minute += 30) {
      const option = document.createElement('option');
      option.value = String(minute);
      option.textContent = minute === 1440 ? '24:00' : formatMinutes(minute);
      end.appendChild(option);
    }
    end.value = '1440';
  }

  function setRotationDays(days) {
    const set = new Set((days || []).map(Number));
    for (const checkbox of $('rotation-days').querySelectorAll('input[type="checkbox"]')) {
      checkbox.checked = set.has(Number(checkbox.value));
    }
  }

  function selectedRotationDays() {
    return [...$('rotation-days').querySelectorAll('input[type="checkbox"]:checked')].map((input) => Number(input.value));
  }

  const VOICE_KIND_LABELS = { station_id: 'station ID', time_check: 'time check', generic: 'generic break' };

  function clockSlotSummary(slot) {
    if (slot.type === 'voice') {
      return `${slot.label}: AI DJ voice (${VOICE_KIND_LABELS[slot.voiceKind] || 'generic break'})`;
    }
    const genres = slot.genres?.length ? slot.genres.join(', ') : 'all genres';
    const tiers = slot.tiers?.length ? slot.tiers.join('/') : 'all tiers';
    const energy = slot.minEnergy !== null || slot.maxEnergy !== null
      ? `, energy ${slot.minEnergy ?? 'any'}–${slot.maxEnergy ?? 'any'}`
      : '';
    return `${slot.label}: ${genres}, ${tiers}${energy}`;
  }

  function renderClocks() {
    const body = $('clocks-body');
    body.replaceChildren();
    if (!state.clocks.length) {
      body.appendChild(emptyRow(5, 'No clocks yet. Add a clock to build a multi-slot format, or use free rotation on a block.'));
      return;
    }
    for (const clock of state.clocks) {
      const tr = document.createElement('tr');
      tr.appendChild(cell(clock.name));
      tr.appendChild(cell(clock.description || '—'));
      const slotsCell = document.createElement('td');
      const summary = document.createElement('div');
      summary.className = 'slot-summary';
      for (const slot of clock.slots) {
        const line = document.createElement('div');
        line.textContent = clockSlotSummary(slot);
        summary.appendChild(line);
      }
      slotsCell.appendChild(summary);
      tr.appendChild(slotsCell);
      tr.appendChild(cell(formatDate(clock.updatedAt)));
      const actions = document.createElement('td');
      const row = document.createElement('div');
      row.className = 'row';
      row.appendChild(button('Edit', 'btn-small btn-quiet', () => editClock(clock)));
      row.appendChild(button('Duplicate', 'btn-small btn-quiet', () => duplicateClock(clock)));
      row.appendChild(button('Delete', 'btn-small btn-danger', () => deleteClock(clock)));
      actions.appendChild(row);
      tr.appendChild(actions);
      body.appendChild(tr);
    }
  }

  async function loadClocks() {
    const data = await api('/api/admin/clocks');
    state.clocks = data.clocks || [];
    renderClocks();
    populateRotationClockOptions();
  }

  function updateClockSlotNumbers() {
    [...$('clock-slots').querySelectorAll('.clock-slot')].forEach((element, index) => {
      const number = element.querySelector('.slot-number');
      if (number) number.textContent = `Slot ${index + 1}`;
    });
  }

  function moveClockSlot(root, direction) {
    const container = $('clock-slots');
    const children = [...container.children];
    const index = children.indexOf(root);
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= children.length) return;
    if (direction < 0) container.insertBefore(root, children[targetIndex]);
    else container.insertBefore(root, children[targetIndex].nextSibling);
    updateClockSlotNumbers();
  }

  function removeClockSlot(root) {
    const container = $('clock-slots');
    if (container.children.length <= 1) {
      toast('A clock needs at least one slot.', 'error');
      return;
    }
    root.remove();
    updateClockSlotNumbers();
  }

  function syncClockSlotType(root) {
    const isVoice = root.querySelector('.slot-type').value === 'voice';
    root.classList.toggle('voice', isVoice);
    for (const element of root.querySelectorAll('.music-only')) element.classList.toggle('hidden', isVoice);
    for (const element of root.querySelectorAll('.voice-only')) element.classList.toggle('hidden', !isVoice);
  }

  function addClockSlot(slot = {}) {
    const fragment = $('clock-slot-template').content.cloneNode(true);
    const root = fragment.querySelector('.clock-slot');
    root.querySelector('.slot-label').value = slot.label || '';
    root.querySelector('.slot-type').value = slot.type === 'voice' ? 'voice' : 'music';
    root.querySelector('.slot-voice-kind').value = slot.voiceKind || 'generic';
    root.querySelector('.slot-genres').value = Array.isArray(slot.genres) ? slot.genres.join(', ') : '';
    root.querySelector('.slot-tiers').value = Array.isArray(slot.tiers) ? slot.tiers.join(', ') : '';
    root.querySelector('.slot-min-energy').value = slot.minEnergy ?? '';
    root.querySelector('.slot-max-energy').value = slot.maxEnergy ?? '';
    root.querySelector('.slot-weight').value = slot.weight ?? 1;
    root.querySelector('.slot-type').addEventListener('change', () => syncClockSlotType(root));
    root.querySelector('.slot-up').addEventListener('click', () => moveClockSlot(root, -1));
    root.querySelector('.slot-down').addEventListener('click', () => moveClockSlot(root, 1));
    root.querySelector('.slot-remove').addEventListener('click', () => removeClockSlot(root));
    $('clock-slots').appendChild(fragment);
    syncClockSlotType(root);
    updateClockSlotNumbers();
  }

  function resetClockForm() {
    $('clock-id').value = '';
    $('clock-name').value = 'New clock';
    $('clock-description').value = '';
    $('clock-slots').replaceChildren();
    addClockSlot({ label: 'Any track', weight: 1 });
    $('clock-form-title').textContent = 'Add clock';
    $('clock-submit').textContent = 'Add clock';
    $('clock-cancel').classList.add('hidden');
  }

  function editClock(clock) {
    $('clock-id').value = String(clock.id);
    $('clock-name').value = clock.name;
    $('clock-description').value = clock.description || '';
    $('clock-slots').replaceChildren();
    for (const slot of clock.slots.length ? clock.slots : [{ label: 'Any track' }]) addClockSlot(slot);
    $('clock-form-title').textContent = 'Edit clock';
    $('clock-submit').textContent = 'Save clock';
    $('clock-cancel').classList.remove('hidden');
    $('clock-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function collectClockSlots() {
    return [...$('clock-slots').querySelectorAll('.clock-slot')].map((root) => {
      const type = root.querySelector('.slot-type').value;
      if (type === 'voice') {
        return {
          label: root.querySelector('.slot-label').value.trim(),
          type: 'voice',
          voiceKind: root.querySelector('.slot-voice-kind').value
        };
      }
      return {
        label: root.querySelector('.slot-label').value.trim(),
        type: 'music',
        genres: root.querySelector('.slot-genres').value.split(',').map((value) => value.trim()).filter(Boolean),
        tiers: root.querySelector('.slot-tiers').value.split(',').map((value) => value.trim()).filter(Boolean),
        minEnergy: optionalNumber(root.querySelector('.slot-min-energy').value),
        maxEnergy: optionalNumber(root.querySelector('.slot-max-energy').value),
        weight: Number(root.querySelector('.slot-weight').value)
      };
    });
  }

  async function saveClock(event) {
    event.preventDefault();
    const id = $('clock-id').value;
    const payload = {
      name: $('clock-name').value,
      description: $('clock-description').value,
      slots: collectClockSlots()
    };
    try {
      if (id) await api(`/api/admin/clocks/${Number(id)}`, { method: 'PATCH', body: payload });
      else await api('/api/admin/clocks', { method: 'POST', body: payload });
      toast(id ? 'Clock saved and affected queue rows regenerated.' : 'Clock added.');
      resetClockForm();
      await loadClocks();
      await Promise.all([loadRotation(), loadQueue(), refreshStatus()]);
    } catch (err) {
      toast(errorText(err), 'error');
    }
  }

  async function duplicateClock(clock) {
    try {
      await api(`/api/admin/clocks/${clock.id}/duplicate`, { method: 'POST' });
      toast(`Created a copy of "${clock.name}".`);
      await loadClocks();
    } catch (err) {
      toast(errorText(err), 'error');
    }
  }

  async function deleteClock(clock) {
    if (!window.confirm(`Delete clock "${clock.name}"? Blocks using it will fall back to free rotation.`)) return;
    try {
      await api(`/api/admin/clocks/${clock.id}`, { method: 'DELETE' });
      toast('Clock deleted.');
      await loadClocks();
      await Promise.all([loadRotation(), loadQueue(), refreshStatus()]);
    } catch (err) {
      toast(errorText(err), 'error');
    }
  }

  function populateRotationClockOptions(preferred) {
    const select = $('rotation-clock');
    const current = preferred !== undefined ? String(preferred ?? '') : select.value;
    select.replaceChildren();
    const none = document.createElement('option');
    none.value = '';
    none.textContent = 'No clock (free rotation)';
    select.appendChild(none);
    for (const clock of state.clocks) {
      const option = document.createElement('option');
      option.value = String(clock.id);
      option.textContent = clock.name;
      select.appendChild(option);
    }
    select.value = [...select.options].some((option) => option.value === current) ? current : '';
  }

  function resetRotationForm() {
    $('rotation-id').value = '';
    $('rotation-name').value = 'New block';
    populateRotationClockOptions('');
    $('rotation-start').value = '0';
    $('rotation-end').value = '1440';
    $('rotation-genres').value = '';
    $('rotation-min-energy').value = '';
    $('rotation-max-energy').value = '';
    $('rotation-priority').value = '0';
    $('rotation-weight').value = '1';
    $('rotation-artist-gap').value = '60';
    $('rotation-track-gap').value = '120';
    $('rotation-enabled').checked = true;
    setRotationDays([0, 1, 2, 3, 4, 5, 6]);
    $('rotation-form-title').textContent = 'Add rotation block';
    $('rotation-submit').textContent = 'Add block';
    $('rotation-cancel').classList.add('hidden');
  }

  function renderRotation() {
    const body = $('rotation-body');
    body.replaceChildren();
    if (!state.blocks.length) {
      body.appendChild(emptyRow(9, 'No rotation blocks. The station will remain silent until one is enabled.'));
      return;
    }
    for (const block of state.blocks) {
      const tr = document.createElement('tr');
      tr.appendChild(cell(block.name));
      tr.appendChild(cell(block.clockName || 'No clock'));
      tr.appendChild(cell(`${formatMinutes(block.startMinute)}–${block.endMinute === 1440 ? '24:00' : formatMinutes(block.endMinute)}`, 'mono'));
      tr.appendChild(cell(block.days.map((day) => DAY_NAMES[day]).join(', ')));
      tr.appendChild(cell(block.genres.length ? block.genres.join(', ') : 'All genres'));
      tr.appendChild(cell(String(block.priority)));
      tr.appendChild(cell(String(block.weight)));
      const stateCell = document.createElement('td');
      stateCell.appendChild(badge(block.enabled ? 'Enabled' : 'Disabled', block.enabled ? 'good' : ''));
      tr.appendChild(stateCell);
      const actions = document.createElement('td');
      const row = document.createElement('div');
      row.className = 'row';
      row.appendChild(button('Edit', 'btn-small btn-quiet', () => editRotation(block)));
      row.appendChild(button('Delete', 'btn-small btn-danger', () => deleteRotation(block)));
      actions.appendChild(row);
      tr.appendChild(actions);
      body.appendChild(tr);
    }
  }

  async function loadRotation() {
    const data = await api('/api/admin/rotation');
    state.blocks = data.blocks || [];
    $('rotation-timezone').textContent = data.timezone || 'UTC';
    renderRotation();
  }

  function editRotation(block) {
    $('rotation-id').value = String(block.id);
    $('rotation-name').value = block.name;
    populateRotationClockOptions(block.clockId || '');
    $('rotation-start').value = String(block.startMinute);
    $('rotation-end').value = String(block.endMinute);
    $('rotation-genres').value = block.genres.join(', ');
    $('rotation-min-energy').value = block.minEnergy ?? '';
    $('rotation-max-energy').value = block.maxEnergy ?? '';
    $('rotation-priority').value = String(block.priority);
    $('rotation-weight').value = String(block.weight);
    $('rotation-artist-gap').value = String(block.artistSeparationMinutes);
    $('rotation-track-gap').value = String(block.trackGapMinutes);
    $('rotation-enabled').checked = Boolean(block.enabled);
    setRotationDays(block.days);
    $('rotation-form-title').textContent = 'Edit rotation block';
    $('rotation-submit').textContent = 'Save block';
    $('rotation-cancel').classList.remove('hidden');
    $('rotation-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function optionalNumber(value) {
    if (value === '' || value === null || value === undefined) return null;
    return Number(value);
  }

  async function saveRotation(event) {
    event.preventDefault();
    const id = $('rotation-id').value;
    const payload = {
      name: $('rotation-name').value,
      start_minute: Number($('rotation-start').value),
      end_minute: Number($('rotation-end').value),
      genres: $('rotation-genres').value.split(',').map((value) => value.trim()).filter(Boolean),
      min_energy: optionalNumber($('rotation-min-energy').value),
      max_energy: optionalNumber($('rotation-max-energy').value),
      priority: Number($('rotation-priority').value),
      weight: Number($('rotation-weight').value),
      artist_separation_minutes: Number($('rotation-artist-gap').value),
      track_gap_minutes: Number($('rotation-track-gap').value),
      clock_id: $('rotation-clock').value ? Number($('rotation-clock').value) : null,
      days: selectedRotationDays(),
      enabled: $('rotation-enabled').checked
    };
    try {
      if (id) await api(`/api/admin/rotation/${Number(id)}`, { method: 'PATCH', body: payload });
      else await api('/api/admin/rotation', { method: 'POST', body: payload });
      toast(id ? 'Rotation block saved.' : 'Rotation block added.');
      resetRotationForm();
      await Promise.all([loadRotation(), loadQueue(), refreshStatus()]);
    } catch (err) {
      toast(errorText(err), 'error');
    }
  }

  async function deleteRotation(block) {
    if (!window.confirm(`Delete rotation block "${block.name}"?`)) return;
    try {
      await api(`/api/admin/rotation/${block.id}`, { method: 'DELETE' });
      toast('Rotation block deleted.');
      await Promise.all([loadRotation(), loadQueue(), refreshStatus()]);
    } catch (err) {
      toast(errorText(err), 'error');
    }
  }

  function miniItem(title, subtitle, meta) {
    const item = document.createElement('div');
    item.className = 'mini-item';
    const main = document.createElement('div');
    main.className = 'mini-main';
    const titleEl = document.createElement('span');
    titleEl.className = 'mini-title';
    titleEl.textContent = title;
    const subEl = document.createElement('span');
    subEl.className = 'mini-sub';
    subEl.textContent = subtitle;
    main.append(titleEl, subEl);
    const metaEl = document.createElement('span');
    metaEl.className = 'mini-meta';
    metaEl.textContent = meta;
    item.append(main, metaEl);
    return item;
  }

  function renderMiniQueue(rows) {
    const container = $('onair-queue');
    container.replaceChildren();
    if (!rows.length) {
      const empty = document.createElement('div');
      empty.className = 'mini-empty';
      empty.textContent = 'No upcoming tracks. Upload audio and rebuild the queue.';
      container.appendChild(empty);
      return;
    }
    for (const row of rows.slice(0, 6)) {
      const slot = row.slotLabel ? `${row.slotLabel}${row.slotFallback ? ' (fallback)' : ''}` : (row.clockName || 'Free rotation');
      container.appendChild(miniItem(row.title, `${row.artist} · ${slot}`, formatDate(row.scheduledStart)));
    }
  }

  function renderMiniPlays(rows) {
    const container = $('onair-plays');
    container.replaceChildren();
    if (!rows.length) {
      const empty = document.createElement('div');
      empty.className = 'mini-empty';
      empty.textContent = 'No playback reported yet.';
      container.appendChild(empty);
      return;
    }
    for (const play of rows.slice(0, 6)) {
      container.appendChild(miniItem(play.title, play.artist, formatDate(play.startedAt)));
    }
  }

  function renderQueue(rows) {
    renderMiniQueue(rows);
    const body = $('queue-body');
    body.replaceChildren();
    if (!rows.length) {
      body.appendChild(emptyRow(6, 'The queue is empty. Upload tracks, enable a rotation block, and rebuild the queue.'));
      return;
    }
    for (const row of rows) {
      const tr = document.createElement('tr');
      tr.appendChild(cell(formatDate(row.scheduledStart)));
      tr.appendChild(cell(`${row.title} — ${row.artist}`));
      tr.appendChild(cell(row.blockName || '—'));
      const slotText = row.slotLabel
        ? `${row.clockName ? `${row.clockName}: ` : ''}${row.slotLabel}${row.slotFallback ? ' (fallback)' : ''}`
        : '—';
      tr.appendChild(cell(slotText));
      tr.appendChild(cell(formatDuration(row.durationSeconds)));
      const statusCell = document.createElement('td');
      statusCell.appendChild(badge(row.servedAt ? 'Served to playout' : 'Scheduled', row.servedAt ? 'good' : ''));
      tr.appendChild(statusCell);
      body.appendChild(tr);
    }
  }

  async function loadQueue() {
    const data = await api('/api/admin/queue?limit=30');
    renderQueue(data.queue || []);
  }

  function renderPlays(rows) {
    renderMiniPlays(rows);
    const body = $('plays-body');
    body.replaceChildren();
    if (!rows.length) {
      body.appendChild(emptyRow(4, 'No playback has been reported yet.'));
      return;
    }
    for (const play of rows) {
      const tr = document.createElement('tr');
      tr.appendChild(cell(formatDate(play.startedAt)));
      tr.appendChild(cell(play.title));
      tr.appendChild(cell(play.artist));
      tr.appendChild(cell(play.source || '—'));
      body.appendChild(tr);
    }
  }

  async function loadPlays() {
    const data = await api('/api/admin/plays?limit=20');
    renderPlays(data.plays || []);
  }

  async function refreshStatus() {
    const data = await api('/api/admin/status');
    state.station = data.station;
    const relay = data.relay || {};
    const streamText = relay.running && relay.primedAt && relay.lastChunkAt ? 'Ready' : relay.connecting ? 'Connecting' : 'Unavailable';
    const listeners = Number(relay.clients) || 0;
    const isLive = Boolean(data.live?.live);
    const scheduler = data.scheduler || {};
    const schedulerText = scheduler.lastError ? 'Error' : scheduler.running ? 'Active' : scheduler.lastRun ? 'Run once' : 'Idle';

    $('stat-stream').textContent = streamText;
    $('stat-listeners').textContent = String(listeners);
    $('stat-live').textContent = isLive ? 'Live now' : 'Not live';
    $('stat-queue').textContent = String(data.counts?.queued ?? 0);
    $('stat-tracks').textContent = `${data.counts?.activeTracks ?? 0} songs`;
    $('stat-scheduler').textContent = schedulerText === 'Active' ? 'Running' : schedulerText === 'Run once' ? 'Ready' : schedulerText;
    $('stat-scheduler').title = scheduler.lastError || (scheduler.lastRun ? `Last run ${new Date(scheduler.lastRun).toLocaleString()}` : '');
    $('admin-station-name').textContent = data.station?.name || 'Stationeer';

    $('onair-stream').textContent = streamText;
    $('onair-listeners').textContent = String(listeners);
    $('onair-live').textContent = isLive ? 'Live source on air' : 'Automation';
    $('onair-scheduler').textContent = schedulerText;
    $('onair-delay').textContent = `${Math.round(Number(relay.delaySeconds) || 0)} seconds`;
    $('onair-live-badge').textContent = isLive ? 'Live now' : 'Automatic';
    $('onair-live-badge').classList.toggle('live-badge', isLive);
    $('live-drop-button').classList.toggle('hidden', !isLive);
    $('live-drop-button').disabled = !isLive;

    const now = data.nowPlaying;
    if (now?.title) {
      $('onair-now-title').textContent = now.title;
      $('onair-now-artist').textContent = now.artist || '';
    } else {
      $('onair-now-title').textContent = 'Waiting for scheduled audio';
      $('onair-now-artist').textContent = 'Scheduled audio has not reached the delayed public signal yet.';
    }
    updateHomeChecklist(data);
  }

  function updateHomeChecklist(data) {
    const counts = data.counts || {};
    const relay = data.relay || {};
    const streamReady = Boolean(relay.running && relay.primedAt && relay.lastChunkAt);
    const checks = {
      name: {
        done: Boolean(data.station?.name),
        detail: data.station?.name ? `You called your station “${data.station.name}”.` : 'Give your station a name and description.'
      },
      music: {
        done: Number(counts.activeTracks) > 0,
        detail: Number(counts.activeTracks) > 0 ? `${counts.activeTracks} song${counts.activeTracks === 1 ? '' : 's'} ready to play.` : 'Upload songs or drop them into the Inbox.'
      },
      queue: {
        done: Number(counts.queued) > 0,
        detail: Number(counts.queued) > 0 ? 'Your songs will play by themselves.' : 'Press Fix it and we will set everything up.'
      },
      stream: {
        done: streamReady,
        detail: streamReady ? 'Your public stream is ready.' : relay.connecting ? 'Stream is warming up — this takes about 30 seconds.' : 'The stream is not ready yet.'
      }
    };
    const entries = Object.entries(checks);
    const doneCount = entries.filter(([, check]) => check.done).length;
    const nextKey = entries.find(([, check]) => !check.done)?.[0] || null;
    for (const [key, check] of entries) {
      const el = document.querySelector(`[data-check="${key}"]`);
      if (!el) continue;
      el.classList.toggle('done', check.done);
      el.classList.toggle('next', key === nextKey);
      const detail = el.querySelector('.check-detail');
      if (detail) detail.textContent = check.detail;
    }
    const progress = document.getElementById('checklist-progress');
    if (progress) {
      progress.textContent = `${doneCount} of 4 done`;
      progress.className = `badge ${doneCount === 4 ? 'good' : 'warn'}`;
    }
    const complete = doneCount === 4;
    $('setup-complete')?.classList.toggle('hidden', !complete);
    $('home-live-area')?.classList.toggle('hidden', !complete);
    document.querySelector('.start-here')?.classList.toggle('hidden', complete);
  }

  function hexToRgb(hex) {
    const value = String(hex || '#000000').replace('#', '');
    return { r: parseInt(value.slice(0, 2), 16), g: parseInt(value.slice(2, 4), 16), b: parseInt(value.slice(4, 6), 16) };
  }

  function rgbToHex({ r, g, b }) {
    return `#${[r, g, b].map((value) => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0')).join('')}`;
  }

  function mixHex(a, b, weight) {
    const left = hexToRgb(a);
    const right = hexToRgb(b);
    return rgbToHex({
      r: left.r + (right.r - left.r) * weight,
      g: left.g + (right.g - left.g) * weight,
      b: left.b + (right.b - left.b) * weight
    });
  }

  function luminance(hex) {
    const { r, g, b } = hexToRgb(hex);
    const channels = [r, g, b].map((value) => {
      const c = value / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
  }

  function customVarsFor(style) {
    const bg = style.background || '#0a0d10';
    const ink = style.text || '#edf2f5';
    const accent = style.accent || '#f2b84b';
    return {
      bg,
      panel: mixHex(bg, ink, 0.06),
      panel2: mixHex(bg, ink, 0.11),
      soft: mixHex(bg, ink, 0.035),
      inputBg: mixHex(bg, ink, 0.02),
      ink,
      muted: mixHex(bg, ink, 0.62),
      line: mixHex(bg, ink, 0.22),
      accent,
      accentInk: luminance(accent) > 0.55 ? '#15110a' : '#ffffff',
      radius: STYLE_RADII[style.corners || 'round'],
      font: STYLE_FONTS[style.font || 'modern'],
      scheme: luminance(bg) > 0.5 ? 'light' : 'dark'
    };
  }

  function stationThemeVars() {
    if (state.stationStyle?.themeId === 'custom') return customVarsFor(state.stationStyle);
    const preset = state.stationThemes.find((theme) => theme.id === state.stationStyle?.themeId) || state.stationTheme;
    return preset?.vars || customVarsFor({});
  }

  function currentThemeMeta() {
    return state.stationThemes.find((theme) => theme.id === state.stationStyle?.themeId) || state.stationTheme;
  }

  function syncStyleInputs() {
    const style = state.stationStyle || { themeId: 'midnight-amber' };
    const vars = stationThemeVars();
    const meta = currentThemeMeta();
    $('style-accent').value = vars.accent;
    $('style-background').value = vars.bg;
    $('style-text').value = vars.ink;
    $('style-font').value = style.themeId === 'custom' ? (style.font || 'modern') : (meta?.font || 'modern');
    $('style-corners').value = style.themeId === 'custom' ? (style.corners || 'round') : (meta?.corners || 'round');
    $('style-background-mode').value = style.backgroundMode || 'color';
  }

  function renderThemeChooser() {
    const grid = $('theme-grid');
    if (!grid) return;
    grid.replaceChildren();
    const currentId = state.stationStyle?.themeId || 'midnight-amber';
    const cards = [
      ...state.stationThemes.map((theme) => ({
        id: theme.id,
        name: theme.name,
        description: theme.description,
        vars: theme.vars
      })),
      {
        id: 'custom',
        name: 'Custom look',
        description: 'Your own colors, font, and corners',
        vars: currentId === 'custom' ? customVarsFor(state.stationStyle) : stationThemeVars()
      }
    ];
    for (const card of cards) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `theme-card${card.id === currentId ? ' is-selected' : ''}`;
      button.setAttribute('aria-pressed', card.id === currentId ? 'true' : 'false');
      const name = document.createElement('strong');
      name.textContent = card.name;
      const description = document.createElement('small');
      description.textContent = card.description;
      const swatches = document.createElement('span');
      swatches.className = 'theme-swatches';
      for (const color of [card.vars.bg, card.vars.panel, card.vars.accent, card.vars.ink]) {
        const swatch = document.createElement('span');
        swatch.className = 'theme-swatch';
        swatch.style.backgroundColor = color;
        swatches.appendChild(swatch);
      }
      button.append(name, description, swatches);
      button.addEventListener('click', () => selectStationTheme(card.id));
      grid.appendChild(button);
    }
  }

  function selectStationTheme(id) {
    const currentVars = stationThemeVars();
    const currentMeta = currentThemeMeta();
    if (id === 'custom') {
      const vars = currentVars;
      state.stationStyle = {
        themeId: 'custom',
        accent: vars.accent,
        background: vars.bg,
        text: vars.ink,
        font: currentMeta?.font || 'modern',
        corners: currentMeta?.corners || 'round',
        backgroundMode: state.stationStyle?.backgroundMode || 'color'
      };
    } else {
      state.stationStyle = {
        themeId: id, accent: '', background: '', text: '', font: '', corners: '',
        backgroundMode: state.stationStyle?.backgroundMode || 'color'
      };
    }
    syncStyleInputs();
    renderThemeChooser();
    updateStylePreview();
  }

  function onCustomStyleInput() {
    if (state.stationStyle?.themeId !== 'custom') {
      const vars = stationThemeVars();
      const meta = currentThemeMeta();
      state.stationStyle = {
        themeId: 'custom',
        accent: vars.accent,
        background: vars.bg,
        text: vars.ink,
        font: meta?.font || 'modern',
        corners: meta?.corners || 'round',
        backgroundMode: state.stationStyle?.backgroundMode || 'color'
      };
    }
    state.stationStyle.accent = $('style-accent').value;
    state.stationStyle.background = $('style-background').value;
    state.stationStyle.text = $('style-text').value;
    state.stationStyle.font = $('style-font').value;
    state.stationStyle.corners = $('style-corners').value;
    renderThemeChooser();
    updateStylePreview();
  }

  function updateBrandingControls() {
    const branding = state.branding || {};
    $('remove-logo-button')?.classList.toggle('hidden', !branding.hasLogo);
    $('remove-background-button')?.classList.toggle('hidden', !branding.hasBackground);
    const logo = $('style-preview-logo');
    const mark = $('style-preview-mark');
    if (!logo || !mark) return;
    if (branding.logoUrl) {
      logo.src = branding.logoUrl;
      logo.hidden = false;
      mark.hidden = true;
    } else {
      logo.hidden = true;
      logo.removeAttribute('src');
      mark.hidden = false;
      const name = $('station-name-input').value.trim() || 'Your station';
      mark.textContent = name.charAt(0).toUpperCase() || 'N';
    }
  }

  function updateStylePreview() {
    const preview = $('style-preview');
    if (!preview) return;
    const vars = stationThemeVars();
    preview.style.setProperty('--preview-bg', vars.bg);
    preview.style.setProperty('--preview-panel', vars.panel);
    preview.style.setProperty('--preview-line', vars.line);
    preview.style.setProperty('--preview-ink', vars.ink);
    preview.style.setProperty('--preview-muted', vars.muted);
    preview.style.setProperty('--preview-accent', vars.accent);
    preview.style.setProperty('--preview-accent-ink', vars.accentInk);
    preview.style.setProperty('--preview-radius', vars.radius);
    preview.style.setProperty('--preview-font', vars.font);
    preview.style.colorScheme = vars.scheme || 'dark';
    const mode = state.stationStyle?.backgroundMode || 'color';
    const photoUrl = mode === 'photo' ? state.branding?.backgroundUrl : null;
    if (photoUrl) {
      preview.classList.add('has-photo');
      preview.style.backgroundImage = `linear-gradient(color-mix(in srgb, ${vars.bg} 72%, transparent), color-mix(in srgb, ${vars.bg} 88%, transparent)), url("${photoUrl}")`;
    } else {
      preview.classList.remove('has-photo');
      preview.style.removeProperty('background-image');
    }
    $('style-preview-name').textContent = $('station-name-input').value.trim() || 'Your station';
    $('style-preview-description').textContent = $('station-description-input').value.trim() || 'Your station description';
    updateBrandingControls();
  }

  function applyStationData(data) {
    if (data.station) {
      state.station = data.station;
      $('admin-station-name').textContent = data.station.name || 'Stationeer';
    }
    if (data.themes) state.stationThemes = data.themes;
    if (data.style) state.stationStyle = data.style;
    if (data.theme) state.stationTheme = data.theme;
    if (data.branding) state.branding = data.branding;
    syncStyleInputs();
    renderThemeChooser();
    updateStylePreview();
  }

  async function uploadBrandAsset(asset, input) {
    const file = input.files?.[0];
    if (!file) return;
    const formData = new FormData();
    formData.append('file', file, file.name);
    try {
      const data = await api(`/api/admin/station/${asset}`, { method: 'POST', formData });
      input.value = '';
      applyStationData(data);
      toast(asset === 'logo' ? 'Station logo uploaded.' : 'Background image uploaded.');
    } catch (err) {
      input.value = '';
      toast(errorText(err), 'error');
    }
  }

  async function removeBrandAsset(asset) {
    const label = asset === 'logo' ? 'station logo' : 'background image';
    if (!window.confirm(`Remove the ${label}?`)) return;
    try {
      const data = await api(`/api/admin/station/${asset}`, { method: 'DELETE' });
      applyStationData(data);
      toast(`${asset === 'logo' ? 'Logo' : 'Background'} removed.`);
    } catch (err) {
      toast(errorText(err), 'error');
    }
  }

  async function loadStation() {
    const data = await api('/api/admin/station');
    state.station = data.station;
    $('station-name-input').value = data.station.name || '';
    $('station-description-input').value = data.station.description || '';
    $('station-genre-input').value = data.station.genre || '';
    $('station-url-input').value = data.station.publicUrl || '';
    $('station-timezone').textContent = data.timezone || 'UTC';
    $('admin-station-name').textContent = data.station.name || 'Stationeer';
    applyStationData(data);
  }

  async function saveStation(event) {
    event.preventDefault();
    try {
      const data = await api('/api/admin/station', {
        method: 'PATCH',
        body: {
          name: $('station-name-input').value,
          description: $('station-description-input').value,
          genre: $('station-genre-input').value,
          publicUrl: $('station-url-input').value
        }
      });
      applyStationData(data);
      toast('Station saved. Your listener page will update in a moment.');
    } catch (err) {
      toast(errorText(err), 'error');
    }
  }

  async function saveStationStyle() {
    const button = $('save-style-button');
    button.disabled = true;
    try {
      const data = await api('/api/admin/station/style', { method: 'PATCH', body: state.stationStyle });
      applyStationData(data);
      toast('Station look saved. Open the listener page to see it.');
    } catch (err) {
      toast(errorText(err), 'error');
    } finally {
      button.disabled = false;
    }
  }

  function importStatusBadge(status) {
    const labels = {
      pending: 'Needs review',
      approved: 'Added',
      rejected: 'Skipped',
      duplicate: 'Already in library',
      failed: 'Could not read'
    };
    const kind = status === 'approved' ? 'good' : status === 'pending' ? 'warn' : status === 'rejected' ? '' : 'live-badge';
    return badge(labels[status] || status, kind);
  }

  function renderImports(rows) {
    const body = $('imports-body');
    body.replaceChildren();
    if (!rows.length) {
      body.appendChild(emptyRow(5, 'No files yet. Drop music into the music folder, then press “Scan folder now”.'));
      return;
    }
    for (const item of rows) {
      const tr = document.createElement('tr');
      const titleCell = document.createElement('td');
      const title = document.createElement('div');
      title.textContent = item.title || item.filename;
      const sub = document.createElement('div');
      sub.className = 'muted small';
      sub.textContent = item.artist || '';
      titleCell.append(title, sub);
      tr.appendChild(titleCell);
      tr.appendChild(cell(item.relativePath, 'mono small'));
      const details = document.createElement('td');
      const meta = document.createElement('div');
      meta.textContent = item.durationSeconds ? `${formatDuration(item.durationSeconds)} · ${item.format || 'audio'}` : (item.error || '—');
      meta.className = item.error && !item.durationSeconds ? 'small' : 'small muted';
      const source = document.createElement('div');
      source.className = 'muted small';
      source.textContent = `${item.sourceType} · ${Math.round((item.sizeBytes || 0) / 1024)} KB`;
      details.append(meta, source);
      tr.appendChild(details);
      const statusCell = document.createElement('td');
      statusCell.appendChild(importStatusBadge(item.status));
      if (item.error && item.durationSeconds) {
        const note = document.createElement('div');
        note.className = 'muted small';
        note.textContent = item.error;
        statusCell.appendChild(note);
      }
      tr.appendChild(statusCell);
      const actions = document.createElement('td');
      const row = document.createElement('div');
      row.className = 'row';
      if (item.status === 'pending') row.appendChild(button('Add to library', 'btn-small btn-primary', () => approveImport(item)));
      if (['pending', 'duplicate', 'failed'].includes(item.status)) row.appendChild(button('Skip', 'btn-small btn-danger', () => rejectImport(item)));
      actions.appendChild(row);
      tr.appendChild(actions);
      body.appendChild(tr);
    }
  }

  function renderImportScanStatus(lastScan, counts) {
    const el = $('import-last-scan');
    if (!lastScan) {
      el.textContent = 'No scan has run yet.';
      return;
    }
    const pending = counts?.pending || 0;
    const failed = counts?.failed || 0;
    const duplicate = counts?.duplicate || 0;
    const when = lastScan.at ? new Date(lastScan.at).toLocaleString() : 'unknown';
    el.textContent = lastScan.error
      ? `Last scan ${when} failed: ${lastScan.error}`
      : `Last scan ${when}: discovered ${lastScan.discovered || 0}, approved ${lastScan.approved || 0}, pending ${pending}, duplicates ${duplicate}, failed ${failed}.`;
  }

  async function loadInbox() {
    const [data, integrations] = await Promise.all([
      api('/api/admin/imports?limit=100'),
      api('/api/admin/integrations')
    ]);
    state.imports = data.imports || [];
    $('lidarr-url').value = integrations.lidarr?.url || '';
    $('lidarr-enabled').checked = Boolean(integrations.lidarr?.enabled);
    $('lidarr-clear-key').checked = false;
    $('lidarr-api-key').value = '';
    $('lidarr-api-key').placeholder = integrations.lidarr?.apiKeyConfigured ? 'Saved key configured — leave blank to keep' : 'Paste Lidarr API key';
    $('import-watch-dir').textContent = data.import?.watchDir || '';
    $('import-auto-approve').checked = Boolean(data.import?.autoApprove);
    renderImports(state.imports);
    renderImportScanStatus(data.import?.lastScan, data.counts);
  }

  async function saveLidarrSettings(event) {
    event.preventDefault();
    const payload = {
      url: $('lidarr-url').value,
      enabled: $('lidarr-enabled').checked,
      clearApiKey: $('lidarr-clear-key').checked
    };
    if ($('lidarr-api-key').value.trim()) payload.apiKey = $('lidarr-api-key').value.trim();
    try {
      await api('/api/admin/integrations/lidarr', { method: 'PATCH', body: payload });
      toast('Lidarr connection settings saved.');
      await loadInbox();
    } catch (err) {
      toast(errorText(err), 'error');
    }
  }

  async function testLidarr() {
    const status = $('lidarr-test-status');
    const btn = $('lidarr-test-button');
    btn.disabled = true;
    status.textContent = 'Testing Lidarr connection…';
    try {
      const result = await api('/api/admin/integrations/lidarr/test', { method: 'POST' });
      status.textContent = `Connected to ${result.instanceName || 'Lidarr'}${result.version ? ` ${result.version}` : ''}.`;
      toast(status.textContent);
    } catch (err) {
      status.textContent = errorText(err);
      toast(errorText(err), 'error');
    } finally {
      btn.disabled = false;
    }
  }

  async function saveImportSettings(event) {
    event.preventDefault();
    try {
      await api('/api/admin/integrations/import', { method: 'PATCH', body: { autoApprove: $('import-auto-approve').checked } });
      toast('Import settings saved.');
      await loadInbox();
    } catch (err) {
      toast(errorText(err), 'error');
    }
  }

  async function scanImports() {
    const btn = $('import-scan-button');
    btn.disabled = true;
    btn.textContent = 'Scanning…';
    try {
      const data = await api('/api/admin/imports/scan', { method: 'POST' });
      const r = data.result || {};
      toast(`Scan complete: ${r.discovered || 0} discovered, ${r.approved || 0} approved, ${r.duplicates || 0} duplicates, ${r.failed || 0} failed.`);
      await loadInbox();
      await Promise.all([loadTracks(), loadQueue(), refreshStatus()]);
    } catch (err) {
      toast(errorText(err), 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Scan folder now';
    }
  }

  async function approveImport(item) {
    try {
      const data = await api(`/api/admin/imports/${item.id}/approve`, { method: 'POST' });
      toast(`Imported "${data.track.title}" by ${data.track.artist}.`);
      await Promise.all([loadInbox(), loadTracks(), loadQueue(), refreshStatus()]);
    } catch (err) {
      toast(errorText(err), 'error');
      await loadInbox().catch(() => {});
    }
  }

  async function rejectImport(item) {
    if (!window.confirm(`Reject "${item.title || item.filename}" from the inbox? The source file will not be deleted.`)) return;
    try {
      await api(`/api/admin/imports/${item.id}/reject`, { method: 'POST' });
      toast('Import rejected. The source file was left untouched.');
      await loadInbox();
    } catch (err) {
      toast(errorText(err), 'error');
    }
  }

  function aiKindLabel(kind) {
    return kind === 'station_id' ? 'Station ID' : kind === 'time_check' ? 'Time check' : 'Generic break';
  }

  function renderAiSegments(rows) {
    const body = $('ai-segments-body');
    body.replaceChildren();
    if (!rows.length) {
      body.appendChild(emptyRow(7, 'No voice segments yet. Render one above after configuring a TTS endpoint.'));
      return;
    }
    for (const segment of rows) {
      const tr = document.createElement('tr');
      tr.appendChild(cell(aiKindLabel(segment.kind)));
      const scriptCell = document.createElement('td');
      scriptCell.textContent = segment.script.length > 150 ? `${segment.script.slice(0, 150)}…` : segment.script;
      scriptCell.title = segment.script;
      tr.appendChild(scriptCell);
      tr.appendChild(cell(segment.durationSeconds ? formatDuration(segment.durationSeconds) : '—'));
      const statusCell = document.createElement('td');
      const statusKind = segment.status === 'ready' ? 'good' : segment.status === 'failed' ? 'live-badge' : 'warn';
      statusCell.appendChild(badge(segment.status, statusKind));
      if (segment.error) {
        const err = document.createElement('div');
        err.className = 'muted small';
        err.textContent = segment.error;
        statusCell.appendChild(err);
      }
      tr.appendChild(statusCell);
      tr.appendChild(cell(segment.scheduled ? 'Queued' : segment.playedAt ? 'Played' : 'No'));
      tr.appendChild(cell(formatDate(segment.createdAt)));
      const actions = document.createElement('td');
      actions.appendChild(button('Delete', 'btn-small btn-danger', () => deleteAiSegment(segment, segment.scheduled)));
      if (segment.scheduled) actions.querySelector('button').disabled = true;
      tr.appendChild(actions);
      body.appendChild(tr);
    }
  }

  function syncAiFields() {
    const useLlm = $('ai-script-mode').value === 'openai';
    for (const field of document.querySelectorAll('.ai-llm-field')) field.classList.toggle('hidden', !useLlm);
  }

  function renderAiProfile(data) {
    const profile = data.profile;
    state.ai = data;
    $('ai-enabled').checked = Boolean(profile.enabled);
    $('ai-persona').value = profile.personaName || '';
    $('ai-script-mode').value = profile.scriptMode || 'template';
    $('ai-llm-url').value = profile.llmUrl || '';
    $('ai-llm-model').value = profile.llmModel || '';
    $('ai-tts-provider').value = profile.ttsProvider || 'openai';
    $('ai-tts-url').value = profile.ttsUrl || '';
    $('ai-tts-model').value = profile.ttsModel || '';
    $('ai-tts-voice').value = profile.ttsVoice || '';
    $('ai-max-words').value = profile.maxWords;
    $('ai-inventory').value = profile.inventoryPerKind;
    $('ai-auto-render').checked = Boolean(profile.autoRender);
    $('ai-llm-key').value = '';
    $('ai-tts-key').value = '';
    $('ai-clear-llm').checked = false;
    $('ai-clear-tts').checked = false;
    $('ai-llm-key').placeholder = profile.llmApiKeyConfigured ? 'Saved key configured — leave blank' : 'Optional for local LLMs';
    $('ai-tts-key').placeholder = profile.ttsApiKeyConfigured ? 'Saved key configured — leave blank' : 'Optional for local TTS';
    $('ai-status-badge').textContent = profile.enabled ? 'Enabled' : 'Disabled';
    $('ai-status-badge').className = `badge ${profile.enabled ? 'good' : ''}`.trim();
    const inv = data.inventory || {};
    $('ai-inventory-summary').textContent = `Ready breaks — Station ID: ${inv.station_id || 0} · Time check: ${inv.time_check || 0} · Generic: ${inv.generic || 0}`;
    syncAiFields();
    renderAiSegments(data.segments || []);
  }

  async function loadAiDj() {
    const data = await api('/api/admin/ai-dj');
    renderAiProfile(data);
  }

  async function saveAiDj(event) {
    event.preventDefault();
    const payload = {
      enabled: $('ai-enabled').checked,
      personaName: $('ai-persona').value,
      scriptMode: $('ai-script-mode').value,
      llmUrl: $('ai-llm-url').value,
      llmModel: $('ai-llm-model').value,
      ttsProvider: $('ai-tts-provider').value,
      ttsUrl: $('ai-tts-url').value,
      ttsModel: $('ai-tts-model').value,
      ttsVoice: $('ai-tts-voice').value,
      maxWords: Number($('ai-max-words').value),
      inventoryPerKind: Number($('ai-inventory').value),
      autoRender: $('ai-auto-render').checked,
      clearLlmApiKey: $('ai-clear-llm').checked,
      clearTtsApiKey: $('ai-clear-tts').checked
    };
    if ($('ai-llm-key').value.trim()) payload.llmApiKey = $('ai-llm-key').value.trim();
    if ($('ai-tts-key').value.trim()) payload.ttsApiKey = $('ai-tts-key').value.trim();
    try {
      await api('/api/admin/ai-dj', { method: 'PATCH', body: payload });
      toast('AI DJ settings saved.');
      await loadAiDj();
    } catch (err) {
      toast(errorText(err), 'error');
    }
  }

  async function renderAiVoice(event) {
    event.preventDefault();
    const button = $('ai-render-button');
    const status = $('ai-render-status');
    button.disabled = true;
    status.textContent = 'Generating script and rendering audio…';
    try {
      const data = await api('/api/admin/ai-dj/render', {
        method: 'POST',
        body: { kind: $('ai-render-kind').value, script: $('ai-render-script').value.trim() || undefined }
      });
      status.textContent = `Ready: ${data.segment.label} (${formatDuration(data.segment.durationSeconds)}).`;
      $('ai-render-script').value = '';
      toast('Voice segment rendered and ready for voice clock slots.');
      await loadAiDj();
    } catch (err) {
      status.textContent = errorText(err);
      toast(errorText(err), 'error');
      await loadAiDj().catch(() => {});
    } finally {
      button.disabled = false;
    }
  }

  async function deleteAiSegment(segment, scheduled) {
    if (scheduled) return;
    if (!window.confirm(`Delete this ${aiKindLabel(segment.kind)} voice segment?`)) return;
    try {
      await api(`/api/admin/ai-dj/segments/${segment.id}`, { method: 'DELETE' });
      toast('Voice segment deleted.');
      await Promise.all([loadAiDj(), loadQueue(), refreshStatus()]);
    } catch (err) {
      toast(errorText(err), 'error');
      await loadAiDj().catch(() => {});
    }
  }

  async function rebuildAiQueue() {
    const btn = $('ai-rebuild-queue');
    btn.disabled = true;
    try {
      const data = await api('/api/admin/queue/rebuild', { method: 'POST' });
      toast(`Queue rebuilt: ${data.result?.generated || 0} generated.`);
      await Promise.all([loadQueue(), loadPlays(), refreshStatus(), loadAiDj()]);
    } catch (err) {
      toast(errorText(err), 'error');
    } finally {
      btn.disabled = false;
    }
  }

  async function fixStation() {
    const buttons = [...document.querySelectorAll('[data-action="fix-station"]')];
    for (const btn of buttons) btn.disabled = true;
    try {
      const data = await api('/api/admin/recover', { method: 'POST' });
      toast(data.message || 'Station checked.', data.ok ? 'good' : 'error');
      await Promise.all([refreshStatus(), loadTracks(), loadRotation(), loadQueue(), loadPlays()]);
    } catch (err) {
      toast(errorText(err), 'error');
    } finally {
      for (const btn of buttons) btn.disabled = false;
    }
  }

  function startPolling() {
    if (state.statusTimer) clearInterval(state.statusTimer);
    state.statusTimer = setInterval(async () => {
      if (!state.user || document.hidden) return;
      try {
        await refreshStatus();
        if (state.activeTab === 'queue' || state.activeTab === 'onair') {
          await loadQueue();
          await loadPlays();
        }
      } catch {}
    }, 8000);
  }

  function saveAdvancedPreference() {
    try { localStorage.setItem('stationeer.admin.advanced', state.showAdvanced ? '1' : '0'); } catch {}
  }

  function updateStatVisibility() {
    const grid = $('stat-grid');
    if (!grid) return;
    grid.classList.toggle('hidden', !state.showAdvanced && state.activeTab !== 'onair');
  }

  function updateNavVisibility() {
    for (const tab of document.querySelectorAll('.tab-advanced')) {
      tab.classList.toggle('hidden', !state.showAdvanced);
    }
    for (const element of document.querySelectorAll('.advanced-only')) {
      element.classList.toggle('hidden', !state.showAdvanced);
    }
    document.body.classList.toggle('advanced-mode', state.showAdvanced);
    const toggle = $('advanced-toggle');
    if (toggle) {
      toggle.textContent = state.showAdvanced ? 'Hide advanced' : 'Show advanced';
      toggle.setAttribute('aria-pressed', state.showAdvanced ? 'true' : 'false');
    }
    updateStatVisibility();
  }

  function setAdvanced(show) {
    state.showAdvanced = Boolean(show);
    saveAdvancedPreference();
    updateNavVisibility();
    if (!state.showAdvanced && ADVANCED_TABS.includes(state.activeTab)) selectTab('onair');
  }

  async function loadAll() {
    await Promise.all([refreshStatus(), loadTracks(), loadInbox(), loadAiDj(), loadClocks(), loadQueue(), loadPlays(), loadStation()]);
    await loadRotation();
  }

  function selectTab(name) {
    if (ADVANCED_TABS.includes(name) && !state.showAdvanced) {
      state.showAdvanced = true;
      saveAdvancedPreference();
      updateNavVisibility();
    }
    state.activeTab = name;
    updateStatVisibility();
    for (const tab of document.querySelectorAll('.tab')) {
      tab.classList.toggle('is-active', tab.dataset.tab === name);
    }
    for (const panelName of ['onair', 'library', 'inbox', 'clocks', 'rotation', 'queue', 'aidj', 'station']) {
      $(`tab-${panelName}`).classList.toggle('hidden', panelName !== name);
    }
    if (name === 'inbox') {
      loadInbox().catch((err) => toast(errorText(err), 'error'));
    }
    if (name === 'aidj') {
      loadAiDj().catch((err) => toast(errorText(err), 'error'));
    }
    if (name === 'clocks') {
      loadClocks().catch((err) => toast(errorText(err), 'error'));
    }
    if (name === 'rotation') {
      loadClocks().then(loadRotation).catch((err) => toast(errorText(err), 'error'));
    }
    if (name === 'queue' || name === 'onair') {
      refreshStatus().catch(() => {});
      loadQueue().catch((err) => toast(errorText(err), 'error'));
      loadPlays().catch(() => {});
    }
    if (name === 'station') loadStation().catch(() => {});
  }

  function bindEvents() {
    $('setup-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      try {
        const data = await api('/api/setup', {
          method: 'POST',
          body: {
            token: $('setup-token').value,
            username: $('setup-username').value,
            password: $('setup-password').value,
            stationName: $('setup-station-name').value,
            stationDescription: $('setup-station-description').value,
            stationGenre: $('setup-station-genre').value,
            publicUrl: $('setup-public-url').value
          }
        });
        state.user = data.user;
        state.csrfToken = data.csrfToken;
        try { localStorage.setItem('stationeer.admin.username', data.user.username); } catch {}
        $('admin-username').textContent = data.user.username;
        $('setup-form').reset();
        showView('app');
        await loadAll();
        startPolling();
        toast('Station created. Add some songs to get started.');
      } catch (err) {
        toast(errorText(err), 'error');
      }
    });

    $('login-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      try {
        const username = $('login-username').value;
        const data = await api('/api/login', {
          method: 'POST',
          body: { username, password: $('login-password').value }
        });
        state.user = data.user;
        state.csrfToken = data.csrfToken;
        try { localStorage.setItem('stationeer.admin.username', data.user.username); } catch {}
        $('admin-username').textContent = data.user.username;
        $('login-form').reset();
        showView('app');
        await loadAll();
        startPolling();
      } catch (err) {
        toast(errorText(err), 'error');
      }
    });

    $('logout-button').addEventListener('click', async () => {
      try {
        await api('/api/logout', { method: 'POST' });
      } catch {}
      resetAuth();
      resetRotationForm();
      resetClockForm();
      showView('login');
      toast('Signed out.');
    });

    for (const tab of document.querySelectorAll('.tab')) {
      tab.addEventListener('click', () => selectTab(tab.dataset.tab));
    }

    bindDropZone();
    $('tracks-refresh').addEventListener('click', () => loadTracks().catch((err) => toast(errorText(err), 'error')));
    $('track-edit-form').addEventListener('submit', saveTrackEdit);
    $('track-dialog-cancel').addEventListener('click', () => $('track-dialog').close());

    $('clock-form').addEventListener('submit', saveClock);
    $('clock-add-slot').addEventListener('click', () => addClockSlot({ label: '', weight: 1 }));
    $('clock-cancel').addEventListener('click', resetClockForm);
    $('clocks-refresh').addEventListener('click', () => loadClocks().catch((err) => toast(errorText(err), 'error')));

    $('lidarr-form').addEventListener('submit', saveLidarrSettings);
    $('lidarr-test-button').addEventListener('click', testLidarr);
    $('import-settings-form').addEventListener('submit', saveImportSettings);
    $('import-scan-button').addEventListener('click', scanImports);
    $('imports-refresh').addEventListener('click', () => loadInbox().catch((err) => toast(errorText(err), 'error')));
    $('advanced-toggle').addEventListener('click', () => setAdvanced(!state.showAdvanced));
    $('ai-script-mode').addEventListener('change', syncAiFields);
    $('ai-form').addEventListener('submit', saveAiDj);
    $('ai-render-form').addEventListener('submit', renderAiVoice);
    $('ai-segments-refresh').addEventListener('click', () => loadAiDj().catch((err) => toast(errorText(err), 'error')));
    $('ai-rebuild-queue').addEventListener('click', rebuildAiQueue);

    $('rotation-form').addEventListener('submit', saveRotation);
    $('rotation-cancel').addEventListener('click', resetRotationForm);

    $('onair-refresh').addEventListener('click', () => {
      Promise.all([loadQueue(), loadPlays(), refreshStatus()]).then(() => toast('Signal status refreshed.')).catch((err) => toast(errorText(err), 'error'));
    });
    for (const opener of document.querySelectorAll('[data-open-tab]')) {
      opener.addEventListener('click', () => selectTab(opener.dataset.openTab));
    }
    for (const fixButton of document.querySelectorAll('[data-action="fix-station"]')) {
      fixButton.addEventListener('click', fixStation);
    }
    $('live-drop-button').addEventListener('click', async () => {
      if (!window.confirm('Stop the live show and go back to automatic music?')) return;
      const button = $('live-drop-button');
      button.disabled = true;
      try {
        await api('/api/admin/live/drop', { method: 'POST' });
        toast('Live show stopped. Back to automatic music.');
        await Promise.all([refreshStatus(), loadQueue(), loadPlays()]);
      } catch (err) {
        toast(errorText(err), 'error');
        await refreshStatus().catch(() => {});
      }
    });

    $('queue-refresh').addEventListener('click', () => {
      Promise.all([loadQueue(), loadPlays(), refreshStatus()]).then(() => toast('Queue refreshed.')).catch((err) => toast(errorText(err), 'error'));
    });
    $('plays-refresh').addEventListener('click', () => loadPlays().catch((err) => toast(errorText(err), 'error')));
    $('queue-rebuild').addEventListener('click', async () => {
      const btn = $('queue-rebuild');
      btn.disabled = true;
      try {
        const data = await api('/api/admin/queue/rebuild', { method: 'POST' });
        toast(`Queue rebuilt: ${data.result?.deleted || 0} removed, ${data.result?.generated || 0} generated.`);
        await Promise.all([loadQueue(), loadPlays(), refreshStatus()]);
      } catch (err) {
        toast(errorText(err), 'error');
      } finally {
        btn.disabled = false;
      }
    });

    $('station-form').addEventListener('submit', saveStation);
    $('save-style-button').addEventListener('click', saveStationStyle);
    for (const id of ['style-accent', 'style-background', 'style-text', 'style-font', 'style-corners']) {
      $(id).addEventListener('input', onCustomStyleInput);
    }
    $('style-background-mode').addEventListener('change', () => {
      if (!state.stationStyle) state.stationStyle = { themeId: 'midnight-amber', backgroundMode: 'color' };
      state.stationStyle.backgroundMode = $('style-background-mode').value;
      updateStylePreview();
    });
    $('upload-logo-button').addEventListener('click', () => $('logo-file').click());
    $('logo-file').addEventListener('change', () => uploadBrandAsset('logo', $('logo-file')));
    $('remove-logo-button').addEventListener('click', () => removeBrandAsset('logo'));
    $('upload-background-button').addEventListener('click', () => $('background-file').click());
    $('background-file').addEventListener('change', () => uploadBrandAsset('background', $('background-file')));
    $('remove-background-button').addEventListener('click', () => removeBrandAsset('background'));
    for (const id of ['station-name-input', 'station-description-input']) {
      $(id).addEventListener('input', updateStylePreview);
    }
    $('ui-theme-select').addEventListener('change', (event) => applyAdminTheme(event.target.value));
  }

  async function init() {
    let savedUiTheme = 'console';
    try { savedUiTheme = localStorage.getItem('stationeer.admin.uiTheme') || 'console'; } catch {}
    applyAdminTheme(savedUiTheme);
    populateTimeSelects();
    resetClockForm();
    resetRotationForm();
    updateNavVisibility();
    bindEvents();
    try {
      const setup = await fetch('/api/setup/status', { cache: 'no-store' }).then((response) => response.json());
      if (setup.setupRequired) {
        showView('setup');
        return;
      }
      const meResponse = await fetch('/api/me', { credentials: 'same-origin', cache: 'no-store' });
      if (!meResponse.ok) {
        showView('login');
        return;
      }
      const me = await meResponse.json();
      state.user = me.user;
      state.csrfToken = me.csrfToken;
      $('admin-username').textContent = me.user.username;
      showView('app');
      await loadAll();
      startPolling();
    } catch {
      showView('login');
      toast('Could not reach the station service.', 'error');
    }
  }

  init();
})();
