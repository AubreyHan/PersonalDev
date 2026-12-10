import { Hono } from 'hono';
import { z } from 'zod';
import { requireUserAuth } from '../middleware/auth';
import { formatSpoolCode, isBambuBrand, normalizeColorHex, round2 } from '../services/amsSync';
import { resolveOfficialColorName } from '../services/bambuColors';
import {
  reconcileSpoolRunout,
  reconcileSpoolToWeight,
  RUNOUT_NOT_CONFIRMED_ERROR,
} from '../services/spoolReconcile';
import type { AppEnv } from '../types';

const createSpoolSchema = z.object({
  brand: z.string().trim().min(1).max(80),
  material: z.string().trim().min(1).max(40),
  sub_brand: z.string().trim().max(60).optional().default(''),
  tray_info_idx: z.string().trim().max(40).optional().default(''),
  color_name: z.string().trim().max(60).optional().default(''),
  color_hex: z.string().trim().min(6).max(9),
  diameter_mm: z.number().positive().optional().default(1.75),
  spool_type: z.enum(['spooled', 'refill']).optional().default('spooled'),
  tare_weight_g: z.number().min(0).nullable().optional().default(250),
  initial_weight_g: z.number().positive(),
  remaining_weight_g: z.number().min(0).optional(),
  status: z.enum(['unopened', 'opened']).optional().default('unopened'),
  nozzle_temp_min: z.number().int().min(0).max(500).nullable().optional(),
  nozzle_temp_max: z.number().int().min(0).max(500).nullable().optional(),
  bed_temp: z.number().int().min(0).max(200).nullable().optional(),
  drying_temp: z.number().int().min(0).max(150).nullable().optional(),
  drying_time_h: z.number().int().min(0).max(72).nullable().optional(),
  price: z.number().min(0).nullable().optional(),
  purchased_at: z.string().nullable().optional(),
  notes: z.string().max(1000).optional().default(''),
  quantity: z.number().int().min(1).max(20).optional().default(1),
});

const patchSpoolSchema = z.object({
  brand: z.string().trim().min(1).max(80).optional(),
  material: z.string().trim().min(1).max(40).optional(),
  sub_brand: z.string().trim().max(60).optional(),
  color_name: z.string().trim().max(60).optional(),
  color_hex: z.string().trim().min(6).max(9).optional(),
  diameter_mm: z.number().positive().optional(),
  spool_type: z.enum(['spooled', 'refill']).optional(),
  tare_weight_g: z.number().min(0).nullable().optional(),
  initial_weight_g: z.number().positive().optional(),
  remaining_weight_g: z.number().optional(),
  align_with_ams: z.boolean().optional(),
  confirm_weight: z.boolean().optional(),
  dismiss_runout: z.boolean().optional(),
  status: z.enum(['unopened', 'opened', 'empty']).optional(),
  nozzle_temp_min: z.number().int().min(0).max(500).nullable().optional(),
  nozzle_temp_max: z.number().int().min(0).max(500).nullable().optional(),
  bed_temp: z.number().int().min(0).max(200).nullable().optional(),
  drying_temp: z.number().int().min(0).max(150).nullable().optional(),
  drying_time_h: z.number().int().min(0).max(72).nullable().optional(),
  price: z.number().min(0).nullable().optional(),
  purchased_at: z.string().nullable().optional(),
  notes: z.string().max(1000).optional(),
});

const reconcileEmptySchema = z.object({
  force_manual_runout: z.boolean().optional().default(false),
});

interface JoinedSpoolRow {
  id: number;
  spool_code: string;
  tray_uuid: string | null;
  tag_uid: string | null;
  is_official: number;
  brand: string;
  material: string;
  sub_brand: string;
  tray_info_idx: string;
  color_name: string;
  color_hex: string;
  diameter_mm: number;
  spool_type: string;
  tare_weight_g: number | null;
  nominal_weight_g: number;
  initial_weight_g: number;
  remaining_weight_g: number;
  weight_needs_verify: number;
  ams_remain_pct: number | null;
  runout_confirmed: number;
  runout_confirmed_at: string | null;
  status: string;
  loc_printer_id: string | null;
  loc_ams_id: string | null;
  loc_printer: string;
  loc_ams: string;
  loc_slot: string;
  live_printer_name: string | null;
  live_ams_name: string | null;
  nozzle_temp_min: number | null;
  nozzle_temp_max: number | null;
  bed_temp: number | null;
  drying_temp: number | null;
  drying_time_h: number | null;
  price: number | null;
  purchased_at: string | null;
  notes: string;
  opened_at: string | null;
  finished_at: string | null;
  created_at: string;
  updated_at: string;
}

export function enrichSpoolRow(row: JoinedSpoolRow) {
  const { live_printer_name, live_ams_name, ...base } = row;
  const locPrinter = base.loc_printer_id ? live_printer_name ?? base.loc_printer : '无';
  const locAms = base.loc_printer_id && base.loc_ams_id ? live_ams_name ?? base.loc_ams : '无';
  // AMS remain_pct 永远相对于出厂标称满盘容量 nominal_weight_g（不受入库初始容量纠偏影响）
  const nominalWeight =
    base.nominal_weight_g > 0 ? base.nominal_weight_g : base.initial_weight_g > 0 ? base.initial_weight_g : 1000;
  const amsEstG =
    base.ams_remain_pct !== null && nominalWeight > 0
      ? round2((nominalWeight * base.ams_remain_pct) / 100)
      : null;
  const weightDriftWarning =
    amsEstG !== null &&
    nominalWeight > 0 &&
    Math.abs(base.remaining_weight_g - amsEstG) / nominalWeight > 0.15;

  return {
    ...base,
    nominal_weight_g: nominalWeight,
    loc_printer: locPrinter,
    loc_ams: locAms,
    ams_est_g: amsEstG,
    weight_drift_warning: weightDriftWarning,
  };
}

const SPOOL_SELECT_SQL = `
  SELECT s.*, p.name AS live_printer_name, au.name AS live_ams_name
  FROM spools s
  LEFT JOIN printers p ON p.id = s.loc_printer_id
  LEFT JOIN ams_units au ON au.printer_id = s.loc_printer_id AND au.ams_id = s.loc_ams_id
`;

export const spoolsRoutes = new Hono<AppEnv>();
spoolsRoutes.use('*', requireUserAuth);

spoolsRoutes.get('/', async (c) => {
  const status = c.req.query('status')?.trim();
  const material = c.req.query('material')?.trim();
  const brand = c.req.query('brand')?.trim();
  const search = c.req.query('search')?.trim();
  const inPrinter = c.req.query('in_printer')?.trim();

  const where: string[] = [];
  const bindings: unknown[] = [];

  if (status && ['unopened', 'in_use', 'opened', 'empty'].includes(status)) {
    where.push('s.status = ?');
    bindings.push(status);
  }
  if (material) {
    where.push('(LOWER(s.material) = LOWER(?) OR LOWER(s.sub_brand) LIKE LOWER(?))');
    bindings.push(material, `%${material}%`);
  }
  if (brand) {
    where.push('LOWER(s.brand) LIKE LOWER(?)');
    bindings.push(`%${brand}%`);
  }
  if (inPrinter === '1' || inPrinter === 'true') {
    where.push("s.status = 'in_use' AND s.loc_printer_id IS NOT NULL");
  }
  if (search) {
    const pattern = `%${search}%`;
    where.push(
      `(s.spool_code LIKE ? OR s.brand LIKE ? OR s.material LIKE ? OR s.sub_brand LIKE ? OR s.color_name LIKE ? OR s.notes LIKE ? OR s.loc_printer LIKE ? OR s.loc_ams LIKE ?)`,
    );
    bindings.push(pattern, pattern, pattern, pattern, pattern, pattern, pattern, pattern);
  }

  const whereClause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const sql = `${SPOOL_SELECT_SQL} ${whereClause}
    ORDER BY CASE s.status WHEN 'in_use' THEN 0 WHEN 'opened' THEN 1 WHEN 'unopened' THEN 2 ELSE 3 END, s.id DESC`;

  const res = await c.env.DB.prepare(sql).bind(...bindings).all<JoinedSpoolRow>();
  return c.json({ spools: res.results.map(enrichSpoolRow) });
});

spoolsRoutes.post('/', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = createSpoolSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid spool payload', issues: parsed.error.issues }, 400);
  }

  const data = parsed.data;
  const now = new Date().toISOString();
  const nominalWeight = round2(data.initial_weight_g);
  const remainingWeight = round2(data.remaining_weight_g ?? nominalWeight);
  const initialWeight = remainingWeight;
  const colorHex = normalizeColorHex(data.color_hex);
  const isOfficial = isBambuBrand(data.brand) ? 1 : 0;
  const resolvedColorName = resolveOfficialColorName({
    colorName: data.color_name,
    trayInfoIdx: data.tray_info_idx,
    subBrand: data.sub_brand,
    material: data.material,
    colorHex,
  });
  const openedAt = data.status === 'opened' ? now : null;
  const createdIds: number[] = [];

  for (let i = 0; i < data.quantity; i++) {
    const tempCode = `TMP-${crypto.randomUUID()}`;
    const insertRes = await c.env.DB.prepare(
      `INSERT INTO spools (
        spool_code, tray_uuid, is_official,
        brand, material, sub_brand, tray_info_idx, color_name, color_hex, diameter_mm,
        spool_type, tare_weight_g, nominal_weight_g, initial_weight_g, remaining_weight_g,
        weight_needs_verify, status,
        loc_printer_id, loc_ams_id, loc_printer, loc_ams, loc_slot,
        nozzle_temp_min, nozzle_temp_max, bed_temp, drying_temp, drying_time_h,
        price, purchased_at, notes, opened_at, created_at, updated_at
      ) VALUES (
        ?, NULL, ?,
        ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        0, ?,
        NULL, NULL, '无', '无', '无',
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?
      )`,
    )
      .bind(
        tempCode,
        isOfficial,
        data.brand,
        data.material,
        data.sub_brand,
        data.tray_info_idx,
        resolvedColorName,
        colorHex,
        data.diameter_mm,
        data.spool_type,
        data.tare_weight_g,
        nominalWeight,
        initialWeight,
        remainingWeight,
        data.status,
        data.nozzle_temp_min ?? null,
        data.nozzle_temp_max ?? null,
        data.bed_temp ?? null,
        data.drying_temp ?? null,
        data.drying_time_h ?? null,
        data.price ?? null,
        data.purchased_at ?? null,
        data.notes,
        openedAt,
        now,
        now,
      )
      .run();

    const id = Number(insertRes.meta.last_row_id);
    const spoolCode = formatSpoolCode(id);
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE spools SET spool_code = ? WHERE id = ?').bind(spoolCode, id),
      c.env.DB.prepare(
        `INSERT INTO spool_weight_logs (spool_id, delta_g, after_weight_g, reason, created_at)
         VALUES (?, ?, ?, 'init', ?)`,
      ).bind(id, remainingWeight, remainingWeight, now),
    ]);
    createdIds.push(id);
  }

  const placeholders = createdIds.map(() => '?').join(', ');
  const createdRows = await c.env.DB.prepare(
    `${SPOOL_SELECT_SQL} WHERE s.id IN (${placeholders}) ORDER BY s.id ASC`,
  )
    .bind(...createdIds)
    .all<JoinedSpoolRow>();

  return c.json({ ok: true, spools: createdRows.results.map(enrichSpoolRow) }, 201);
});

spoolsRoutes.get('/:id', async (c) => {
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id) || id <= 0) {
    return c.json({ error: 'Invalid spool id' }, 400);
  }

  const row = await c.env.DB.prepare(`${SPOOL_SELECT_SQL} WHERE s.id = ?`)
    .bind(id)
    .first<JoinedSpoolRow>();
  if (!row) {
    return c.json({ error: 'Spool not found' }, 404);
  }

  const logs = await c.env.DB.prepare(
    `SELECT id, spool_id, delta_g, after_weight_g, reason, ref_job_id, created_at
     FROM spool_weight_logs
     WHERE spool_id = ?
     ORDER BY id DESC
     LIMIT 20`,
  )
    .bind(id)
    .all();

  const recentJobs = await c.env.DB.prepare(
    `SELECT u.id AS usage_id, u.used_g, u.planned_g, j.id AS job_id, j.project_id,
            p.name AS project_name, j.plate_name, j.status, j.finished_at
     FROM print_job_usages u
     JOIN print_jobs j ON j.id = u.job_id
     JOIN print_projects p ON p.id = j.project_id
     WHERE u.spool_id = ?
     ORDER BY j.finished_at DESC
     LIMIT 20`,
  )
    .bind(id)
    .all();

  return c.json({
    spool: enrichSpoolRow(row),
    weight_logs: logs.results,
    recent_jobs: recentJobs.results,
  });
});

spoolsRoutes.patch('/:id', async (c) => {
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id) || id <= 0) {
    return c.json({ error: 'Invalid spool id' }, 400);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = patchSpoolSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid update payload', issues: parsed.error.issues }, 400);
  }

  const existing = await c.env.DB.prepare(`${SPOOL_SELECT_SQL} WHERE s.id = ?`)
    .bind(id)
    .first<JoinedSpoolRow>();
  if (!existing) {
    return c.json({ error: 'Spool not found' }, 404);
  }

  const data = parsed.data;
  const now = new Date().toISOString();

  const nominalBase =
    existing.nominal_weight_g > 0 ? existing.nominal_weight_g : existing.initial_weight_g || 1000;
  const nextInitial =
    data.initial_weight_g !== undefined ? round2(data.initial_weight_g) : existing.initial_weight_g;
  let midwayReconcile: { targetG: number; reason: 'manual_calibrate' | 'ams_align' } | null = null;
  let nextWeightNeedsVerify = existing.weight_needs_verify;

  if (data.align_with_ams) {
    if (existing.ams_remain_pct === null) {
      return c.json({ error: 'No AMS remain percentage available to align with' }, 400);
    }
    midwayReconcile = {
      targetG: round2((nominalBase * existing.ams_remain_pct) / 100),
      reason: 'ams_align',
    };
    nextWeightNeedsVerify = 0;
  } else if (data.remaining_weight_g !== undefined) {
    const requestedG = round2(data.remaining_weight_g);
    if (requestedG !== existing.remaining_weight_g) {
      midwayReconcile = { targetG: requestedG, reason: 'manual_calibrate' };
    }
    nextWeightNeedsVerify = 0;
  } else if (data.confirm_weight) {
    nextWeightNeedsVerify = 0;
  }

  let nextStatus = existing.status;
  let nextLocPrinterId = existing.loc_printer_id;
  let nextLocAmsId = existing.loc_ams_id;
  let nextLocPrinter = existing.loc_printer;
  let nextLocAms = existing.loc_ams;
  let nextLocSlot = existing.loc_slot;
  let nextOpenedAt = existing.opened_at;
  let nextFinishedAt = existing.finished_at;
  let unbindManualSlot = false;

  if (data.status !== undefined) {
    if (data.status === 'empty' && existing.runout_confirmed !== 1) {
      return c.json({ error: RUNOUT_NOT_CONFIRMED_ERROR, code: 'RUNOUT_NOT_CONFIRMED' }, 400);
    }
    nextStatus = data.status;
    if (data.status === 'empty') {
      nextLocPrinterId = null;
      nextLocAmsId = null;
      nextLocPrinter = '无';
      nextLocAms = '无';
      nextLocSlot = '无';
      nextFinishedAt = now;
      unbindManualSlot = true;
    } else if (data.status === 'opened') {
      nextOpenedAt = nextOpenedAt ?? now;
      if (existing.status === 'empty') {
        nextFinishedAt = null;
      }
      if (existing.status === 'in_use') {
        nextLocPrinterId = null;
        nextLocAmsId = null;
        nextLocPrinter = '无';
        nextLocAms = '无';
        nextLocSlot = '无';
        unbindManualSlot = true;
      }
    } else if (data.status === 'unopened') {
      nextLocPrinterId = null;
      nextLocAmsId = null;
      nextLocPrinter = '无';
      nextLocAms = '无';
      nextLocSlot = '无';
      nextFinishedAt = null;
      unbindManualSlot = true;
    }
  }

  const nextColorHex = data.color_hex ? normalizeColorHex(data.color_hex) : existing.color_hex;
  const nextColorName =
    data.color_name !== undefined
      ? data.color_name.trim()
      : existing.color_name.trim() ||
        resolveOfficialColorName({
          trayInfoIdx: existing.tray_info_idx,
          subBrand: data.sub_brand ?? existing.sub_brand,
          material: data.material ?? existing.material,
          colorHex: nextColorHex,
        });

  const nextRunoutConfirmed = data.dismiss_runout ? 0 : existing.runout_confirmed;
  const nextRunoutConfirmedAt = data.dismiss_runout ? null : existing.runout_confirmed_at;

  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `UPDATE spools
       SET brand = ?, material = ?, sub_brand = ?, color_name = ?, color_hex = ?,
           diameter_mm = ?, spool_type = ?, tare_weight_g = ?,
           initial_weight_g = ?, weight_needs_verify = ?,
           runout_confirmed = ?, runout_confirmed_at = ?,
           status = ?, loc_printer_id = ?, loc_ams_id = ?, loc_printer = ?, loc_ams = ?, loc_slot = ?,
           nozzle_temp_min = ?, nozzle_temp_max = ?, bed_temp = ?, drying_temp = ?, drying_time_h = ?,
           price = ?, purchased_at = ?, notes = ?,
           opened_at = ?, finished_at = ?, updated_at = ?
       WHERE id = ?`,
    ).bind(
      data.brand ?? existing.brand,
      data.material ?? existing.material,
      data.sub_brand ?? existing.sub_brand,
      nextColorName,
      nextColorHex,
      data.diameter_mm ?? existing.diameter_mm,
      data.spool_type ?? existing.spool_type,
      data.tare_weight_g !== undefined ? data.tare_weight_g : existing.tare_weight_g,
      nextInitial,
      nextWeightNeedsVerify,
      nextRunoutConfirmed,
      nextRunoutConfirmedAt,
      nextStatus,
      nextLocPrinterId,
      nextLocAmsId,
      nextLocPrinter,
      nextLocAms,
      nextLocSlot,
      data.nozzle_temp_min !== undefined ? data.nozzle_temp_min : existing.nozzle_temp_min,
      data.nozzle_temp_max !== undefined ? data.nozzle_temp_max : existing.nozzle_temp_max,
      data.bed_temp !== undefined ? data.bed_temp : existing.bed_temp,
      data.drying_temp !== undefined ? data.drying_temp : existing.drying_temp,
      data.drying_time_h !== undefined ? data.drying_time_h : existing.drying_time_h,
      data.price !== undefined ? data.price : existing.price,
      data.purchased_at !== undefined ? data.purchased_at : existing.purchased_at,
      data.notes ?? existing.notes,
      nextOpenedAt,
      nextFinishedAt,
      now,
      id,
    ),
  ];

  if (unbindManualSlot) {
    stmts.push(
      c.env.DB.prepare(
        `UPDATE ams_slots
         SET spool_id = NULL, binding_mode = 'none', updated_at = ?
         WHERE spool_id = ? AND binding_mode = 'manual'`,
      ).bind(now, id),
    );
  }

  await c.env.DB.batch(stmts);

  // 第 3 条：人工校准或对齐 AMS 识别到实际余量时，同步反向回溯修正初始容量与历史每次打印后余量
  if (midwayReconcile) {
    await reconcileSpoolToWeight(c.env.DB, id, midwayReconcile.targetG, {
      reason: midwayReconcile.reason,
      markEmpty: false,
    });
  }

  const updated = await c.env.DB.prepare(`${SPOOL_SELECT_SQL} WHERE s.id = ?`)
    .bind(id)
    .first<JoinedSpoolRow>();
  return c.json({ ok: true, spool: updated ? enrichSpoolRow(updated) : null });
});

spoolsRoutes.post('/:id/reconcile-empty', async (c) => {
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id) || id <= 0) {
    return c.json({ error: 'Invalid spool id' }, 400);
  }

  const rawBody = await c.req.text();
  let parsedBody: unknown = {};
  if (rawBody.trim().length > 0) {
    try {
      parsedBody = JSON.parse(rawBody);
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }
  }
  const parsed = reconcileEmptySchema.safeParse(parsedBody);
  if (!parsed.success) {
    return c.json({ error: 'Invalid request body', details: parsed.error.flatten() }, 400);
  }

  if (parsed.data.force_manual_runout) {
    const existing = await c.env.DB
      .prepare('SELECT id, runout_confirmed FROM spools WHERE id = ?')
      .bind(id)
      .first<{ id: number; runout_confirmed: number }>();
    if (!existing) {
      return c.json({ error: 'Spool not found' }, 404);
    }

    if (existing.runout_confirmed !== 1) {
      const now = new Date().toISOString();
      await c.env.DB
        .prepare(
          `UPDATE spools
           SET runout_confirmed = 1,
               runout_confirmed_at = COALESCE(runout_confirmed_at, ?),
               updated_at = ?
           WHERE id = ?`,
        )
        .bind(now, now, id)
        .run();
    }

    const result = await reconcileSpoolRunout(c.env.DB, id, {
      markEmpty: true,
      requireRunoutConfirmed: false,
    });
    return c.json({ ...result.body, manual_override: true }, result.status);
  }

  const result = await reconcileSpoolRunout(c.env.DB, id, { markEmpty: true });
  return c.json(result.body, result.status);
});

spoolsRoutes.delete('/:id', async (c) => {
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id) || id <= 0) {
    return c.json({ error: 'Invalid spool id' }, 400);
  }

  const existing = await c.env.DB.prepare('SELECT id FROM spools WHERE id = ?').bind(id).first();
  if (!existing) {
    return c.json({ error: 'Spool not found' }, 404);
  }

  const now = new Date().toISOString();
  await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE ams_slots
       SET spool_id = NULL, binding_mode = 'none', updated_at = ?
       WHERE spool_id = ?`,
    ).bind(now, id),
    c.env.DB.prepare('DELETE FROM spools WHERE id = ?').bind(id),
  ]);

  return c.json({ ok: true });
});
