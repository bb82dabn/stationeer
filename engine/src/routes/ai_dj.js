import { requireAdmin, positiveId } from './helpers.js';
import { AI_DJ_KINDS } from '../ai_dj.js';

export function registerAiDjRoutes(app, { aiDj }) {
  app.register(async (admin) => {
    admin.addHook('preHandler', requireAdmin);

    admin.get('/api/admin/ai-dj', async (_req, reply) => {
      reply.header('Cache-Control', 'no-store');
      return {
        ...aiDj.status(),
        kinds: AI_DJ_KINDS,
        segments: aiDj.listSegments(60)
      };
    });

    admin.patch('/api/admin/ai-dj', async (req, reply) => {
      try {
        const profile = aiDj.updateProfile(req.body || {});
        return { profile, status: aiDj.status(), segments: aiDj.listSegments(60) };
      } catch (err) {
        return reply.code(err.statusCode || 400).send({ error: err.message || 'Could not save AI DJ settings' });
      }
    });

    admin.post('/api/admin/ai-dj/render', async (req, reply) => {
      const body = req.body || {};
      const kind = String(body.kind || 'generic');
      try {
        const segment = await aiDj.renderSegment({ kind, script: body.script || null });
        return { ok: true, segment, status: aiDj.status(), segments: aiDj.listSegments(60) };
      } catch (err) {
        return reply.code(err.statusCode || 502).send({ error: err.message || 'Could not render voice segment' });
      }
    });

    admin.delete('/api/admin/ai-dj/segments/:id', async (req, reply) => {
      const id = positiveId(req.params.id);
      if (!id) return reply.code(400).send({ error: 'Invalid voice segment id' });
      try {
        await aiDj.deleteSegment(id);
        return { ok: true, status: aiDj.status(), segments: aiDj.listSegments(60) };
      } catch (err) {
        return reply.code(err.statusCode || 500).send({ error: err.message || 'Could not delete voice segment' });
      }
    });
  });
}
