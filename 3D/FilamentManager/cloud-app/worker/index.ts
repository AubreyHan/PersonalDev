import { Hono } from 'hono';
import { requireIngestAuth, requireUserAuth } from './middleware/auth';
import { authRoutes } from './routes/auth';
import type { AppEnv } from './types';

export const app = new Hono<AppEnv>();

// 公开健康检查
app.get('/api/health', (c) => {
  return c.json({ ok: true, service: 'filament-manager', phase: 1 });
});

// 鉴权路由
app.route('/api/auth', authRoutes);

// 边缘采集路由：统一强制校验 Bearer Token（具体业务逻辑在 Phase 2 / 3 实现）
const ingestPlaceholder = new Hono<AppEnv>();
ingestPlaceholder.use('*', requireIngestAuth);
ingestPlaceholder.post('/ams-snapshot', (c) => c.json({ error: 'Not implemented (Phase 2)' }, 501));
ingestPlaceholder.post('/heartbeat', (c) => c.json({ error: 'Not implemented (Phase 2)' }, 501));
ingestPlaceholder.post('/rfid-scan', (c) => c.json({ error: 'Not implemented (Phase 2)' }, 501));
ingestPlaceholder.post('/print-job', (c) => c.json({ error: 'Not implemented (Phase 3)' }, 501));
app.route('/api/ingest', ingestPlaceholder);

// PWA 业务路由：统一强制校验登录 Cookie（具体业务逻辑在 Phase 2 / 3 实现）
app.use('/api/spools/*', requireUserAuth);
app.use('/api/spools', requireUserAuth);
app.use('/api/printers/*', requireUserAuth);
app.use('/api/printers', requireUserAuth);
app.use('/api/projects/*', requireUserAuth);
app.use('/api/projects', requireUserAuth);
app.use('/api/jobs/*', requireUserAuth);

app.get('/api/spools', (c) => c.json({ error: 'Not implemented (Phase 2)' }, 501));
app.get('/api/printers', (c) => c.json({ error: 'Not implemented (Phase 2)' }, 501));
app.get('/api/projects', (c) => c.json({ error: 'Not implemented (Phase 3)' }, 501));

export default app;
