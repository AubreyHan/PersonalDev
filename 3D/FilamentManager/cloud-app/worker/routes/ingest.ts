import { Hono } from 'hono';
import { z } from 'zod';
import { requireIngestAuth } from '../middleware/auth';
import { handleHeartbeat, handleRfidScan, syncAmsSnapshot } from '../services/amsSync';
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
  tray_uuid: z.string().min(1),
  tag_uid: z.string().nullable().optional(),
  brand: z.string().nullable().optional(),
  material: z.string().nullable().optional(),
  sub_brand: z.string().nullable().optional(),
  tray_info_idx: z.string().nullable().optional(),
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

// Phase 3 实现
ingestRoutes.post('/print-job', (c) => c.json({ error: 'Not implemented (Phase 3)' }, 501));
