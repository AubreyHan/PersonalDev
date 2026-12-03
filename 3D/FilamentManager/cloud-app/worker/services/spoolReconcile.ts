import { normalizeTrayUuid, round2 } from './amsSync';

interface SpoolRow {
  id: number;
  spool_code: string;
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

/**
 * 耗材终盘回溯纠偏引擎（方案 1）：
 * 1) 保持历次打印消耗克数 (used_g / print_job delta_g) 不变；
 * 2) 从最终 0g 反向倒推重算历史每条流水执行后的真实余量 after_weight_g，一直穿透回溯至初始入库容量；
 * 3) 更新 spools.initial_weight_g 为回溯后的真实初始容量，remaining_weight_g 置 0；
 * 4) 追加一条 reconcile_empty 审计流水记录本次平账差额。
 */
export async function reconcileSpoolRunout(
  db: D1Database,
  spoolId: number,
  options: { markEmpty?: boolean } = {},
) {
  const markEmpty = options.markEmpty ?? true;
  const spool = await db
    .prepare('SELECT id, spool_code, initial_weight_g, remaining_weight_g, status FROM spools WHERE id = ?')
    .bind(spoolId)
    .first<SpoolRow>();

  if (!spool) {
    return { status: 404 as const, body: { error: 'Spool not found' } };
  }

  // 幂等保护：若已为 empty 且余量已精确归 0，直接返回不重复记账
  if (spool.status === 'empty' && round2(spool.remaining_weight_g) === 0) {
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

  // 反向倒推：从最终余量 0g 往回推导每个时间点的真实余量
  let expectedAfter = 0;
  let updatedLogsCount = 0;
  let initLogFound = false;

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
      initLogFound = true;
      const correctedInit = round2(Math.max(0, newAfter));
      batchStmts.push(
        db
          .prepare('UPDATE spool_weight_logs SET delta_g = ?, after_weight_g = ? WHERE id = ?')
          .bind(correctedInit, correctedInit, log.id),
      );
      updatedLogsCount++;
      expectedAfter = correctedInit;
    } else if (ESTIMATION_REASONS.has(log.reason)) {
      // 中途称重/对齐本身不增减物理耗材，纠偏后 delta 归 0 并继续把真实余量穿透回溯到更早记录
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
  const auditDelta = round2(0 - spool.remaining_weight_g);

  if (!initLogFound && effectiveLogs.length === 0) {
    // 极端兜底：无任何流水记录，直接修正 initial_weight_g 为 0
  }

  if (markEmpty) {
    batchStmts.push(
      db
        .prepare(
          `UPDATE spools
           SET initial_weight_g = ?,
               remaining_weight_g = 0,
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
        .bind(correctedInitial, now, now, spoolId),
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
               remaining_weight_g = 0,
               weight_needs_verify = 0,
               updated_at = ?
           WHERE id = ?`,
        )
        .bind(correctedInitial, now, spoolId),
    );
  }

  batchStmts.push(
    db
      .prepare(
        `INSERT INTO spool_weight_logs (spool_id, delta_g, after_weight_g, reason, created_at)
         VALUES (?, ?, 0, 'reconcile_empty', ?)`,
      )
      .bind(spoolId, auditDelta, now),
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
      new_remaining_weight_g: 0,
      reconcile_delta_g: auditDelta,
      updated_logs_count: updatedLogsCount,
    },
  };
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
