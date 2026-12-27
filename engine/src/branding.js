import { createReadStream, existsSync } from 'node:fs';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { getSettingJson, setSetting } from './db.js';

export const BRANDING_ASSETS_KEY = 'station.assets';
const ASSET_LIMITS = { logo: 2 * 1024 * 1024, background: 8 * 1024 * 1024 };

export function detectImage(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return { ext: '.png', mime: 'image/png' };
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { ext: '.jpg', mime: 'image/jpeg' };
  }
  if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { ext: '.webp', mime: 'image/webp' };
  }
  if (buffer.subarray(0, 6).toString('ascii') === 'GIF87a' || buffer.subarray(0, 6).toString('ascii') === 'GIF89a') {
    return { ext: '.gif', mime: 'image/gif' };
  }
  return null;
}

export function getBrandingAssets(db) {
  const assets = getSettingJson(db, BRANDING_ASSETS_KEY, {}) || {};
  return {
    logo: assets.logo && typeof assets.logo === 'object' ? assets.logo : null,
    background: assets.background && typeof assets.background === 'object' ? assets.background : null
  };
}

export function getBrandingState(db, style = {}) {
  const assets = getBrandingAssets(db);
  const logo = assets.logo?.filename ? assets.logo : null;
  const background = assets.background?.filename ? assets.background : null;
  return {
    logoUrl: logo ? `/branding/logo?v=${logo.updatedAt || 0}` : null,
    backgroundUrl: background ? `/branding/background?v=${background.updatedAt || 0}` : null,
    backgroundMode: style.backgroundMode || 'color',
    hasLogo: Boolean(logo),
    hasBackground: Boolean(background),
    maxLogoBytes: ASSET_LIMITS.logo,
    maxBackgroundBytes: ASSET_LIMITS.background
  };
}

export async function saveBrandingAsset(db, config, asset, bytes) {
  if (!['logo', 'background'].includes(asset)) throw new Error('Unknown branding asset');
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) throw new Error('Image file is empty');
  if (bytes.length > ASSET_LIMITS[asset]) {
    throw new Error(asset === 'logo' ? 'Logo must be 2 MB or smaller' : 'Background image must be 8 MB or smaller');
  }
  const type = detectImage(bytes);
  if (!type) throw new Error('Images must be PNG, JPG, WebP, or GIF');
  await mkdir(config.brandingDir, { recursive: true, mode: 0o750 });
  const assets = getBrandingAssets(db);
  const previous = assets[asset];
  const filename = `${asset}-${randomUUID()}${type.ext}`;
  const target = join(config.brandingDir, filename);
  await writeFile(target, bytes, { mode: 0o600 });
  assets[asset] = { filename, mime: type.mime, updatedAt: Date.now() };
  setSetting(db, BRANDING_ASSETS_KEY, assets);
  if (previous?.filename) await unlink(join(config.brandingDir, previous.filename)).catch(() => {});
}

export async function removeBrandingAsset(db, config, asset) {
  if (!['logo', 'background'].includes(asset)) throw new Error('Unknown branding asset');
  const assets = getBrandingAssets(db);
  const previous = assets[asset];
  if (previous) {
    delete assets[asset];
    setSetting(db, BRANDING_ASSETS_KEY, assets);
    if (previous.filename) await unlink(join(config.brandingDir, previous.filename)).catch(() => {});
  }
}

export function coverFromMetadata(metadata) {
  const picture = metadata?.common?.picture?.[0];
  if (!picture?.data) return null;
  const bytes = Buffer.isBuffer(picture.data) ? picture.data : Buffer.from(picture.data);
  if (bytes.length === 0 || bytes.length > 5 * 1024 * 1024) return null;
  const type = detectImage(bytes);
  return type ? { bytes, ...type } : null;
}

export async function writeCoverFile(config, metadata) {
  const cover = coverFromMetadata(metadata);
  if (!cover) return null;
  await mkdir(config.coversDir, { recursive: true, mode: 0o750 });
  const filename = `cover-${randomUUID()}${cover.ext}`;
  await writeFile(join(config.coversDir, filename), cover.bytes, { mode: 0o600 });
  return { filename, mime: cover.mime };
}

export function registerBrandingPublicRoutes(app, { db, config }) {
  app.get('/branding/:asset', async (req, reply) => {
    const asset = req.params.asset;
    if (!['logo', 'background'].includes(asset)) return reply.code(404).send({ error: 'not found' });
    const stored = getBrandingAssets(db)[asset];
    if (!stored?.filename) return reply.code(404).send({ error: 'not found' });
    const file = join(config.brandingDir, stored.filename);
    if (!existsSync(file)) return reply.code(404).send({ error: 'not found' });
    reply
      .header('Cache-Control', 'public, max-age=31536000, immutable')
      .type(stored.mime || 'application/octet-stream');
    return reply.send(createReadStream(file));
  });

  app.get('/covers/:filename', async (req, reply) => {
    const filename = String(req.params.filename || '');
    if (!/^cover-[a-f0-9-]+\.(png|jpg|jpeg|webp|gif)$/i.test(filename)) {
      return reply.code(404).send({ error: 'not found' });
    }
    const file = join(config.coversDir, filename);
    if (!existsSync(file)) return reply.code(404).send({ error: 'not found' });
    const mime = filename.endsWith('.png') ? 'image/png'
      : filename.endsWith('.webp') ? 'image/webp'
        : filename.endsWith('.gif') ? 'image/gif'
          : 'image/jpeg';
    reply.header('Cache-Control', 'public, max-age=31536000, immutable').type(mime);
    return reply.send(createReadStream(file));
  });
}
