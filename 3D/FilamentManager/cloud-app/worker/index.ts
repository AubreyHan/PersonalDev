import { Hono } from 'hono';
import { requireUserAuth } from './middleware/auth';
import { authRoutes } from './routes/auth';
import { ingestRoutes } from './routes/ingest';
import { printersRoutes } from './routes/printers';
import { spoolsRoutes } from './routes/spools';
import type { AppEnv } from './types';

export const app = new Hono<AppEnv>();

// 公开健康检查
app.get('/api/health', (c) => {
  return c.json({ ok: true, service: 'filament-manager', phase: 2 });
});

// 鉴权路由
app.route('/api/auth', authRoutes);

// 边缘采集路由（Bearer Token 鉴权）
app.route('/api/ingest', ingestRoutes);

// PWA 业务路由（Cookie JWT 鉴权）
app.route('/api/spools', spoolsRoutes);
app.route('/api/printers', printersRoutes);

// Phase 3 打印项目占位路由
app.use('/api/projects/*', requireUserAuth);
app.use('/api/projects', requireUserAuth);
app.use('/api/jobs/*', requireUserAuth);
app.get('/api/projects', (c) => c.json({ error: 'Not implemented (Phase 3)' }, 501));

export default app;
