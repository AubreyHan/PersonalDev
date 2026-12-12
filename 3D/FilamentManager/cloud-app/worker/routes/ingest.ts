import { Hono } from 'hono';
import { z } from 'zod';
import { requireIngestAuth } from '../middleware/auth';
import { handleHeartbeat, handleRfidScan, syncAmsSnapshot } from '../services/amsSync';
import { getBambuCatalog } from '../services/bambuCatalog';
import { ingestPrintJob } from '../services/jobIngest';
import { handleFilamentRunoutEvent } from '../services/spoolReconcile';
import type { AppEnv } from '../types';

const amsUnitSchema = z.object({
  ams_id: z.string().min(1),
  slot_count: z.number().int().min(1).max(16).optional(),
  temp: z.number().nullable().optional(),
  humidity: z.number().int().nullable().optional(),
  dry_time: z.number().int().min(0).nullable().optional(),
});

const amsSlotSchema = z.object({
  ams_id: z.string().min(1),
  slot_id: z.union([z.string().min(1), z.number().int()]).transform((v) => String(v)),
  is_empty: z.boolean().optional(),
  tray_uuid: z.string().nullable().optional(),
  tag_uid: z.string().nullable().optional(),
  material: z.string().nullable().optional(),
  sub_brand: z.string().nullable().optional(),
  tray_info_idx: z.string().nullable().optional(),
  variant_id: z.string().nullable().optional(),
  color_name: z.string().nullable().optional(),
  color_hex: z.string().nullable().optional(),
  diameter_mm: z.number().positive().nullable().optional(),
  tray_weight_g: z.number().nonnegative().nullable().optional(),
  remain_pct: z.number().nullable().optional(),
  nozzle_temp_min: z.number().int().nullable().optional(),
  nozzle_temp_max: z.number().int().nullable().optional(),
  bed_temp: z.number().int().nullable().optional(),
  drying_temp: z.number().int().nullable().optional(),
  drying_time_h: z.number().int().nullable().optional(),
});

const amsSnapshotSchema = z.object({
  printer_serial: z.string().min(1),
  printer_name: z.string().min(1).max(40).optional(),
  printer_model: z.string().min(1).max(40).optional(),
  gcode_state: z.string().nullable().optional(),
  last_sync_error: z.string().nullable().optional(),
  ams_units: z.array(amsUnitSchema).optional(),
  slots: z.array(amsSlotSchema),
});

const heartbeatSchema = z.object({
  printer_serial: z.string().min(1),
  printer_name: z.string().min(1).max(40).optional(),
  printer_model: z.string().min(1).max(40).optional(),
  gcode_state: z.string().nullable().optional(),
  last_sync_error: z.string().nullable().optional(),
});

const rfidScanSchema = z.object({
  mode: z.enum(['register', 'lookup', 'finish']),
  overwrite: z.boolean().optional(),
  tray_uuid: z.string().min(1),
  tag_uid: z.string().nullable().optional(),
  brand: z.string().nullable().optional(),
  material: z.string().nullable().optional(),
  sub_brand: z.string().nullable().optional(),
  tray_info_idx: z.string().nullable().optional(),
  variant_id: z.string().nullable().optional(),
  color_name: z.string().nullable().optional(),
  color_hex: z.string().nullable().optional(),
  diameter_mm: z.number().positive().nullable().optional(),
  tray_weight_g: z.number().positive().nullable().optional(),
  spool_type: z.enum(['spooled', 'refill']).optional(),
  nozzle_temp_min: z.number().int().nullable().optional(),
  nozzle_temp_max: z.number().int().nullable().optional(),
  bed_temp: z.number().int().nullable().optional(),
  drying_temp: z.number().int().nullable().optional(),
  drying_time_h: z.number().int().nullable().optional(),
});

const printJobUsageSchema = z.object({
  ams_id: z.string().optional(),
  slot_id: z.union([z.string(), z.number().int()]).transform((v) => String(v)).optional(),
  tray_uuid: z.string().nullable().optional(),
  material: z.string().min(1),
  color_hex: z.string().nullable().optional(),
  planned_g: z.number().min(0),
  used_g: z.number().min(0).optional(),
  already_deducted: z.boolean().optional(),
  runout_dedup_key: z.string().max(255).nullable().optional(),
});

const printJobSchema = z.object({
  printer_serial: z.string().min(1),
  printer_name: z.string().min(1).max(40).optional(),
  printer_model: z.string().min(1).max(40).optional(),
  dedup_key: z.string().min(1).max(255),
  plate_name: z.string().min(1).max(255),
  gcode_file: z.string().max(512).optional(),
  status: z.enum(['finished', 'failed', 'cancelled']),
  progress_pct: z.number().min(0).max(100).default(100),
  duration_sec: z.number().min(0).default(0),
  usage_source: z.enum(['3mf', 'ams_estimate', 'manual']).default('3mf'),
  thumbnail: z.string().max(60_000).nullable().optional(),
  started_at: z.string().nullable().optional(),
  finished_at: z.string().min(1),
  usages: z.array(printJobUsageSchema),
});

const filamentRunoutSchema = z.object({
  printer_serial: z.string().min(1),
  tray_uuid: z.string().nullable().optional(),
  ams_id: z.string().nullable().optional(),
  slot_id: z.union([z.string(), z.number().int()]).transform((v) => String(v)).nullable().optional(),
  hms_code: z.string().nullable().optional(),
  reason: z.string().nullable().optional(),
  consumed_g_before_runout: z.number().min(0).nullable().optional(),
  runout_dedup_key: z.string().max(255).nullable().optional(),
});

export const ingestRoutes = new Hono<AppEnv>();
ingestRoutes.use('*', requireIngestAuth);

ingestRoutes.post('/ams-snapshot', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = amsSnapshotSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid AMS snapshot payload', issues: parsed.error.issues }, 400);
  }

  const result = await syncAmsSnapshot(c.env.DB, parsed.data);
  return c.json(result, 200);
});

ingestRoutes.post('/heartbeat', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = heartbeatSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid heartbeat payload', issues: parsed.error.issues }, 400);
  }

  const result = await handleHeartbeat(c.env.DB, parsed.data);
  return c.json(result, 200);
});

ingestRoutes.post('/rfid-scan', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = rfidScanSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid RFID scan payload', issues: parsed.error.issues }, 400);
  }

  const result = await handleRfidScan(c.env.DB, parsed.data);
  return c.json(result.body, result.status);
});

ingestRoutes.post('/print-job', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = printJobSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid print job payload', issues: parsed.error.issues }, 400);
  }

  const result = await ingestPrintJob(c.env.DB, parsed.data);
  return c.json(result.body, result.status);
});

ingestRoutes.post('/filament-runout', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = filamentRunoutSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid filament runout payload', issues: parsed.error.issues }, 400);
  }

  const result = await handleFilamentRunoutEvent(c.env.DB, parsed.data);
  return c.json(result.body, result.status);
});

async function loadUuidCacheItems(db: D1Database) {
  const rows = await db
    .prepare(
      `SELECT UPPER(TRIM(tray_uuid)) AS tray_uuid, spool_code
       FROM spools
       WHERE tray_uuid IS NOT NULL AND TRIM(tray_uuid) != ''
       ORDER BY id ASC`,
    )
    .all<{ tray_uuid: string; spool_code: string }>();
  return rows.results ?? [];
}

ingestRoutes.get('/uuids', async (c) => {
  const items = await loadUuidCacheItems(c.env.DB);
  if (c.req.query('format') === 'tsv') {
    const tsv = items.map((it) => `${it.tray_uuid}\t${it.spool_code}`).join('\n');
    return c.text(tsv, 200);
  }
  return c.json({ ok: true, count: items.length, items }, 200);
});

ingestRoutes.get('/bambu-catalog', async (c) => {
  const cat = await getBambuCatalog(c.env.DB, {
    forceRefresh: c.req.query('refresh') === '1',
  });
  const clientVer = (c.req.query('version') ?? '').trim().toLowerCase();
  const isUnchanged = Boolean(clientVer && clientVer === cat.version);

  if (c.req.query('format') === 'tsv') {
    if (isUnchanged) {
      return c.body(null, 304, {
        'X-Catalog-Version': cat.version,
        'X-Catalog-Count': String(cat.count),
      });
    }
    return c.text(cat.tsv, 200, {
      'X-Catalog-Version': cat.version,
      'X-Catalog-Count': String(cat.count),
    });
  }

  if (isUnchanged) {
    return c.json({ ok: true, unchanged: true, version: cat.version, count: cat.count }, 200);
  }
  return c.json(
    {
      ok: true,
      unchanged: false,
      version: cat.version,
      count: cat.count,
      updated_at: cat.updated_at,
      tsv: cat.tsv,
    },
    200,
  );
});

ingestRoutes.get('/sync-bundle', async (c) => {
  const [cat, items] = await Promise.all([
    getBambuCatalog(c.env.DB, {
      forceRefresh: c.req.query('refresh') === '1',
    }),
    loadUuidCacheItems(c.env.DB),
  ]);
  const clientVer = (c.req.query('version') ?? '').trim().toLowerCase();
  const catalogUnchanged = Boolean(clientVer && clientVer === cat.version);
  const uuidsTsv = items.map((it) => `${it.tray_uuid}\t${it.spool_code}`).join('\n');

  return c.json(
    {
      ok: true,
      catalog_version: cat.version,
      catalog_unchanged: catalogUnchanged,
      catalog_count: cat.count,
      ...(catalogUnchanged ? {} : { catalog_tsv: cat.tsv }),
      uuid_count: items.length,
      uuids_tsv: uuidsTsv,
    },
    200,
  );
});
