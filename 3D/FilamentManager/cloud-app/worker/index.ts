import { Hono } from 'hono';
import { authRoutes } from './routes/auth';
import { ingestRoutes } from './routes/ingest';
import { printersRoutes } from './routes/printers';
import { jobsRoutes, projectsRoutes } from './routes/projects';
import { spoolsRoutes } from './routes/spools';
import { refreshBambuCatalogCache } from './services/bambuCatalog';
import { purgeExpiredTrashedProjects } from './services/projectMerge';
import type { AppEnv, Env } from './types';

export const app = new Hono<AppEnv>();

// 公开健康检查
app.get('/api/health', (c) => {
  return c.json({ ok: true, service: 'filament-manager', phase: 4 });
});

// 鉴权路由
app.route('/api/auth', authRoutes);

// 边缘采集路由（Bearer Token 鉴权）
app.route('/api/ingest', ingestRoutes);

// PWA 业务路由（Cookie JWT 鉴权）
app.route('/api/spools', spoolsRoutes);
app.route('/api/printers', printersRoutes);
app.route('/api/projects', projectsRoutes);
app.route('/api/jobs', jobsRoutes);

// 其余非 /api/* 路由交由 Cloudflare Workers Static Assets 托管 PWA
app.all('*', async (c) => {
  if (c.env.ASSETS) {
    return c.env.ASSETS.fetch(c.req.raw);
  }
  return c.json({ error: 'Not Found' }, 404);
});

export default {
  fetch: app.fetch,
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(Promise.all([purgeExpiredTrashedProjects(env.DB), refreshBambuCatalogCache(env.DB)]));
  },
};
