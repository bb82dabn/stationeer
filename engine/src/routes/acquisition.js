import { requireAdmin, positiveId } from './helpers.js';
import { getLidarrSettings, saveLidarrSettings, testLidarrConnection } from '../integrations/lidarr.js';

export function registerAcquisitionRoutes(app, { db, config, importer }) {
  app.register(async (admin) => {
    admin.addHook('preHandler', requireAdmin);

    admin.get('/api/admin/integrations', async (_req, reply) => {
      reply.header('Cache-Control', 'no-store');
      return {
        lidarr: getLidarrSettings(db),
        import: importer.getSettings()
      };
    });

    admin.patch('/api/admin/integrations/lidarr', async (req, reply) => {
      try {
        const lidarr = saveLidarrSettings(db, config, req.body || {});
        return { lidarr };
      } catch (err) {
        return reply.code(400).send({ error: err.message || 'Could not save Lidarr settings' });
      }
    });

    admin.post('/api/admin/integrations/lidarr/test', async (_req, reply) => {
      try {
        const result = await testLidarrConnection(db, config);
        return result;
      } catch (err) {
        return reply.code(err.message?.includes('not configured') ? 400 : 502).send({ error: err.message || 'Lidarr connection failed' });
      }
    });

    admin.patch('/api/admin/integrations/import', async (req, reply) => {
      return { import: importer.updateSettings(req.body || {}) };
    });

    admin.get('/api/admin/imports', async (req, reply) => {
      reply.header('Cache-Control', 'no-store');
      const status = req.query?.status ? String(req.query.status) : null;
      const limit = Number(req.query?.limit) || 100;
      return { ...importer.list({ status, limit }), import: importer.getSettings() };
    });

    admin.post('/api/admin/imports/scan', async (_req, reply) => {
      const result = await importer.scanOnce();
      return { result, imports: importer.list({ limit: 100 }), import: importer.getSettings() };
    });

    admin.post('/api/admin/imports/:id/approve', async (req, reply) => {
      const id = positiveId(req.params.id);
      if (!id) return reply.code(400).send({ error: 'Invalid import id' });
      try {
        const track = await importer.approveImport(id);
        return {
          ok: true,
          track: {
            id: track.id,
            title: track.title,
            artist: track.artist,
            durationSeconds: track.duration_seconds,
            sourceType: track.source_type
          }
        };
      } catch (err) {
        return reply.code(err.statusCode || 500).send({ error: err.message || 'Could not approve import' });
      }
    });

    admin.post('/api/admin/imports/:id/reject', async (req, reply) => {
      const id = positiveId(req.params.id);
      if (!id) return reply.code(400).send({ error: 'Invalid import id' });
      try {
        const row = importer.rejectImport(id);
        return { ok: true, import: { id: row.id, status: row.status } };
      } catch (err) {
        return reply.code(err.statusCode || 500).send({ error: err.message || 'Could not reject import' });
      }
    });
  });
}
