export const TRACK_TIERS = ['Power', 'Heavy', 'Medium', 'Light', 'Specialty', 'Recurrent'];

function text(value, max, { required = false } = {}) {
  const result = String(value ?? '').trim();
  if (required && !result) return { error: 'This field is required' };
  if (result.length > max) return { error: `Must be ${max} characters or fewer` };
  return { value: result };
}

function integer(value, min, max, label) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) return { error: `${label} must be an integer from ${min} to ${max}` };
  return { value: n };
}

function boolean(value) {
  return value === true || value === 1 || value === '1' || value === 'true' || value === 'on';
}

function optionalEnergy(value, label) {
  if (value === null || value === undefined || value === '') return { value: null };
  return integer(value, 1, 100, label);
}

export function validateStationInput(body = {}, current) {
  const nameResult = body.name !== undefined || body.stationName !== undefined
    ? text(body.name ?? body.stationName, 100, { required: true })
    : { value: current.name };
  if (nameResult.error) return { error: `Station name: ${nameResult.error}` };

  const descriptionResult = body.description !== undefined ? text(body.description, 400) : { value: current.description };
  if (descriptionResult.error) return { error: `Description: ${descriptionResult.error}` };
  const genreResult = body.genre !== undefined ? text(body.genre, 100) : { value: current.genre };
  if (genreResult.error) return { error: `Genre: ${genreResult.error}` };
  const blankUrl = body.publicUrl === undefined || String(body.publicUrl).trim() === '';
  const urlResult = blankUrl ? { value: current.publicUrl } : text(body.publicUrl, 500);
  if (urlResult.error) return { error: `Public URL: ${urlResult.error}` };

  let publicUrl = urlResult.value;
  if (!blankUrl) {
    try {
      const parsed = new URL(publicUrl);
      if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('protocol');
      publicUrl = parsed.href.replace(/\/+$/, '');
    } catch {
      return { error: 'Public URL must be a valid http:// or https:// URL' };
    }
  }

  return {
    values: {
      name: nameResult.value,
      description: descriptionResult.value || '',
      genre: genreResult.value || 'Various',
      publicUrl
    }
  };
}

export function validateTrackPatch(body = {}) {
  const updates = {};
  if (body.title !== undefined) {
    const result = text(body.title, 250, { required: true });
    if (result.error) return { error: `Title: ${result.error}` };
    updates.title = result.value;
  }
  if (body.artist !== undefined) {
    const result = text(body.artist, 250, { required: true });
    if (result.error) return { error: `Artist: ${result.error}` };
    updates.artist = result.value;
  }
  if (body.album !== undefined) {
    const result = text(body.album, 250);
    if (result.error) return { error: `Album: ${result.error}` };
    updates.album = result.value || null;
  }
  if (body.genre !== undefined) {
    const result = text(body.genre, 100);
    if (result.error) return { error: `Genre: ${result.error}` };
    updates.genre = result.value || null;
  }
  if (body.active !== undefined) updates.active = boolean(body.active) ? 1 : 0;
  if (body.rotation_weight !== undefined || body.rotationWeight !== undefined) {
    const value = Number(body.rotation_weight ?? body.rotationWeight);
    if (!Number.isFinite(value) || value < 0.01 || value > 100) return { error: 'Rotation weight must be between 0.01 and 100' };
    updates.rotation_weight = value;
  }
  if (body.energy !== undefined) {
    const result = optionalEnergy(body.energy, 'Energy');
    if (result.error) return { error: result.error };
    updates.energy = result.value;
  }
  if (body.tier !== undefined) {
    const value = String(body.tier);
    if (!TRACK_TIERS.includes(value)) return { error: `Tier must be one of: ${TRACK_TIERS.join(', ')}` };
    updates.tier = value;
  }
  if (!Object.keys(updates).length) return { error: 'No supported fields were provided' };
  return { updates };
}

function parseExistingArray(raw) {
  if (Array.isArray(raw)) return raw;
  try {
    const value = JSON.parse(raw || '[]');
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

export function validateRotationInput(body = {}, existing = null) {
  const current = existing ? {
    name: existing.name,
    start_minute: existing.start_minute,
    end_minute: existing.end_minute,
    days: String(existing.days_of_week || '').split(',').map(Number).filter(Number.isInteger),
    genres: parseExistingArray(existing.genres_json ?? existing.genres),
    min_energy: existing.min_energy,
    max_energy: existing.max_energy,
    priority: existing.priority,
    weight: existing.weight,
    artist_separation_minutes: existing.artist_separation_minutes,
    track_gap_minutes: existing.track_gap_minutes,
    clock_id: existing.clock_id ?? null,
    enabled: Boolean(existing.enabled)
  } : {
    name: 'Always On',
    start_minute: 0,
    end_minute: 1440,
    days: [0, 1, 2, 3, 4, 5, 6],
    genres: [],
    min_energy: null,
    max_energy: null,
    priority: 0,
    weight: 1,
    artist_separation_minutes: 60,
    track_gap_minutes: 120,
    clock_id: null,
    enabled: true
  };

  const merged = {
    name: body.name ?? current.name,
    start_minute: body.start_minute ?? body.startMinute ?? current.start_minute,
    end_minute: body.end_minute ?? body.endMinute ?? current.end_minute,
    days: body.days ?? body.days_of_week ?? current.days,
    genres: body.genres ?? current.genres,
    min_energy: body.min_energy ?? body.minEnergy ?? current.min_energy,
    max_energy: body.max_energy ?? body.maxEnergy ?? current.max_energy,
    priority: body.priority ?? current.priority,
    weight: body.weight ?? current.weight,
    artist_separation_minutes: body.artist_separation_minutes ?? body.artistSeparationMinutes ?? current.artist_separation_minutes,
    track_gap_minutes: body.track_gap_minutes ?? body.trackGapMinutes ?? current.track_gap_minutes,
    clock_id: body.clock_id !== undefined ? body.clock_id : body.clockId !== undefined ? body.clockId : current.clock_id,
    enabled: body.enabled !== undefined ? boolean(body.enabled) : current.enabled
  };

  const name = text(merged.name, 100, { required: true });
  if (name.error) return { error: `Block name: ${name.error}` };
  const start = integer(merged.start_minute, 0, 1440, 'Start minute');
  if (start.error) return { error: start.error };
  const end = integer(merged.end_minute, 0, 1440, 'End minute');
  if (end.error) return { error: end.error };
  if (start.value === end.value) return { error: 'Start and end minute cannot be equal' };

  const rawDays = Array.isArray(merged.days)
    ? merged.days
    : String(merged.days || '').split(',').map((value) => value.trim()).filter(Boolean);
  const days = [...new Set(rawDays.map(Number))].sort((a, b) => a - b);
  if (!days.length || days.some((day) => !Number.isInteger(day) || day < 0 || day > 6)) {
    return { error: 'Days must be a non-empty list of weekday numbers from 0 (Sunday) to 6 (Saturday)' };
  }

  const rawGenres = Array.isArray(merged.genres)
    ? merged.genres
    : typeof merged.genres === 'string'
      ? merged.genres.split(',').map((value) => value.trim()).filter(Boolean)
      : [];
  const genres = [...new Set(rawGenres.map((value) => String(value).trim()).filter(Boolean))];
  if (genres.length > 50 || genres.some((value) => value.length > 100)) {
    return { error: 'Genres must be a list of at most 50 names, each 100 characters or fewer' };
  }

  const minEnergy = optionalEnergy(merged.min_energy, 'Minimum energy');
  if (minEnergy.error) return { error: minEnergy.error };
  const maxEnergy = optionalEnergy(merged.max_energy, 'Maximum energy');
  if (maxEnergy.error) return { error: maxEnergy.error };
  if (minEnergy.value !== null && maxEnergy.value !== null && minEnergy.value > maxEnergy.value) {
    return { error: 'Minimum energy cannot exceed maximum energy' };
  }

  const priority = integer(merged.priority, -100, 100, 'Priority');
  if (priority.error) return { error: priority.error };
  const weightValue = Number(merged.weight);
  if (!Number.isFinite(weightValue) || weightValue < 0.01 || weightValue > 100) {
    return { error: 'Block weight must be between 0.01 and 100' };
  }
  const artistGap = integer(merged.artist_separation_minutes, 0, 1440, 'Artist separation');
  if (artistGap.error) return { error: artistGap.error };
  const trackGap = integer(merged.track_gap_minutes, 0, 1440, 'Track gap');
  if (trackGap.error) return { error: trackGap.error };

  let clockId = null;
  if (merged.clock_id !== null && merged.clock_id !== undefined && merged.clock_id !== '') {
    const parsed = positiveInteger(merged.clock_id);
    if (!parsed) return { error: 'Clock selection is invalid' };
    clockId = parsed;
  }

  return {
    values: {
      name: name.value,
      start_minute: start.value,
      end_minute: end.value,
      days_of_week: days.join(','),
      genres_json: JSON.stringify(genres),
      min_energy: minEnergy.value,
      max_energy: maxEnergy.value,
      priority: priority.value,
      weight: weightValue,
      artist_separation_minutes: artistGap.value,
      track_gap_minutes: trackGap.value,
      clock_id: clockId,
      enabled: merged.enabled ? 1 : 0
    }
  };
}

function positiveInteger(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function listFrom(value) {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  if (typeof value === 'string') return value.split(',').map((item) => item.trim()).filter(Boolean);
  return [];
}

export function validateClockInput(body = {}, existing = null) {
  const nameResult = text(body.name ?? existing?.name ?? '', 100, { required: true });
  if (nameResult.error) return { error: `Clock name: ${nameResult.error}` };
  const descriptionResult = body.description !== undefined
    ? text(body.description, 400)
    : text(existing?.description || '', 400);
  if (descriptionResult.error) return { error: `Description: ${descriptionResult.error}` };

  const rawSlots = body.slots !== undefined ? body.slots : existing?.slots;
  if (!Array.isArray(rawSlots) || rawSlots.length === 0) return { error: 'A clock needs at least one slot' };
  if (rawSlots.length > 50) return { error: 'A clock can contain at most 50 slots' };

  const canonicalTiers = new Map(TRACK_TIERS.map((tier) => [tier.toLowerCase(), tier]));
  const slots = [];
  for (let index = 0; index < rawSlots.length; index++) {
    const input = rawSlots[index] || {};
    const labelResult = text(input.label, 80, { required: true });
    if (labelResult.error) return { error: `Slot ${index + 1} label: ${labelResult.error}` };

    const slotType = String(input.slot_type ?? input.type ?? 'music').toLowerCase();
    if (slotType === 'voice') {
      const voiceKind = String(input.voiceKind ?? input.voice_kind ?? input.kind ?? 'generic').toLowerCase();
      if (!['station_id', 'time_check', 'generic'].includes(voiceKind)) {
        return { error: `Slot ${index + 1} has unknown voice kind` };
      }
      slots.push({
        position: index,
        slot_type: 'voice',
        label: labelResult.value,
        params: { kind: voiceKind }
      });
      continue;
    }
    if (slotType !== 'music') return { error: `Slot ${index + 1} type must be "music" or "voice"` };

    const rawGenres = listFrom(input.genres);
    if (rawGenres.length > 50 || rawGenres.some((genre) => genre.length > 100)) {
      return { error: `Slot ${index + 1} genres must contain at most 50 names of 100 characters or fewer` };
    }
    const genres = [...new Set(rawGenres)];

    const rawTiers = listFrom(input.tiers);
    const tiers = [];
    for (const tier of rawTiers) {
      const canonical = canonicalTiers.get(tier.toLowerCase());
      if (!canonical) return { error: `Slot ${index + 1} has unknown tier "${tier}"` };
      if (!tiers.includes(canonical)) tiers.push(canonical);
    }

    const minEnergy = optionalEnergy(input.minEnergy ?? input.min_energy, `Slot ${index + 1} minimum energy`);
    if (minEnergy.error) return { error: minEnergy.error };
    const maxEnergy = optionalEnergy(input.maxEnergy ?? input.max_energy, `Slot ${index + 1} maximum energy`);
    if (maxEnergy.error) return { error: maxEnergy.error };
    if (minEnergy.value !== null && maxEnergy.value !== null && minEnergy.value > maxEnergy.value) {
      return { error: `Slot ${index + 1} minimum energy cannot exceed maximum energy` };
    }

    const weight = input.weight === undefined || input.weight === '' ? 1 : Number(input.weight);
    if (!Number.isFinite(weight) || weight < 0.01 || weight > 100) {
      return { error: `Slot ${index + 1} weight must be between 0.01 and 100` };
    }

    slots.push({
      position: index,
      slot_type: 'music',
      label: labelResult.value,
      params: {
        genres,
        tiers,
        minEnergy: minEnergy.value,
        maxEnergy: maxEnergy.value,
        weight
      }
    });
  }

  return {
    values: {
      name: nameResult.value,
      description: descriptionResult.value || '',
      slots
    }
  };
}

export function serializeClockSlot(row) {
  let params = {};
  try {
    params = JSON.parse(row.params_json || '{}') || {};
  } catch {}
  return {
    id: row.id,
    clockId: row.clock_id,
    position: row.position,
    type: row.slot_type,
    voiceKind: params.kind || null,
    label: row.label,
    genres: Array.isArray(params.genres) ? params.genres : [],
    tiers: Array.isArray(params.tiers) ? params.tiers : [],
    minEnergy: params.minEnergy ?? null,
    maxEnergy: params.maxEnergy ?? null,
    weight: Number.isFinite(Number(params.weight)) ? Number(params.weight) : 1
  };
}

export function serializeClock(row, slots = []) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    description: row.description || '',
    slots: slots.map(serializeClockSlot),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export function serializeRotationBlock(row) {
  if (!row) return null;
  let genres = [];
  try {
    const parsed = JSON.parse(row.genres_json || '[]');
    if (Array.isArray(parsed)) genres = parsed;
  } catch {}
  return {
    id: row.id,
    name: row.name,
    startMinute: row.start_minute,
    endMinute: row.end_minute,
    days: String(row.days_of_week || '').split(',').map(Number).filter(Number.isInteger),
    genres,
    minEnergy: row.min_energy,
    maxEnergy: row.max_energy,
    priority: row.priority,
    weight: row.weight,
    artistSeparationMinutes: row.artist_separation_minutes,
    trackGapMinutes: row.track_gap_minutes,
    clockId: row.clock_id ?? null,
    clockName: row.clock_name || null,
    enabled: Boolean(row.enabled),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}
