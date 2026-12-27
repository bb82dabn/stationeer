import { getSettingJson, setSetting } from '../db.js';
import { deleteSecret, getSecret, hasSecret, setSecret } from '../secrets.js';

export const LIDARR_SECRET_KEY = 'integrations.lidarr.apiKey';
const DEFAULT_SETTINGS = { url: '', enabled: false };

export function normalizeBaseUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('Lidarr URL must be a valid http:// or https:// URL');
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Lidarr URL must use http:// or https://');
  return url.href.replace(/\/+$/, '');
}

export function getLidarrSettings(db) {
  const stored = getSettingJson(db, 'integrations.lidarr', {}) || {};
  return {
    url: stored.url || '',
    enabled: stored.enabled === true,
    apiKeyConfigured: hasSecret(db, LIDARR_SECRET_KEY)
  };
}

export function saveLidarrSettings(db, config, input = {}) {
  const current = getLidarrSettings(db);
  const url = input.url !== undefined ? normalizeBaseUrl(input.url) : current.url;
  const enabled = input.enabled !== undefined ? input.enabled === true : current.enabled;
  if (enabled && !url) throw new Error('A Lidarr URL is required before enabling the connection');
  setSetting(db, 'integrations.lidarr', { url, enabled });
  if (input.clearApiKey === true) deleteSecret(db, LIDARR_SECRET_KEY);
  if (typeof input.apiKey === 'string' && input.apiKey.trim()) {
    setSecret(db, config, LIDARR_SECRET_KEY, input.apiKey.trim());
  }
  return getLidarrSettings(db);
}

export function getLidarrApiKey(db, config) {
  const stored = getSecret(db, config, LIDARR_SECRET_KEY);
  return stored ? stored.trim() : '';
}

export async function testLidarrConnection(db, config, { fetchFn = fetch, timeoutMs = 10_000 } = {}) {
  const settings = getLidarrSettings(db);
  if (!settings.url) throw new Error('Lidarr URL is not configured');
  const apiKey = getLidarrApiKey(db, config);
  if (!apiKey) throw new Error('Lidarr API key is not configured');
  let response;
  try {
    response = await fetchFn(`${settings.url}/api/v1/system/status`, {
      headers: { Accept: 'application/json', 'X-Api-Key': apiKey },
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (err) {
    if (err?.name === 'TimeoutError') throw new Error('Lidarr connection timed out');
    throw new Error('Could not connect to Lidarr');
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) throw new Error('Lidarr rejected the API key');
    throw new Error(`Lidarr returned HTTP ${response.status}`);
  }
  const body = await response.json().catch(() => ({}));
  return {
    ok: true,
    version: body.version || null,
    instanceName: body.instanceName || null,
    branch: body.branch || null
  };
}
