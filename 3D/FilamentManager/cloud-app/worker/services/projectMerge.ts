import { round2 } from './amsSync';
import { resolveOfficialColorName } from './bambuColors';
import { cleanProjectName } from './jobIngest';
import { reconcileSpoolRunout } from './spoolReconcile';

export const TRASH_RETENTION_DAYS = 7;
const TRASH_RETENTION_MS = TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000;

interface ProjectRow {
  id: number;
  name: string;
  cover_thumbnail: string | null;
  is_organized: number;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
}

interface JobJoinRow {
  id: number;
  project_id: number;
  printer_id: string;
  printer_name: string;
  dedup_key: string;
  plate_name: string;
  gcode_file: string;
  status: string;
  progress_pct: number;
  duration_sec: number;
  usage_source: string;
  thumbnail: string | null;
  started_at: string | null;
  finished_at: string;
  created_at: string;
}

interface UsageJoinRow {
  id: number;
  job_id: number;
  project_id: number;
  printer_id: string;
  spool_id: number | null;
  spool_code: string | null;
  spool_color_name: string | null;
  ams_id: string;
  ams_name: string | null;
  slot_id: string;
  material_snapshot: string;
  color_hex_snapshot: string;
  planned_g: number;
  used_g: number;
}

export interface MaterialSummaryItem {
  spool_id: number | null;
  spool_code: string | null;
  material: string;
  color_name: string;
  color_hex: string;
  used_g: number;
}

export function computeTrashExpiresAt(deletedAt: string | null): string | null {
  if (!deletedAt) return null;
  const ts = Date.parse(deletedAt);
  if (Number.isNaN(ts)) return null;
  return new Date(ts + TRASH_RETENTION_MS).toISOString();
}

async function hardDeleteProjectIds(db: D1Database, ids: number[]): Promise<number> {
  if (ids.length === 0) return 0;
  const placeholders = ids.map(() => '?').join(', ');
  await db.batch([
    db
      .prepare(
        `DELETE FROM print_job_usages
         WHERE job_id IN (SELECT id FROM print_jobs WHERE project_id IN (${placeholders}))`,
      )
      .bind(...ids),
    db.prepare(`DELETE FROM print_jobs WHERE project_id IN (${placeholders})`).bind(...ids),
    db.prepare(`DELETE FROM print_projects WHERE id IN (${placeholders})`).bind(...ids),
  ]);
  return ids.length;
}

/**
 * 清理回收站中已超过 7 天保留期的打印项目（绝不回补耗材余量）。
 * 同时由每日 Cron Trigger 与访问项目/回收站接口时惰性触发，双重兜底。
 */
export async function purgeExpiredTrashedProjects(
  db: D1Database,
  nowDate = new Date(),
): Promise<number> {
  const cutoffIso = new Date(nowDate.getTime() - TRASH_RETENTION_MS).toISOString();
  const expired = await db
    .prepare('SELECT id FROM print_projects WHERE deleted_at IS NOT NULL AND deleted_at <= ?')
    .bind(cutoffIso)
    .all<{ id: number }>();
  if (expired.results.length === 0) return 0;
  return hardDeleteProjectIds(
    db,
    expired.results.map((row) => row.id),
  );
}

export async function countTrashedProjects(db: D1Database): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) AS cnt FROM print_projects WHERE deleted_at IS NOT NULL')
    .first<{ cnt: number }>();
  return Number(row?.cnt ?? 0);
}

function resolveUsageColorName(u: UsageJoinRow): string {
  return (
    (u.spool_color_name || '').trim() ||
    resolveOfficialColorName({
      subBrand: u.material_snapshot,
      material: u.material_snapshot,
      colorHex: u.color_hex_snapshot,
    })
  );
}

function aggregateMaterialSummary(usages: UsageJoinRow[]): MaterialSummaryItem[] {
  const map = new Map<string, MaterialSummaryItem>();
  for (const u of usages) {
    const key =
      u.spool_id !== null
        ? `spool:${u.spool_id}`
        : `raw:${u.material_snapshot.toLowerCase()}::${u.color_hex_snapshot.toUpperCase()}`;
    const existing = map.get(key);
    if (existing) {
      existing.used_g = round2(existing.used_g + u.used_g);
      if (!existing.color_name) {
        existing.color_name = resolveUsageColorName(u);
      }
    } else {
      map.set(key, {
        spool_id: u.spool_id,
        spool_code: u.spool_code,
        material: u.material_snapshot,
        color_name: resolveUsageColorName(u),
        color_hex: u.color_hex_snapshot,
        used_g: round2(u.used_g),
      });
    }
  }
  return Array.from(map.values()).sort((a, b) => b.used_g - a.used_g);
}

export async function refreshProjectCover(db: D1Database, projectId: number): Promise<string | null> {
  const firstThumb = await db
    .prepare(
      `SELECT thumbnail FROM print_jobs
       WHERE project_id = ? AND thumbnail IS NOT NULL AND thumbnail != ''
       ORDER BY finished_at ASC, id ASC
       LIMIT 1`,
    )
    .bind(projectId)
    .first<{ thumbnail: string }>();

  const nextCover = firstThumb?.thumbnail ?? null;
  await db
    .prepare('UPDATE print_projects SET cover_thumbnail = ?, updated_at = ? WHERE id = ?')
    .bind(nextCover, new Date().toISOString(), projectId)
    .run();
  return nextCover;
}

export async function listProjects(db: D1Database, options?: { trashed?: boolean }) {
  await purgeExpiredTrashedProjects(db);
  const trashed = Boolean(options?.trashed);
  const deletedFilter = trashed ? 'IS NOT NULL' : 'IS NULL';

  const [projectsRes, jobsRes, usagesRes] = await Promise.all([
    db
      .prepare(
        `SELECT * FROM print_projects
         WHERE deleted_at ${deletedFilter}
         ORDER BY ${trashed ? 'deleted_at DESC, id DESC' : 'updated_at DESC, id DESC'}`,
      )
      .all<ProjectRow>(),
    db
      .prepare(
        `SELECT j.*, p.name AS printer_name
         FROM print_jobs j
         JOIN print_projects pr ON pr.id = j.project_id
         JOIN printers p ON p.id = j.printer_id
         WHERE pr.deleted_at ${deletedFilter}
         ORDER BY j.finished_at DESC, j.id DESC`,
      )
      .all<JobJoinRow>(),
    db
      .prepare(
        `SELECT u.id, u.job_id, j.project_id, j.printer_id, u.spool_id, sp.spool_code,
                sp.color_name AS spool_color_name,
                u.ams_id, au.name AS ams_name, u.slot_id,
                u.material_snapshot, u.color_hex_snapshot, u.planned_g, u.used_g
         FROM print_job_usages u
         JOIN print_jobs j ON j.id = u.job_id
         JOIN print_projects pr ON pr.id = j.project_id
         LEFT JOIN spools sp ON sp.id = u.spool_id
         LEFT JOIN ams_units au ON au.printer_id = j.printer_id AND au.ams_id = u.ams_id
         WHERE pr.deleted_at ${deletedFilter}`,
      )
      .all<UsageJoinRow>(),
  ]);

  const jobsByProject = new Map<number, JobJoinRow[]>();
  for (const j of jobsRes.results) {
    const arr = jobsByProject.get(j.project_id) ?? [];
    arr.push(j);
    jobsByProject.set(j.project_id, arr);
  }

  const usagesByProject = new Map<number, UsageJoinRow[]>();
  for (const u of usagesRes.results) {
    const arr = usagesByProject.get(u.project_id) ?? [];
    arr.push(u);
    usagesByProject.set(u.project_id, arr);
  }

  const projects = projectsRes.results.map((proj) => {
    const jobs = jobsByProject.get(proj.id) ?? [];
    const usages = usagesByProject.get(proj.id) ?? [];
    const finishedCount = jobs.filter((j) => j.status === 'finished').length;
    const failedCount = jobs.length - finishedCount;
    const totalUsedG = round2(usages.reduce((sum, u) => sum + u.used_g, 0));
    const totalDurationSec = jobs.reduce((sum, j) => sum + j.duration_sec, 0);
    const lastPrintedAt = jobs[0]?.finished_at ?? proj.updated_at;
    const printerNames = Array.from(new Set(jobs.map((j) => j.printer_name)));

    return {
      id: proj.id,
      name: proj.name,
      cover_thumbnail: proj.cover_thumbnail,
      is_organized: proj.is_organized === 1,
      job_count: jobs.length,
      finished_count: finishedCount,
      failed_count: failedCount,
      total_used_g: totalUsedG,
      total_duration_sec: totalDurationSec,
      last_printed_at: lastPrintedAt,
      printer_names: printerNames,
      material_summary: aggregateMaterialSummary(usages),
      deleted_at: proj.deleted_at,
      expires_at: computeTrashExpiresAt(proj.deleted_at),
      created_at: proj.created_at,
      updated_at: proj.updated_at,
    };
  });

  if (trashed) {
    projects.sort(
      (a, b) => (b.deleted_at ?? '').localeCompare(a.deleted_at ?? '') || b.id - a.id,
    );
  } else {
    projects.sort((a, b) => b.last_printed_at.localeCompare(a.last_printed_at) || b.id - a.id);
  }
  return projects;
}

export async function getProjectDetail(db: D1Database, projectId: number) {
  await purgeExpiredTrashedProjects(db);
  const proj = await db
    .prepare('SELECT * FROM print_projects WHERE id = ?')
    .bind(projectId)
    .first<ProjectRow>();
  if (!proj) return null;

  const [jobsRes, usagesRes] = await Promise.all([
    db
      .prepare(
        `SELECT j.*, p.name AS printer_name
         FROM print_jobs j
         JOIN printers p ON p.id = j.printer_id
         WHERE j.project_id = ?
         ORDER BY j.finished_at ASC, j.id ASC`,
      )
      .bind(projectId)
      .all<JobJoinRow>(),
    db
      .prepare(
        `SELECT u.id, u.job_id, j.project_id, j.printer_id, u.spool_id, sp.spool_code,
                sp.color_name AS spool_color_name,
                u.ams_id, au.name AS ams_name, u.slot_id,
                u.material_snapshot, u.color_hex_snapshot, u.planned_g, u.used_g
         FROM print_job_usages u
         JOIN print_jobs j ON j.id = u.job_id
         LEFT JOIN spools sp ON sp.id = u.spool_id
         LEFT JOIN ams_units au ON au.printer_id = j.printer_id AND au.ams_id = u.ams_id
         WHERE j.project_id = ?
         ORDER BY u.id ASC`,
      )
      .bind(projectId)
      .all<UsageJoinRow>(),
  ]);

  const usagesByJob = new Map<number, UsageJoinRow[]>();
  for (const u of usagesRes.results) {
    const arr = usagesByJob.get(u.job_id) ?? [];
    arr.push(u);
    usagesByJob.set(u.job_id, arr);
  }

  const jobs = jobsRes.results.map((j) => {
    const jobUsages = (usagesByJob.get(j.id) ?? []).map((u) => ({
      id: u.id,
      job_id: u.job_id,
      spool_id: u.spool_id,
      spool_code: u.spool_code,
      ams_id: u.ams_id,
      ams_name: u.ams_name ?? (u.ams_id || '无'),
      slot_id: u.slot_id || '无',
      material: u.material_snapshot,
      color_name: resolveUsageColorName(u),
      color_hex: u.color_hex_snapshot,
      planned_g: u.planned_g,
      used_g: u.used_g,
    }));
    return {
      id: j.id,
      project_id: j.project_id,
      printer_id: j.printer_id,
      printer_name: j.printer_name,
      plate_name: j.plate_name,
      gcode_file: j.gcode_file,
      status: j.status,
      progress_pct: j.progress_pct,
      duration_sec: j.duration_sec,
      usage_source: j.usage_source,
      thumbnail: j.thumbnail,
      started_at: j.started_at,
      finished_at: j.finished_at,
      total_used_g: round2(jobUsages.reduce((sum, u) => sum + u.used_g, 0)),
      usages: jobUsages,
    };
  });

  const finishedCount = jobs.filter((j) => j.status === 'finished').length;
  return {
    id: proj.id,
    name: proj.name,
    cover_thumbnail: proj.cover_thumbnail,
    is_organized: proj.is_organized === 1,
    job_count: jobs.length,
    finished_count: finishedCount,
    failed_count: jobs.length - finishedCount,
    total_used_g: round2(usagesRes.results.reduce((sum, u) => sum + u.used_g, 0)),
    total_duration_sec: jobs.reduce((sum, j) => sum + j.duration_sec, 0),
    material_summary: aggregateMaterialSummary(usagesRes.results),
    jobs,
    deleted_at: proj.deleted_at,
    expires_at: computeTrashExpiresAt(proj.deleted_at),
    created_at: proj.created_at,
    updated_at: proj.updated_at,
  };
}

export async function softDeleteProject(db: D1Database, projectId: number) {
  const proj = await db
    .prepare('SELECT id, deleted_at FROM print_projects WHERE id = ?')
    .bind(projectId)
    .first<{ id: number; deleted_at: string | null }>();
  if (!proj) {
    return { status: 404 as const, body: { error: 'Project not found' } };
  }
  if (proj.deleted_at) {
    return {
      status: 200 as const,
      body: {
        ok: true,
        id: proj.id,
        deleted_at: proj.deleted_at,
        expires_at: computeTrashExpiresAt(proj.deleted_at),
      },
    };
  }

  const now = new Date().toISOString();
  await db
    .prepare('UPDATE print_projects SET deleted_at = ?, updated_at = ? WHERE id = ?')
    .bind(now, now, projectId)
    .run();

  return {
    status: 200 as const,
    body: {
      ok: true,
      id: projectId,
      deleted_at: now,
      expires_at: computeTrashExpiresAt(now),
    },
  };
}

export async function restoreProject(db: D1Database, projectId: number) {
  await purgeExpiredTrashedProjects(db);
  const proj = await db
    .prepare('SELECT id, deleted_at FROM print_projects WHERE id = ?')
    .bind(projectId)
    .first<{ id: number; deleted_at: string | null }>();
  if (!proj) {
    return { status: 404 as const, body: { error: 'Project not found or already expired' } };
  }

  const now = new Date().toISOString();
  await db
    .prepare('UPDATE print_projects SET deleted_at = NULL, updated_at = ? WHERE id = ?')
    .bind(now, projectId)
    .run();

  return { status: 200 as const, body: { ok: true, id: projectId } };
}

export async function permanentlyDeleteProject(db: D1Database, projectId: number) {
  const proj = await db
    .prepare('SELECT id, deleted_at FROM print_projects WHERE id = ?')
    .bind(projectId)
    .first<{ id: number; deleted_at: string | null }>();
  if (!proj) {
    return { status: 404 as const, body: { error: 'Project not found' } };
  }
  if (!proj.deleted_at) {
    return {
      status: 400 as const,
      body: { error: 'Project must be moved to recycle bin before permanent deletion' },
    };
  }

  await hardDeleteProjectIds(db, [projectId]);
  return { status: 200 as const, body: { ok: true, id: projectId } };
}

export async function emptyTrash(db: D1Database) {
  const rows = await db
    .prepare('SELECT id FROM print_projects WHERE deleted_at IS NOT NULL')
    .all<{ id: number }>();
  const deletedCount = await hardDeleteProjectIds(
    db,
    rows.results.map((r) => r.id),
  );
  return { status: 200 as const, body: { ok: true, deleted_count: deletedCount } };
}

export async function mergeProjects(db: D1Database, projectIds: number[], targetName: string) {
  const uniqueIds = Array.from(new Set(projectIds));
  if (uniqueIds.length < 2) {
    return { status: 400 as const, body: { error: 'At least 2 distinct projects are required to merge' } };
  }

  const placeholders = uniqueIds.map(() => '?').join(', ');
  const existing = await db
    .prepare(`SELECT id FROM print_projects WHERE id IN (${placeholders}) AND deleted_at IS NULL`)
    .bind(...uniqueIds)
    .all<{ id: number }>();

  if (existing.results.length !== uniqueIds.length) {
    return { status: 404 as const, body: { error: 'One or more projects not found' } };
  }

  const targetProjectId = uniqueIds[0];
  const sourceIds = uniqueIds.slice(1);
  const now = new Date().toISOString();

  const stmts: D1PreparedStatement[] = [
    db
      .prepare('UPDATE print_projects SET name = ?, is_organized = 1, updated_at = ? WHERE id = ?')
      .bind(targetName, now, targetProjectId),
  ];

  for (const srcId of sourceIds) {
    stmts.push(
      db
        .prepare('UPDATE print_jobs SET project_id = ? WHERE project_id = ?')
        .bind(targetProjectId, srcId),
      db.prepare('DELETE FROM print_projects WHERE id = ?').bind(srcId),
    );
  }

  await db.batch(stmts);
  await refreshProjectCover(db, targetProjectId);

  return { status: 200 as const, body: { ok: true, project_id: targetProjectId } };
}

export async function detachJob(
  db: D1Database,
  jobId: number,
  options: { targetProjectId?: number; newProjectName?: string },
) {
  const job = await db
    .prepare(
      `SELECT j.id, j.project_id, j.plate_name, j.gcode_file, j.thumbnail, p.deleted_at
       FROM print_jobs j
       JOIN print_projects p ON p.id = j.project_id
       WHERE j.id = ?`,
    )
    .bind(jobId)
    .first<{
      id: number;
      project_id: number;
      plate_name: string;
      gcode_file: string;
      thumbnail: string | null;
      deleted_at: string | null;
    }>();

  if (!job || job.deleted_at) {
    return { status: 404 as const, body: { error: 'Print job not found' } };
  }

  const oldProjectId = job.project_id;
  const siblingCountRow = await db
    .prepare('SELECT COUNT(*) AS cnt FROM print_jobs WHERE project_id = ?')
    .bind(oldProjectId)
    .first<{ cnt: number }>();
  const siblingCount = Number(siblingCountRow?.cnt ?? 0);

  const now = new Date().toISOString();
  let newProjectId: number;

  if (options.targetProjectId !== undefined) {
    if (options.targetProjectId === oldProjectId) {
      return { status: 400 as const, body: { error: 'Job is already in target project' } };
    }
    const targetExists = await db
      .prepare('SELECT id FROM print_projects WHERE id = ? AND deleted_at IS NULL')
      .bind(options.targetProjectId)
      .first();
    if (!targetExists) {
      return { status: 404 as const, body: { error: 'Target project not found' } };
    }
    newProjectId = options.targetProjectId;
    await db.batch([
      db.prepare('UPDATE print_jobs SET project_id = ? WHERE id = ?').bind(newProjectId, jobId),
      db
        .prepare('UPDATE print_projects SET is_organized = 1, updated_at = ? WHERE id = ?')
        .bind(now, newProjectId),
    ]);
  } else {
    if (siblingCount <= 1) {
      return {
        status: 400 as const,
        body: { error: 'Cannot detach the only job of a project into a new project' },
      };
    }
    const customName = options.newProjectName?.trim();
    const projName = customName || cleanProjectName(job.plate_name, job.gcode_file);
    const isOrganized = customName ? 1 : 0;
    const createdProj = await db
      .prepare(
        `INSERT INTO print_projects (name, cover_thumbnail, is_organized, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .bind(projName, job.thumbnail ?? null, isOrganized, now, now)
      .run();
    newProjectId = Number(createdProj.meta.last_row_id);
    await db
      .prepare('UPDATE print_jobs SET project_id = ? WHERE id = ?')
      .bind(newProjectId, jobId)
      .run();
  }

  // 若原项目已空则删除，否则刷新封面图
  const remainingOld = await db
    .prepare('SELECT COUNT(*) AS cnt FROM print_jobs WHERE project_id = ?')
    .bind(oldProjectId)
    .first<{ cnt: number }>();
  if (Number(remainingOld?.cnt ?? 0) === 0) {
    await db.prepare('DELETE FROM print_projects WHERE id = ?').bind(oldProjectId).run();
  } else {
    await refreshProjectCover(db, oldProjectId);
  }
  await refreshProjectCover(db, newProjectId);

  return { status: 200 as const, body: { ok: true, new_project_id: newProjectId } };
}

export async function updateJobUsageWeight(
  db: D1Database,
  jobId: number,
  usageId: number,
  newUsedG: number,
) {
  const usage = await db
    .prepare('SELECT id, job_id, spool_id, used_g FROM print_job_usages WHERE id = ? AND job_id = ?')
    .bind(usageId, jobId)
    .first<{ id: number; job_id: number; spool_id: number | null; used_g: number }>();

  if (!usage) {
    return { status: 404 as const, body: { error: 'Usage record not found' } };
  }

  const normalizedNew = round2(newUsedG);
  const diff = round2(normalizedNew - usage.used_g);
  const now = new Date().toISOString();
  const stmts: D1PreparedStatement[] = [
    db.prepare('UPDATE print_job_usages SET used_g = ? WHERE id = ?').bind(normalizedNew, usageId),
  ];

  let spoolRemainingG: number | null = null;
  let shouldReconcileEmptySpool = false;
  if (usage.spool_id !== null && diff !== 0) {
    const spool = await db
      .prepare('SELECT remaining_weight_g, status, runout_confirmed FROM spools WHERE id = ?')
      .bind(usage.spool_id)
      .first<{ remaining_weight_g: number; status: string; runout_confirmed: number }>();
    if (spool) {
      // diff > 0 表示消耗增多 -> 扣减余量（允许扣为负数）；diff < 0 表示消耗调小 -> 回补余量
      spoolRemainingG = round2(spool.remaining_weight_g - diff);
      const actualDelta = round2(spoolRemainingG - spool.remaining_weight_g);
      stmts.push(
        db
          .prepare('UPDATE spools SET remaining_weight_g = ?, updated_at = ? WHERE id = ?')
          .bind(spoolRemainingG, now, usage.spool_id),
        db
          .prepare(
            `INSERT INTO spool_weight_logs (spool_id, delta_g, after_weight_g, reason, ref_job_id, created_at)
             VALUES (?, ?, ?, 'job_edit', ?, ?)`,
          )
          .bind(usage.spool_id, actualDelta, spoolRemainingG, jobId, now),
      );
      if (spool.status === 'empty' && spool.runout_confirmed === 1) {
        shouldReconcileEmptySpool = true;
      }
    }
  }

  await db.batch(stmts);
  if (shouldReconcileEmptySpool && usage.spool_id !== null) {
    await reconcileSpoolRunout(db, usage.spool_id, { markEmpty: true, force: true });
    spoolRemainingG = 0;
  }
  const updatedUsage = await db
    .prepare('SELECT * FROM print_job_usages WHERE id = ?')
    .bind(usageId)
    .first();

  return {
    status: 200 as const,
    body: {
      ok: true,
      usage: updatedUsage,
      spool_remaining_g: spoolRemainingG,
    },
  };
}

/**
 * 删除单盘打印记录（绝不退回耗材库存余量）。
 * - 若该分盘为所属项目的唯一记录：直接将整个项目移入回收站（保留分盘数据，以便 7 天内随时恢复）；
 * - 若所属项目还有其他分盘：仅移除该分盘并刷新项目封面图。
 */
export async function deleteJob(db: D1Database, jobId: number) {
  const job = await db
    .prepare(
      `SELECT j.id, j.project_id, p.deleted_at
       FROM print_jobs j
       JOIN print_projects p ON p.id = j.project_id
       WHERE j.id = ?`,
    )
    .bind(jobId)
    .first<{ id: number; project_id: number; deleted_at: string | null }>();
  if (!job || job.deleted_at) {
    return { status: 404 as const, body: { error: 'Print job not found' } };
  }

  const siblingRow = await db
    .prepare('SELECT COUNT(*) AS cnt FROM print_jobs WHERE project_id = ?')
    .bind(job.project_id)
    .first<{ cnt: number }>();
  const siblingCount = Number(siblingRow?.cnt ?? 0);

  if (siblingCount <= 1) {
    const now = new Date().toISOString();
    await db
      .prepare('UPDATE print_projects SET deleted_at = ?, updated_at = ? WHERE id = ?')
      .bind(now, now, job.project_id)
      .run();
    return {
      status: 200 as const,
      body: {
        ok: true,
        project_deleted: true,
        moved_to_trash: true,
      },
    };
  }

  await db.batch([
    db.prepare('DELETE FROM print_job_usages WHERE job_id = ?').bind(jobId),
    db.prepare('DELETE FROM print_jobs WHERE id = ?').bind(jobId),
  ]);
  await refreshProjectCover(db, job.project_id);

  return {
    status: 200 as const,
    body: {
      ok: true,
      project_deleted: false,
      moved_to_trash: false,
    },
  };
}
