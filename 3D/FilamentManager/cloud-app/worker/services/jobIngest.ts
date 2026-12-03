import { normalizeColorHex, normalizeTrayUuid, round2, upsertPrinterRecord } from './amsSync';
import { reconcileSpoolRunout } from './spoolReconcile';
import type { PrintJobStatus, UsageSource } from '../types';

export interface PrintJobUsageInput {
  ams_id?: string;
  slot_id?: string;
  tray_uuid?: string | null;
  material: string;
  color_hex?: string | null;
  planned_g: number;
  used_g?: number;
  already_deducted?: boolean;
  runout_dedup_key?: string | null;
}

export interface PrintJobPayload {
  printer_serial: string;
  printer_name?: string;
  printer_model?: string;
  dedup_key: string;
  plate_name: string;
  gcode_file?: string;
  status: PrintJobStatus;
  progress_pct: number;
  duration_sec: number;
  usage_source: UsageSource;
  thumbnail?: string | null;
  started_at?: string | null;
  finished_at: string;
  usages: PrintJobUsageInput[];
}

export function cleanProjectName(plateName: string, gcodeFile?: string): string {
  const raw = (plateName || gcodeFile || '').trim();
  const base = raw.split('/').pop()?.split('\\').pop() ?? raw;
  const cleaned = base
    .replace(/\.gcode\.3mf$/i, '')
    .replace(/\.3mf$/i, '')
    .replace(/\.gcode$/i, '')
    .trim();
  return cleaned || '未命名打印项目';
}

export async function ingestPrintJob(db: D1Database, payload: PrintJobPayload) {
  const now = new Date().toISOString();
  const { printerId } = await upsertPrinterRecord(db, {
    serial: payload.printer_serial,
    name: payload.printer_name,
    model: payload.printer_model,
    gcode_state: payload.status === 'finished' ? 'FINISH' : 'FAILED',
    now,
  });

  // 严格幂等校验：dedup_key 已存在直接返回，不重复建项目也不重复扣减余量
  const existingJob = await db
    .prepare('SELECT id, project_id FROM print_jobs WHERE dedup_key = ?')
    .bind(payload.dedup_key)
    .first<{ id: number; project_id: number }>();

  if (existingJob) {
    return {
      status: 200 as const,
      body: {
        ok: true,
        deduplicated: true,
        project_id: existingJob.project_id,
        job_id: existingJob.id,
      },
    };
  }

  // 解析每条用量对应的 spool_id 及实际消耗克数
  const resolvedUsages: Array<{
    spool_id: number | null;
    ams_id: string;
    slot_id: string;
    material_snapshot: string;
    color_hex_snapshot: string;
    planned_g: number;
    used_g: number;
    already_deducted: boolean;
    runout_dedup_key: string | null;
  }> = [];

  for (const u of payload.usages) {
    const trayUuid = normalizeTrayUuid(u.tray_uuid);
    const amsId = (u.ams_id ?? '').trim();
    const slotId = (u.slot_id ?? '').trim();
    let spoolId: number | null = null;

    if (trayUuid) {
      const byUuid = await db
        .prepare('SELECT id FROM spools WHERE tray_uuid = ?')
        .bind(trayUuid)
        .first<{ id: number }>();
      if (byUuid) {
        spoolId = byUuid.id;
      }
    }

    if (spoolId === null && amsId && slotId) {
      const bySlot = await db
        .prepare(
          `SELECT spool_id FROM ams_slots
           WHERE printer_id = ? AND ams_id = ? AND slot_id = ? AND spool_id IS NOT NULL`,
        )
        .bind(printerId, amsId, slotId)
        .first<{ spool_id: number }>();
      if (bySlot) {
        spoolId = bySlot.spool_id;
      }
    }

    const plannedG = round2(Math.max(0, u.planned_g));
    let usedG: number;
    if (typeof u.used_g === 'number' && u.used_g >= 0) {
      usedG = round2(u.used_g);
    } else if (payload.status === 'finished') {
      usedG = plannedG;
    } else {
      const pct = Math.min(100, Math.max(0, payload.progress_pct));
      usedG = round2((plannedG * pct) / 100);
    }

    resolvedUsages.push({
      spool_id: spoolId,
      ams_id: amsId,
      slot_id: slotId,
      material_snapshot: u.material.trim() || 'Unknown',
      color_hex_snapshot: normalizeColorHex(u.color_hex),
      planned_g: plannedG,
      used_g: usedG,
      already_deducted: Boolean(u.already_deducted),
      runout_dedup_key: u.runout_dedup_key?.trim() || null,
    });
  }

  // 创建默认打印项目与打印记录
  const projectName = cleanProjectName(payload.plate_name, payload.gcode_file);
  const thumbnail = payload.thumbnail?.trim() ? payload.thumbnail.trim() : null;

  const projectInsert = await db
    .prepare(
      `INSERT INTO print_projects (name, cover_thumbnail, created_at, updated_at)
       VALUES (?, ?, ?, ?)`,
    )
    .bind(projectName, thumbnail, now, now)
    .run();
  const projectId = Number(projectInsert.meta.last_row_id);

  const jobInsert = await db
    .prepare(
      `INSERT INTO print_jobs (
        project_id, printer_id, dedup_key, plate_name, gcode_file,
        status, progress_pct, duration_sec, usage_source,
        thumbnail, started_at, finished_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      projectId,
      printerId,
      payload.dedup_key,
      payload.plate_name,
      payload.gcode_file ?? '',
      payload.status,
      Math.min(100, Math.max(0, Math.round(payload.progress_pct))),
      Math.max(0, Math.round(payload.duration_sec)),
      payload.usage_source,
      thumbnail,
      payload.started_at ?? null,
      payload.finished_at,
      now,
    )
    .run();
  const jobId = Number(jobInsert.meta.last_row_id);

  // 按 spool_id 合并同一盘内的多次扣减，防止并发覆盖
  const deductBySpool = new Map<number, number>();
  const batchStmts: D1PreparedStatement[] = [];

  for (const u of resolvedUsages) {
    batchStmts.push(
      db
        .prepare(
          `INSERT INTO print_job_usages (
            job_id, spool_id, ams_id, slot_id,
            material_snapshot, color_hex_snapshot,
            planned_g, used_g, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          jobId,
          u.spool_id,
          u.ams_id,
          u.slot_id,
          u.material_snapshot,
          u.color_hex_snapshot,
          u.planned_g,
          u.used_g,
          now,
        ),
    );
    if (u.already_deducted) {
      // 换盘当下已通过 /filament-runout 预结算入账：仅回填 ref_job_id 关联，绝不重复扣减余量
      if (u.runout_dedup_key) {
        batchStmts.push(
          db
            .prepare(
              `UPDATE spool_weight_logs
               SET ref_job_id = COALESCE(ref_job_id, ?)
               WHERE runout_dedup_key = ?`,
            )
            .bind(jobId, u.runout_dedup_key),
        );
      }
    } else if (u.spool_id !== null && u.used_g > 0) {
      deductBySpool.set(u.spool_id, round2((deductBySpool.get(u.spool_id) ?? 0) + u.used_g));
    }
  }

  const emptySpoolsToReconcile: number[] = [];

  for (const [spoolId, totalUsedG] of deductBySpool.entries()) {
    const spool = await db
      .prepare('SELECT remaining_weight_g, status, runout_confirmed FROM spools WHERE id = ?')
      .bind(spoolId)
      .first<{ remaining_weight_g: number; status: string; runout_confirmed: number }>();
    if (!spool) continue;

    // 允许余量扣减至负数（记录超额使用量），待耗材真正用完时再统一回溯纠偏
    const afterWeight = round2(spool.remaining_weight_g - totalUsedG);
    const actualDelta = round2(afterWeight - spool.remaining_weight_g);
    batchStmts.push(
      db
        .prepare('UPDATE spools SET remaining_weight_g = ?, updated_at = ? WHERE id = ?')
        .bind(afterWeight, now, spoolId),
      db
        .prepare(
          `INSERT INTO spool_weight_logs (spool_id, delta_g, after_weight_g, reason, ref_job_id, created_at)
           VALUES (?, ?, ?, 'print_job', ?, ?)`,
        )
        .bind(spoolId, actualDelta, afterWeight, jobId, now),
    );
    // 若该卷耗材此前已收到打印机用完信号 (runout_confirmed = 1) 且已为 empty，本盘用量滞后到达后须自动二次回溯纠偏
    if (spool.status === 'empty' && spool.runout_confirmed === 1) {
      emptySpoolsToReconcile.push(spoolId);
    }
  }

  if (batchStmts.length > 0) {
    await db.batch(batchStmts);
  }

  for (const spoolId of emptySpoolsToReconcile) {
    await reconcileSpoolRunout(db, spoolId, {
      markEmpty: true,
      force: true,
      requireRunoutConfirmed: true,
    });
  }

  return {
    status: 201 as const,
    body: {
      ok: true,
      deduplicated: false,
      project_id: projectId,
      job_id: jobId,
    },
  };
}
