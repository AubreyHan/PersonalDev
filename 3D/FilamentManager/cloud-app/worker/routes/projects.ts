import { Hono } from 'hono';
import { z } from 'zod';
import { requireUserAuth } from '../middleware/auth';
import {
  countTrashedProjects,
  deleteJob,
  detachJob,
  emptyTrash,
  getProjectDetail,
  listProjects,
  mergeProjects,
  permanentlyDeleteProject,
  restoreProject,
  softDeleteProject,
  updateJobUsageWeight,
} from '../services/projectMerge';
import type { AppEnv } from '../types';

const renameProjectSchema = z.object({
  name: z.string().trim().min(1, '项目名称不能为空').max(120, '项目名称最多 120 个字符'),
});

const mergeProjectsSchema = z.object({
  project_ids: z.array(z.number().int().positive()).min(2),
  target_name: z.string().trim().min(1, '合并后项目名称不能为空').max(120),
});

const detachJobSchema = z
  .object({
    target_project_id: z.number().int().positive().optional(),
    new_project_name: z.string().trim().min(1).max(120).optional(),
  })
  .optional()
  .default({});

const patchUsageSchema = z.object({
  used_g: z.number().min(0),
});

export const projectsRoutes = new Hono<AppEnv>();
projectsRoutes.use('*', requireUserAuth);

projectsRoutes.get('/', async (c) => {
  const projects = await listProjects(c.env.DB, { trashed: false });
  const trashCount = await countTrashedProjects(c.env.DB);
  return c.json({ projects, trash_count: trashCount });
});

projectsRoutes.get('/trash', async (c) => {
  const projects = await listProjects(c.env.DB, { trashed: true });
  return c.json({ projects });
});

projectsRoutes.delete('/trash', async (c) => {
  const result = await emptyTrash(c.env.DB);
  return c.json(result.body, result.status);
});

projectsRoutes.post('/merge', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = mergeProjectsSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid merge payload' }, 400);
  }
  const result = await mergeProjects(c.env.DB, parsed.data.project_ids, parsed.data.target_name);
  return c.json(result.body, result.status);
});

projectsRoutes.get('/:id', async (c) => {
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id) || id <= 0) {
    return c.json({ error: 'Invalid project id' }, 400);
  }
  const detail = await getProjectDetail(c.env.DB, id);
  if (!detail) {
    return c.json({ error: 'Project not found' }, 404);
  }
  return c.json({ project: detail });
});

projectsRoutes.patch('/:id', async (c) => {
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id) || id <= 0) {
    return c.json({ error: 'Invalid project id' }, 400);
  }
  const body = await c.req.json().catch(() => null);
  const parsed = renameProjectSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid name' }, 400);
  }

  const existing = await c.env.DB.prepare(
    'SELECT id FROM print_projects WHERE id = ? AND deleted_at IS NULL',
  )
    .bind(id)
    .first();
  if (!existing) {
    return c.json({ error: 'Project not found' }, 404);
  }

  const now = new Date().toISOString();
  await c.env.DB.prepare(
    'UPDATE print_projects SET name = ?, is_organized = 1, updated_at = ? WHERE id = ?',
  )
    .bind(parsed.data.name, now, id)
    .run();

  return c.json({ ok: true, id, name: parsed.data.name, is_organized: true });
});

projectsRoutes.delete('/:id', async (c) => {
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id) || id <= 0) {
    return c.json({ error: 'Invalid project id' }, 400);
  }
  const result = await softDeleteProject(c.env.DB, id);
  return c.json(result.body, result.status);
});

projectsRoutes.post('/:id/restore', async (c) => {
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id) || id <= 0) {
    return c.json({ error: 'Invalid project id' }, 400);
  }
  const result = await restoreProject(c.env.DB, id);
  return c.json(result.body, result.status);
});

projectsRoutes.delete('/:id/permanent', async (c) => {
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id) || id <= 0) {
    return c.json({ error: 'Invalid project id' }, 400);
  }
  const result = await permanentlyDeleteProject(c.env.DB, id);
  return c.json(result.body, result.status);
});

export const jobsRoutes = new Hono<AppEnv>();
jobsRoutes.use('*', requireUserAuth);

jobsRoutes.post('/:jobId/detach', async (c) => {
  const jobId = Number(c.req.param('jobId'));
  if (!Number.isInteger(jobId) || jobId <= 0) {
    return c.json({ error: 'Invalid job id' }, 400);
  }
  const body = await c.req.json().catch(() => ({}));
  const parsed = detachJobSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid detach payload' }, 400);
  }
  const result = await detachJob(c.env.DB, jobId, {
    targetProjectId: parsed.data.target_project_id,
    newProjectName: parsed.data.new_project_name,
  });
  return c.json(result.body, result.status);
});

jobsRoutes.patch('/:jobId/usages/:usageId', async (c) => {
  const jobId = Number(c.req.param('jobId'));
  const usageId = Number(c.req.param('usageId'));
  if (!Number.isInteger(jobId) || jobId <= 0 || !Number.isInteger(usageId) || usageId <= 0) {
    return c.json({ error: 'Invalid job or usage id' }, 400);
  }
  const body = await c.req.json().catch(() => null);
  const parsed = patchUsageSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid used_g value' }, 400);
  }
  const result = await updateJobUsageWeight(c.env.DB, jobId, usageId, parsed.data.used_g);
  return c.json(result.body, result.status);
});

jobsRoutes.delete('/:jobId', async (c) => {
  const jobId = Number(c.req.param('jobId'));
  if (!Number.isInteger(jobId) || jobId <= 0) {
    return c.json({ error: 'Invalid job id' }, 400);
  }
  const result = await deleteJob(c.env.DB, jobId);
  return c.json(result.body, result.status);
});
