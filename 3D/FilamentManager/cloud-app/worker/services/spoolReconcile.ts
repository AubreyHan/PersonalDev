import { normalizeTrayUuid, round2 } from './amsSync';

interface SpoolRow {
  id: number;
  spool_code: string;
  nominal_weight_g: number;
  initial_weight_g: number;
  remaining_weight_g: number;
  status: string;
}

interface WeightLogRow {
  id: number;
  delta_g: number;
  after_weight_g: number;
  reason: string;
}

const CONSUMPTION_REASONS = new Set(['print_job', 'job_edit']);
const ESTIMATION_REASONS = new Set(['ams_init_sync', 'manual_calibrate', 'ams_align']);

export type ReconcileReason =
  | 'ams_init_sync'
  | 'manual_calibrate'
  | 'ams_align'
  | 'reconcile_empty';

/**
 * 统一耗材余量反向回溯纠偏引擎（同时覆盖逻辑第 3 条与第 4 条）：
 * 1) 保持历次打印消耗克数 (print_job / job_edit 的 delta_g) 严格不变；
 * 2) 以此刻确认的真实剩余重量 targetRemainingG 为锚点（中途实测 T 或用完 0），
 *    倒序重算此前每一次打印后的余量 after_weight_g，一直穿透回溯修正至初始入库容量 initial_weight_g；
 * 3) 不改动 nominal_weight_g（出厂标称满盘容量），确保 AMS remain% 换算始终准确；
 * 4) 追加一条审计流水记录本次纠偏差额。
 */
export async function reconcileSpoolToWeight(
  db: D1Database,
  spoolId: number,
  targetRemainingG: number,
  options: {
    reason: ReconcileReason;
    markEmpty?: boolean;
    force?: boolean;
  },
) {
  const markEmpty = options.markEmpty ?? false;
  const force = options.force ?? false;
  const targetRemaining = round2(targetRemainingG);

  const spool = await db
    .prepare(
      `SELECT id, spool_code, nominal_weight_g, initial_weight_g, remaining_weight_g, status
       FROM spools WHERE id = ?`,
    )
    .bind(spoolId)
    .first<SpoolRow>();

  if (!spool) {
    return { status: 404 as const, body: { error: 'Spool not found' } };
  }

  // 终盘幂等保护：若已为 empty 且余量已归 0（且非强制二次回溯），直接返回不重复记账
  if (!force && markEmpty && spool.status === 'empty' && round2(spool.remaining_weight_g) === 0) {
    return {
      status: 200 as const,
      body: {
        ok: true,
        already_reconciled: true,
        spool_id: spool.id,
        spool_code: spool.spool_code,
        old_initial_weight_g: spool.initial_weight_g,
        new_initial_weight_g: spool.initial_weight_g,
        old_remaining_weight_g: 0,
        new_remaining_weight_g: 0,
        reconcile_delta_g: 0,
        updated_logs_count: 0,
      },
    };
  }

  const logsRes = await db
    .prepare(
      `SELECT id, delta_g, after_weight_g, reason
       FROM spool_weight_logs
       WHERE spool_id = ?
       ORDER BY id ASC`,
    )
    .bind(spoolId)
    .all<WeightLogRow>();

  const effectiveLogs = logsRes.results.filter((l) => l.reason !== 'reconcile_empty');
  const now = new Date().toISOString();
  const batchStmts: D1PreparedStatement[] = [];

  // 从目标余量 targetRemaining 反向倒推每个历史时间点的真实余量
  let expectedAfter = targetRemaining;
  let updatedLogsCount = 0;

  for (let i = effectiveLogs.length - 1; i >= 0; i--) {
    const log = effectiveLogs[i];
    const newAfter = round2(expectedAfter);

    if (CONSUMPTION_REASONS.has(log.reason)) {
      if (round2(log.after_weight_g) !== newAfter) {
        batchStmts.push(
          db
            .prepare('UPDATE spool_weight_logs SET after_weight_g = ? WHERE id = ?')
            .bind(newAfter, log.id),
        );
        updatedLogsCount++;
      }
      // after = before + delta => before = after - delta
      expectedAfter = round2(expectedAfter - log.delta_g);
    } else if (log.reason === 'init') {
      const correctedInit = round2(Math.max(0, newAfter));
      batchStmts.push(
        db
          .prepare('UPDATE spool_weight_logs SET delta_g = ?, after_weight_g = ? WHERE id = ?')
          .bind(correctedInit, correctedInit, log.id),
      );
      updatedLogsCount++;
      expectedAfter = correctedInit;
    } else if (ESTIMATION_REASONS.has(log.reason)) {
      // 中途校准/估算点不增减物理耗材，纠偏后 delta 归 0 并继续把真实余量穿透回溯到更早记录
      batchStmts.push(
        db
          .prepare('UPDATE spool_weight_logs SET delta_g = 0, after_weight_g = ? WHERE id = ?')
          .bind(newAfter, log.id),
      );
      updatedLogsCount++;
    } else {
      batchStmts.push(
        db
          .prepare('UPDATE spool_weight_logs SET after_weight_g = ? WHERE id = ?')
          .bind(newAfter, log.id),
      );
      updatedLogsCount++;
    }
  }

  const correctedInitial = round2(Math.max(0, expectedAfter));
  const auditDelta = round2(targetRemaining - spool.remaining_weight_g);

  if (markEmpty) {
    // 若此前在打印中途已触发过一次 reconcile_empty，清除旧的中间归零流水，仅保留最终完整回溯后的归零流水
    batchStmts.push(
      db
        .prepare("DELETE FROM spool_weight_logs WHERE spool_id = ? AND reason = 'reconcile_empty'")
        .bind(spoolId),
      db
        .prepare(
          `UPDATE spools
           SET initial_weight_g = ?,
               remaining_weight_g = ?,
               weight_needs_verify = 0,
               status = 'empty',
               loc_printer_id = NULL,
               loc_ams_id = NULL,
               loc_printer = '无',
               loc_ams = '无',
               loc_slot = '无',
               finished_at = COALESCE(finished_at, ?),
               updated_at = ?
           WHERE id = ?`,
        )
        .bind(correctedInitial, targetRemaining, now, now, spoolId),
      db
        .prepare(
          `UPDATE ams_slots
           SET spool_id = NULL, binding_mode = 'none', updated_at = ?
           WHERE spool_id = ? AND binding_mode = 'manual'`,
        )
        .bind(now, spoolId),
    );
  } else {
    batchStmts.push(
      db
        .prepare(
          `UPDATE spools
           SET initial_weight_g = ?,
               remaining_weight_g = ?,
               weight_needs_verify = 0,
               updated_at = ?
           WHERE id = ?`,
        )
        .bind(correctedInitial, targetRemaining, now, spoolId),
    );
  }

  batchStmts.push(
    db
      .prepare(
        `INSERT INTO spool_weight_logs (spool_id, delta_g, after_weight_g, reason, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .bind(spoolId, auditDelta, targetRemaining, options.reason, now),
  );

  await db.batch(batchStmts);

  return {
    status: 200 as const,
    body: {
      ok: true,
      already_reconciled: false,
      spool_id: spool.id,
      spool_code: spool.spool_code,
      old_initial_weight_g: spool.initial_weight_g,
      new_initial_weight_g: correctedInitial,
      old_remaining_weight_g: spool.remaining_weight_g,
      new_remaining_weight_g: targetRemaining,
      reconcile_delta_g: auditDelta,
      updated_logs_count: updatedLogsCount,
    },
  };
}

/** 终盘用完纠偏便捷封装（目标余量 = 0g 且标记 empty） */
export async function reconcileSpoolRunout(
  db: D1Database,
  spoolId: number,
  options: { markEmpty?: boolean; force?: boolean } = {},
) {
  return reconcileSpoolToWeight(db, spoolId, 0, {
    reason: 'reconcile_empty',
    markEmpty: options.markEmpty ?? true,
    force: options.force ?? false,
  });
}

export async function handleFilamentRunoutEvent(
  db: D1Database,
  payload: {
    printer_serial: string;
    tray_uuid?: string | null;
    ams_id?: string | null;
    slot_id?: string | null;
  },
) {
  const trayUuid = normalizeTrayUuid(payload.tray_uuid);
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

  if (spoolId === null && payload.ams_id && payload.slot_id) {
    const bySlot = await db
      .prepare(
        `SELECT spool_id FROM ams_slots
         WHERE printer_id = ? AND ams_id = ? AND slot_id = ? AND spool_id IS NOT NULL`,
      )
      .bind(payload.printer_serial.trim(), payload.ams_id.trim(), String(payload.slot_id).trim())
      .first<{ spool_id: number }>();
    if (bySlot) {
      spoolId = bySlot.spool_id;
    }
  }

  if (spoolId === null) {
    return {
      status: 200 as const,
      body: { ok: true, matched: false, message: 'No bound spool found for runout event' },
    };
  }

  const res = await reconcileSpoolRunout(db, spoolId, { markEmpty: true });
  return { status: res.status, body: { matched: true, ...res.body } };
}
