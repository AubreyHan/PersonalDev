import { normalizeTrayUuid, round2 } from './amsSync';

interface SpoolRow {
  id: number;
  spool_code: string;
  nominal_weight_g: number;
  initial_weight_g: number;
  remaining_weight_g: number;
  status: string;
  runout_confirmed: number;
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

export const RUNOUT_NOT_CONFIRMED_ERROR =
  '尚未收到打印机上报该耗材的用完信息，无法执行终盘归零纠偏（防止误操作）';

/**
 * 统一耗材容量纠偏引擎（基于累计实打总消耗 a）：
 * 1) 汇总该卷从入库至今全部打印消耗总量 a = Σ(-delta_g)，绝不篡改任何打印消耗 delta_g；
 * 2) 确定真实初始容量：
 *    - 终盘用完纠偏（targetRemaining = 0）：必须已收到打印机用完确认信号 (runout_confirmed = 1)，
 *      初始容量直接定为 a（账面旧余量 b 不参与计算）；
 *    - 中途容量纠偏（targetRemaining = T > 0）：初始容量定为 a + T；
 * 3) 从真实初始容量出发按时间顺序重算每一次打印后的余量 after_weight_g，末次打印后严格落至 targetRemaining；
 * 4) 保持 nominal_weight_g（出厂标称满盘容量）不变，确保 AMS remain% 换算始终准确。
 */
export async function reconcileSpoolToWeight(
  db: D1Database,
  spoolId: number,
  targetRemainingG: number,
  options: {
    reason: ReconcileReason;
    markEmpty?: boolean;
    force?: boolean;
    requireRunoutConfirmed?: boolean;
  },
) {
  const markEmpty = options.markEmpty ?? false;
  const force = options.force ?? false;
  const requireRunoutConfirmed = options.requireRunoutConfirmed ?? markEmpty;
  const targetRemaining = round2(targetRemainingG);

  const spool = await db
    .prepare(
      `SELECT id, spool_code, nominal_weight_g, initial_weight_g, remaining_weight_g, status, runout_confirmed
       FROM spools WHERE id = ?`,
    )
    .bind(spoolId)
    .first<SpoolRow>();

  if (!spool) {
    return { status: 404 as const, body: { error: 'Spool not found' } };
  }

  // 安全门禁：未收到打印机用完信号前，禁止执行终盘归零纠偏
  if (requireRunoutConfirmed && spool.runout_confirmed !== 1) {
    return {
      status: 400 as const,
      body: {
        error: RUNOUT_NOT_CONFIRMED_ERROR,
        code: 'RUNOUT_NOT_CONFIRMED',
      },
    };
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
        total_consumed_g: spool.initial_weight_g,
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

  // 1) 计算从入库到此刻的全部真实打印累计消耗量 a（仅统计 print_job / job_edit）
  let netConsumptionDelta = 0;
  for (const log of effectiveLogs) {
    if (CONSUMPTION_REASONS.has(log.reason)) {
      netConsumptionDelta = round2(netConsumptionDelta + log.delta_g);
    }
  }
  const totalConsumedA = round2(Math.max(0, -netConsumptionDelta));

  // 2) 真实初始容量 = a + targetRemaining（物理用完时 targetRemaining = 0 -> 初始容量严格等于 a）
  const correctedInitial = round2(Math.max(0, totalConsumedA + targetRemaining));

  // 3) 从 correctedInitial 出发按时间顺序重算每一次历史节点后的余量
  let running = correctedInitial;
  let updatedLogsCount = 0;

  for (const log of effectiveLogs) {
    if (log.reason === 'init') {
      if (round2(log.delta_g) !== correctedInitial || round2(log.after_weight_g) !== correctedInitial) {
        batchStmts.push(
          db
            .prepare('UPDATE spool_weight_logs SET delta_g = ?, after_weight_g = ? WHERE id = ?')
            .bind(correctedInitial, correctedInitial, log.id),
        );
        updatedLogsCount++;
      }
      running = correctedInitial;
    } else if (CONSUMPTION_REASONS.has(log.reason)) {
      running = round2(running + log.delta_g);
      if (round2(log.after_weight_g) !== running) {
        batchStmts.push(
          db
            .prepare('UPDATE spool_weight_logs SET after_weight_g = ? WHERE id = ?')
            .bind(running, log.id),
        );
        updatedLogsCount++;
      }
    } else if (ESTIMATION_REASONS.has(log.reason)) {
      // 中途估算/校准点不增减物理耗材，delta 归 0 且余量与当前真实余量对齐
      if (round2(log.delta_g) !== 0 || round2(log.after_weight_g) !== running) {
        batchStmts.push(
          db
            .prepare('UPDATE spool_weight_logs SET delta_g = 0, after_weight_g = ? WHERE id = ?')
            .bind(running, log.id),
        );
        updatedLogsCount++;
      }
    } else {
      if (round2(log.after_weight_g) !== running) {
        batchStmts.push(
          db
            .prepare('UPDATE spool_weight_logs SET after_weight_g = ? WHERE id = ?')
            .bind(running, log.id),
        );
        updatedLogsCount++;
      }
    }
  }

  const auditDelta = round2(targetRemaining - spool.remaining_weight_g);

  if (markEmpty) {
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
      total_consumed_g: totalConsumedA,
      reconcile_delta_g: auditDelta,
      updated_logs_count: updatedLogsCount,
    },
  };
}

/** 终盘用完纠偏便捷封装（目标余量 = 0g 且标记 empty，强制校验 runout_confirmed = 1） */
export async function reconcileSpoolRunout(
  db: D1Database,
  spoolId: number,
  options: { markEmpty?: boolean; force?: boolean; requireRunoutConfirmed?: boolean } = {},
) {
  return reconcileSpoolToWeight(db, spoolId, 0, {
    reason: 'reconcile_empty',
    markEmpty: options.markEmpty ?? true,
    force: options.force ?? false,
    requireRunoutConfirmed: options.requireRunoutConfirmed ?? true,
  });
}

/**
 * 处理打印机上报的真实断料/用完事件（唯一可置 runout_confirmed = 1 的权威入口）：
 * 1) 先标记 spools.runout_confirmed = 1；
 * 2) 若附带了换盘当下由 G-code 精确算出的半盘消耗 consumed_g_before_runout（> 0），
 *    先幂等写入 spool_weight_logs(reason='print_job')，使累计消耗 a 当场完整；
 * 3) 立刻执行终盘归零纠偏（initial_weight_g = a，remaining_weight_g = 0，status = 'empty'）。
 */
export async function handleFilamentRunoutEvent(
  db: D1Database,
  payload: {
    printer_serial: string;
    tray_uuid?: string | null;
    ams_id?: string | null;
    slot_id?: string | null;
    consumed_g_before_runout?: number | null;
    runout_dedup_key?: string | null;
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

  const now = new Date().toISOString();
  const preStmts: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE spools
         SET runout_confirmed = 1,
             runout_confirmed_at = COALESCE(runout_confirmed_at, ?),
             updated_at = ?
         WHERE id = ?`,
      )
      .bind(now, now, spoolId),
  ];

  // 若边缘端在换盘当下已按 G-code 逐层算出本半盘精确克数，先幂等入账再纠偏
  const consumedBefore =
    typeof payload.consumed_g_before_runout === 'number' && payload.consumed_g_before_runout > 0
      ? round2(payload.consumed_g_before_runout)
      : 0;
  const dedupKey = payload.runout_dedup_key?.trim() || null;
  let preSettledInserted = false;

  if (consumedBefore > 0) {
    let alreadyLogged = false;
    if (dedupKey) {
      const existingLog = await db
        .prepare('SELECT id FROM spool_weight_logs WHERE runout_dedup_key = ?')
        .bind(dedupKey)
        .first<{ id: number }>();
      alreadyLogged = Boolean(existingLog);
    }
    if (!alreadyLogged) {
      const spoolRow = await db
        .prepare('SELECT remaining_weight_g FROM spools WHERE id = ?')
        .bind(spoolId)
        .first<{ remaining_weight_g: number }>();
      const afterWeight = round2((spoolRow?.remaining_weight_g ?? 0) - consumedBefore);
      preStmts.push(
        db
          .prepare('UPDATE spools SET remaining_weight_g = ?, updated_at = ? WHERE id = ?')
          .bind(afterWeight, now, spoolId),
        db
          .prepare(
            `INSERT INTO spool_weight_logs (spool_id, delta_g, after_weight_g, reason, runout_dedup_key, created_at)
             VALUES (?, ?, ?, 'print_job', ?, ?)`,
          )
          .bind(spoolId, -consumedBefore, afterWeight, dedupKey, now),
      );
      preSettledInserted = true;
    }
  }

  await db.batch(preStmts);

  const res = await reconcileSpoolRunout(db, spoolId, {
    markEmpty: true,
    force: preSettledInserted,
    requireRunoutConfirmed: true,
  });
  return {
    status: res.status,
    body: { matched: true, pre_settled_g: preSettledInserted ? consumedBefore : 0, ...res.body },
  };
}
