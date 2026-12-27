import test from 'node:test';
import assert from 'node:assert/strict';
import { adminHeaders, createTestApp, setupStation } from './helpers.mjs';

test('station themes select presets, validate custom styles, preserve style across identity edits, and expose resolved theme publicly', async (t) => {
  const { app } = await createTestApp(t);
  const session = await setupStation(app);

  const initial = await app.inject({ method: 'GET', url: '/api/admin/station', headers: { cookie: session.cookie } });
  assert.equal(initial.statusCode, 200);
  assert.equal(initial.json().style.themeId, 'midnight-amber');
  assert.ok(initial.json().themes.length >= 6);
  assert.equal(initial.json().themes.some((theme) => theme.id === 'daylight' && theme.scheme === 'light'), true);
  assert.equal(initial.json().theme.id, 'midnight-amber');
  assert.equal(initial.json().theme.vars.accent, '#f2b84b');

  const noCsrf = await app.inject({
    method: 'PATCH',
    url: '/api/admin/station/style',
    headers: { cookie: session.cookie },
    payload: { themeId: 'electric-cyan' }
  });
  assert.equal(noCsrf.statusCode, 403);

  const preset = await app.inject({
    method: 'PATCH',
    url: '/api/admin/station/style',
    headers: adminHeaders(session),
    payload: { themeId: 'electric-cyan' }
  });
  assert.equal(preset.statusCode, 200);
  assert.equal(preset.json().style.themeId, 'electric-cyan');
  assert.equal(preset.json().theme.vars.accent, '#35d6f5');

  const publicPreset = await app.inject({ method: 'GET', url: '/api/station' });
  assert.equal(publicPreset.statusCode, 200);
  assert.equal(publicPreset.json().theme.id, 'electric-cyan');
  assert.equal(publicPreset.json().theme.vars.accent, '#35d6f5');

  const rename = await app.inject({
    method: 'PATCH',
    url: '/api/admin/station',
    headers: adminHeaders(session),
    payload: { name: 'Theme Test Radio' }
  });
  assert.equal(rename.statusCode, 200);
  assert.equal(rename.json().station.name, 'Theme Test Radio');
  assert.equal(rename.json().station.style.themeId, 'electric-cyan');

  const badHex = await app.inject({
    method: 'PATCH',
    url: '/api/admin/station/style',
    headers: adminHeaders(session),
    payload: { themeId: 'custom', accent: 'red', background: '#101010', text: '#ffffff' }
  });
  assert.equal(badHex.statusCode, 400);

  const badTheme = await app.inject({
    method: 'PATCH',
    url: '/api/admin/station/style',
    headers: adminHeaders(session),
    payload: { themeId: 'does-not-exist' }
  });
  assert.equal(badTheme.statusCode, 400);

  const custom = await app.inject({
    method: 'PATCH',
    url: '/api/admin/station/style',
    headers: adminHeaders(session),
    payload: {
      themeId: 'custom',
      accent: '#ff3366',
      background: '#101820',
      text: '#f5f7fa',
      font: 'serif',
      corners: 'square'
    }
  });
  assert.equal(custom.statusCode, 200);
  assert.equal(custom.json().style.themeId, 'custom');
  assert.equal(custom.json().theme.vars.accent, '#ff3366');
  assert.equal(custom.json().theme.vars.bg, '#101820');
  assert.equal(custom.json().theme.vars.radius, '4px');
  assert.match(custom.json().theme.vars.font, /Georgia/);
  assert.equal(custom.json().theme.scheme, 'dark');

  const publicCustom = await app.inject({ method: 'GET', url: '/api/station' });
  assert.equal(publicCustom.json().theme.id, 'custom');
  assert.equal(publicCustom.json().theme.vars.accent, '#ff3366');
  assert.equal(publicCustom.json().theme.vars.panel !== '#101820', true);
  assert.equal(publicCustom.json().theme.vars.accentInk, '#ffffff');

  const light = await app.inject({
    method: 'PATCH',
    url: '/api/admin/station/style',
    headers: adminHeaders(session),
    payload: {
      themeId: 'custom',
      accent: '#ffd400',
      background: '#ffffff',
      text: '#111111',
      font: 'modern',
      corners: 'round'
    }
  });
  assert.equal(light.statusCode, 200);
  assert.equal(light.json().theme.scheme, 'light');
  assert.equal(light.json().theme.vars.accentInk, '#15110a');
});
