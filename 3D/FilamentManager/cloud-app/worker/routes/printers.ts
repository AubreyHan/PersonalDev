import { Hono } from 'hono';
import { z } from 'zod';
import { requireUserAuth } from '../middleware/auth';
import type { AppEnv } from '../types';

const ONLINE_THRESHOLD_MS = 90_000;

const renameSchema = z.object({
  name: z.string().trim().min(1, '名称不能为空').max(40, '名称最多 40 个字符'),
});

const bindSlotSchema = z.object({
  spool_id: z.number().int().positive().nullable(),
});

interface PrinterRow {
  id: string;
  name: string;
  name_customized: number;
  model: string;
  serial: string;
  last_seen_at: string | null;
  last_gcode_state: string | null;
  last_snapshot_summary: string | null;
  last_sync_error: string | null;
  created_at: string;
  updated_at: string;
}

interface AmsUnitRow {
  printer_id: string;
  ams_id: string;
  name: string;
  name_customized: number;
  slot_count: number;
  temp: number | null;
  humidity: number | null;
  dry_time: number | null;
  updated_at: string;
}

interface SlotJoinRow {
  printer_id: string;
  ams_id: string;
  slot_id: string;
  is_empty: number;
  tray_uuid: string | null;
  spool_id: number | null;
  binding_mode: string;
  raw_material: string;
  raw_color_hex: string;
  remain_pct: number | null;
  updated_at: string;
  spool_code: string | null;
  spool_brand: string | null;
  spool_material: string | null;
  spool_sub_brand: string | null;
  spool_color_name: string | null;
  spool_color_hex: string | null;
  spool_remaining_weight_g: number | null;
  spool_nominal_weight_g: number | null;
  spool_initial_weight_g: number | null;
  spool_status: string | null;
}

export const printersRoutes = new Hono<AppEnv>();
printersRoutes.use('*', requireUserAuth);

printersRoutes.get('/', async (c) => {
  const [printersRes, unitsRes, slotsRes] = await Promise.all([
    c.env.DB.prepare('SELECT * FROM printers ORDER BY created_at ASC').all<PrinterRow>(),
    c.env.DB.prepare('SELECT * FROM ams_units ORDER BY printer_id ASC, ams_id ASC').all<AmsUnitRow>(),
    c.env.DB.prepare(
      `SELECT sl.*,
              sp.spool_code, sp.brand AS spool_brand, sp.material AS spool_material,
              sp.sub_brand AS spool_sub_brand, sp.color_name AS spool_color_name,
              sp.color_hex AS spool_color_hex, sp.remaining_weight_g AS spool_remaining_weight_g,
              sp.nominal_weight_g AS spool_nominal_weight_g,
              sp.initial_weight_g AS spool_initial_weight_g, sp.status AS spool_status
       FROM ams_slots sl
       LEFT JOIN spools sp ON sp.id = sl.spool_id
       ORDER BY sl.printer_id ASC, sl.ams_id ASC, CAST(sl.slot_id AS INTEGER) ASC, sl.slot_id ASC`,
    ).all<SlotJoinRow>(),
  ]);

  const nowMs = Date.now();
  const unitsByPrinter = new Map<string, AmsUnitRow[]>();
  for (const u of unitsRes.results) {
    const arr = unitsByPrinter.get(u.printer_id) ?? [];
    arr.push(u);
    unitsByPrinter.set(u.printer_id, arr);
  }

  const slotsByUnit = new Map<string, ReturnType<typeof formatSlot>[]>();
  const formatSlot = (s: SlotJoinRow) => ({
    printer_id: s.printer_id,
    ams_id: s.ams_id,
    slot_id: s.slot_id,
    is_empty: s.is_empty === 1,
    tray_uuid: s.tray_uuid,
    spool_id: s.spool_id,
    binding_mode: s.binding_mode,
    raw_material: s.raw_material,
    raw_color_hex: s.raw_color_hex,
    remain_pct: s.remain_pct,
    updated_at: s.updated_at,
    is_empty_spool_waiting_removal: s.spool_id !== null && s.spool_status === 'empty',
    spool:
      s.spool_id !== null
        ? {
            id: s.spool_id,
            spool_code: s.spool_code,
            brand: s.spool_brand,
            material: s.spool_material,
            sub_brand: s.spool_sub_brand,
            color_name: s.spool_color_name,
            color_hex: s.spool_color_hex,
            remaining_weight_g: s.spool_remaining_weight_g,
            nominal_weight_g: s.spool_nominal_weight_g,
            initial_weight_g: s.spool_initial_weight_g,
            status: s.spool_status,
          }
        : null,
  });

  for (const s of slotsRes.results) {
    const key = `${s.printer_id}::${s.ams_id}`;
    const arr = slotsByUnit.get(key) ?? [];
    arr.push(formatSlot(s));
    slotsByUnit.set(key, arr);
  }

  const printers = printersRes.results.map((p) => {
    const lastSeenMs = p.last_seen_at ? Date.parse(p.last_seen_at) : NaN;
    const isOnline = Number.isFinite(lastSeenMs) && nowMs - lastSeenMs <= ONLINE_THRESHOLD_MS;
    const units = (unitsByPrinter.get(p.id) ?? []).map((u) => ({
      ...u,
      slots: slotsByUnit.get(`${p.id}::${u.ams_id}`) ?? [],
    }));
    let lastSnapshotSummary: unknown = null;
    if (p.last_snapshot_summary) {
      try {
        lastSnapshotSummary = JSON.parse(p.last_snapshot_summary);
      } catch {
        lastSnapshotSummary = null;
      }
    }
    return {
      ...p,
      is_online: isOnline,
      last_snapshot_summary: lastSnapshotSummary,
      ams_units: units,
    };
  });

  return c.json({ printers });
});

printersRoutes.patch('/:id', async (c) => {
  const printerId = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = renameSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid name' }, 400);
  }

  const existing = await c.env.DB.prepare('SELECT id FROM printers WHERE id = ?')
    .bind(printerId)
    .first();
  if (!existing) {
    return c.json({ error: 'Printer not found' }, 404);
  }

  const now = new Date().toISOString();
  const [, spoolsUpdateRes] = await c.env.DB.batch([
    c.env.DB.prepare(
      'UPDATE printers SET name = ?, name_customized = 1, updated_at = ? WHERE id = ?',
    ).bind(parsed.data.name, now, printerId),
    c.env.DB.prepare(
      'UPDATE spools SET loc_printer = ?, updated_at = ? WHERE loc_printer_id = ?',
    ).bind(parsed.data.name, now, printerId),
  ]);

  return c.json({
    ok: true,
    name: parsed.data.name,
    updated_spools_count: Number(spoolsUpdateRes.meta.changes ?? 0),
  });
});

printersRoutes.patch('/:id/ams/:amsId', async (c) => {
  const printerId = c.req.param('id');
  const amsId = decodeURIComponent(c.req.param('amsId'));
  const body = await c.req.json().catch(() => null);
  const parsed = renameSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid name' }, 400);
  }

  const existing = await c.env.DB.prepare(
    'SELECT ams_id FROM ams_units WHERE printer_id = ? AND ams_id = ?',
  )
    .bind(printerId, amsId)
    .first();
  if (!existing) {
    return c.json({ error: 'AMS unit not found' }, 404);
  }

  const now = new Date().toISOString();
  const [, spoolsUpdateRes] = await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE ams_units
       SET name = ?, name_customized = 1, updated_at = ?
       WHERE printer_id = ? AND ams_id = ?`,
    ).bind(parsed.data.name, now, printerId, amsId),
    c.env.DB.prepare(
      `UPDATE spools
       SET loc_ams = ?, updated_at = ?
       WHERE loc_printer_id = ? AND loc_ams_id = ?`,
    ).bind(parsed.data.name, now, printerId, amsId),
  ]);

  return c.json({
    ok: true,
    name: parsed.data.name,
    updated_spools_count: Number(spoolsUpdateRes.meta.changes ?? 0),
  });
});

printersRoutes.post('/:id/slots/:amsId/:slotId/bind', async (c) => {
  const printerId = c.req.param('id');
  const amsId = decodeURIComponent(c.req.param('amsId'));
  const slotId = decodeURIComponent(c.req.param('slotId'));

  const body = await c.req.json().catch(() => null);
  const parsed = bindSlotSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid bind payload' }, 400);
  }

  const slot = await c.env.DB.prepare(
    `SELECT sl.*, p.name AS printer_name, au.name AS ams_name
     FROM ams_slots sl
     JOIN printers p ON p.id = sl.printer_id
     LEFT JOIN ams_units au ON au.printer_id = sl.printer_id AND au.ams_id = sl.ams_id
     WHERE sl.printer_id = ? AND sl.ams_id = ? AND sl.slot_id = ?`,
  )
    .bind(printerId, amsId, slotId)
    .first<{
      is_empty: number;
      binding_mode: string;
      spool_id: number | null;
      printer_name: string;
      ams_name: string | null;
    }>();

  if (!slot) {
    return c.json({ error: 'AMS slot not found' }, 404);
  }
  if (slot.is_empty === 1) {
    return c.json({ error: 'Cannot bind an empty AMS slot' }, 400);
  }
  if (slot.binding_mode === 'auto_rfid') {
    return c.json({ error: 'Cannot manually override an official RFID slot' }, 400);
  }

  const now = new Date().toISOString();
  const targetSpoolId = parsed.data.spool_id;
  const stmts: D1PreparedStatement[] = [];

  // 若当前槽位此前手绑了别的线轴，先解绑并归位
  if (slot.spool_id !== null && slot.spool_id !== targetSpoolId) {
    stmts.push(
      c.env.DB.prepare(
        `UPDATE spools
         SET status = 'opened',
             loc_printer_id = NULL, loc_ams_id = NULL,
             loc_printer = '无', loc_ams = '无', loc_slot = '无',
             updated_at = ?
         WHERE id = ? AND status = 'in_use'`,
      ).bind(now, slot.spool_id),
    );
  }

  if (targetSpoolId === null) {
    stmts.push(
      c.env.DB.prepare(
        `UPDATE ams_slots
         SET spool_id = NULL, binding_mode = 'none', updated_at = ?
         WHERE printer_id = ? AND ams_id = ? AND slot_id = ?`,
      ).bind(now, printerId, amsId, slotId),
    );
    await c.env.DB.batch(stmts);
    const updatedSlot = await c.env.DB.prepare(
      'SELECT * FROM ams_slots WHERE printer_id = ? AND ams_id = ? AND slot_id = ?',
    )
      .bind(printerId, amsId, slotId)
      .first();
    return c.json({ ok: true, slot: updatedSlot, spool: null });
  }

  const targetSpool = await c.env.DB.prepare(
    'SELECT id, status, opened_at FROM spools WHERE id = ?',
  )
    .bind(targetSpoolId)
    .first<{ id: number; status: string; opened_at: string | null }>();

  if (!targetSpool) {
    return c.json({ error: 'Target spool not found' }, 404);
  }
  if (targetSpool.status === 'empty') {
    return c.json({ error: 'Cannot bind an empty (finished) spool' }, 400);
  }

  const effectiveAmsName = slot.ams_name ?? amsId;
  const openedAt = targetSpool.opened_at ?? now;

  // 若目标线轴此前手绑在别的槽位，清理旧槽位
  stmts.push(
    c.env.DB.prepare(
      `UPDATE ams_slots
       SET spool_id = NULL, binding_mode = 'none', updated_at = ?
       WHERE spool_id = ? AND binding_mode = 'manual'
         AND NOT (printer_id = ? AND ams_id = ? AND slot_id = ?)`,
    ).bind(now, targetSpoolId, printerId, amsId, slotId),
  );

  // 绑定当前槽位并更新线轴三段式位置与状态
  stmts.push(
    c.env.DB.prepare(
      `UPDATE ams_slots
       SET spool_id = ?, binding_mode = 'manual', updated_at = ?
       WHERE printer_id = ? AND ams_id = ? AND slot_id = ?`,
    ).bind(targetSpoolId, now, printerId, amsId, slotId),
    c.env.DB.prepare(
      `UPDATE spools
       SET status = 'in_use',
           runout_confirmed = 0,
           runout_confirmed_at = NULL,
           loc_printer_id = ?, loc_ams_id = ?,
           loc_printer = ?, loc_ams = ?, loc_slot = ?,
           opened_at = ?, updated_at = ?
       WHERE id = ?`,
    ).bind(printerId, amsId, slot.printer_name, effectiveAmsName, slotId, openedAt, now, targetSpoolId),
  );

  await c.env.DB.batch(stmts);

  const [updatedSlot, updatedSpool] = await Promise.all([
    c.env.DB.prepare(
      'SELECT * FROM ams_slots WHERE printer_id = ? AND ams_id = ? AND slot_id = ?',
    )
      .bind(printerId, amsId, slotId)
      .first(),
    c.env.DB.prepare('SELECT * FROM spools WHERE id = ?').bind(targetSpoolId).first(),
  ]);

  return c.json({ ok: true, slot: updatedSlot, spool: updatedSpool });
});
