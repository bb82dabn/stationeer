import { getStationSettings, isSetupComplete } from '../db.js';
import { resolveStationTheme } from '../themes.js';
import { getBrandingState } from '../branding.js';

export function registerPublicRoutes(app, { db, config, scheduler, relay }) {
  app.get('/api/station', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const setupRequired = !isSetupComplete(db);
    const station = getStationSettings(db, config);
    return {
      name: station.name,
      description: station.description,
      genre: station.genre,
      publicUrl: station.publicUrl,
      theme: resolveStationTheme(station.style),
      branding: getBrandingState(db, station.style),
      streamUrl: '/stream-stable',
      stableDelaySeconds: Math.round(config.stableStreamDelayMs / 1000),
      setupRequired,
      live: !setupRequired && scheduler.getLiveState().live,
      streamReady: relay.isPrimed()
    };
  });

  app.get('/api/now-playing', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const now = Date.now();
    return {
      ...scheduler.getNowPlaying(now),
      delaySeconds: Math.round(config.stableStreamDelayMs / 1000),
      metadataLagSeconds: Math.round(config.stableMetadataLagMs / 1000),
      at: now
    };
  });
}
