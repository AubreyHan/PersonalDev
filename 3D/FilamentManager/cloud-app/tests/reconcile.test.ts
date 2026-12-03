import { applyD1Migrations, env, SELF } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { D1Migration } from '@cloudflare/vitest-pool-workers';

declare global {
  namespace Cloudflare {
    interface Env {
      DB: D1Database;
      TEST_MIGRATIONS: D1Migration[];
      ADMIN_PASSWORD: string;
      JWT_SECRET: string;
      INGEST_API_TOKEN: string;
    }
  }
}

const PRINTER_SERIAL = '331L9A01B6B0709682';
const UUID_A = 'F1F2F3F40001F1F2F3F40001F1F20001';
const UUID_B = 'E1E2E3E40002E1E2E3E40002E1E20002';

async function loginAsAdmin(): Promise<string> {
  const res = await SELF.fetch('https://example.com/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: env.ADMIN_PASSWORD }),
  });
  const setCookie = res.headers.get('set-cookie') ?? '';
  const match = setCookie.match(/fm_session=([^;]+)/);
  if (!match) throw new Error('Missing session cookie');
  return `fm_session=${match[1]}`;
}

async function postIngest(path: string, body: unknown) {
  return SELF.fetch(`https://example.com/api/ingest${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${env.INGEST_API_TOKEN}`,
    },
    body: JSON.stringify(body),
  });
}

describe('Spool Negative Weight & Back-Propagation Reconcile Engine', () => {
  let cookie = '';

  beforeAll(async () => {
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  });

  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM print_job_usages'),
      env.DB.prepare('DELETE FROM print_jobs'),
      env.DB.prepare('DELETE FROM print_projects'),
      env.DB.prepare('DELETE FROM spool_weight_logs'),
      env.DB.prepare('DELETE FROM ams_slots'),
      env.DB.prepare('DELETE FROM spools'),
      env.DB.prepare('DELETE FROM ams_units'),
      env.DB.prepare('DELETE FROM printers'),
      env.DB.prepare('DELETE FROM app_config'),
    ]);
    cookie = await loginAsAdmin();
  });

  it('Scenario 1: positive remaining (+30g) runs out -> zeroes inventory & back-propagates history all the way to initial weight (220g)', async () => {
    // Old spool estimated at 250g (25% of 1000g)
    await postIngest('/ams-snapshot', {
      printer_serial: PRINTER_SERIAL,
      printer_name: 'P3C',
      ams_units: [{ ams_id: 'AMS-33', slot_count: 7 }],
      slots: [
        {
          ams_id: 'AMS-33',
          slot_id: '1',
          is_empty: false,
          tray_uuid: UUID_A,
          material: 'PLA',
          sub_brand: 'PLA Matte',
          color_hex: '0078BFFF',
          tray_weight_g: 1000,
          remain_pct: 25,
        },
      ],
    });

    // Print 3 jobs: 80g, 90g, 50g (total 220g -> ledger remaining = 30g)
    for (const [idx, g] of [
      [1, 80],
      [2, 90],
      [3, 50],
    ] as const) {
      await postIngest('/print-job', {
        printer_serial: PRINTER_SERIAL,
        dedup_key: `job-pos-${idx}`,
        plate_name: `Part_${idx}`,
        status: 'finished',
        progress_pct: 100,
        duration_sec: 1200,
        usage_source: '3mf',
        finished_at: `2026-12-03T10:0${idx}:00Z`,
        usages: [{ ams_id: 'AMS-33', slot_id: '1', tray_uuid: UUID_A, material: 'PLA Matte', color_hex: '0078BFFF', planned_g: g }],
      });
    }

    const before = await env.DB
      .prepare('SELECT id, initial_weight_g, remaining_weight_g FROM spools WHERE tray_uuid = ?')
      .bind(UUID_A)
      .first<{ id: number; initial_weight_g: number; remaining_weight_g: number }>();
    expect(before?.remaining_weight_g).toBe(30);

    // Printer reports filament runout via /api/ingest/filament-runout
    const runoutRes = await postIngest('/filament-runout', {
      printer_serial: PRINTER_SERIAL,
      tray_uuid: UUID_A,
      ams_id: 'AMS-33',
      slot_id: '1',
      hms_code: '07008011',
      reason: 'print_error_runout',
    });
    expect(runoutRes.status).toBe(200);
    const runoutBody = (await runoutRes.json()) as {
      ok: boolean;
      new_initial_weight_g: number;
      new_remaining_weight_g: number;
      reconcile_delta_g: number;
    };
    expect(runoutBody.new_initial_weight_g).toBe(220);
    expect(runoutBody.new_remaining_weight_g).toBe(0);
    expect(runoutBody.reconcile_delta_g).toBe(-30);

    // Spool is now empty, 0g, initial_weight_g corrected to 220g
    const after = await env.DB
      .prepare('SELECT status, initial_weight_g, remaining_weight_g, loc_printer FROM spools WHERE id = ?')
      .bind(before!.id)
      .first<Record<string, unknown>>();
    expect(after).toEqual({
      status: 'empty',
      initial_weight_g: 220,
      remaining_weight_g: 0,
      loc_printer: '无',
    });

    // Every historical log snapshot is back-propagated and mathematically consistent
    const logs = await env.DB
      .prepare('SELECT reason, delta_g, after_weight_g FROM spool_weight_logs WHERE spool_id = ? ORDER BY id ASC')
      .bind(before!.id)
      .all<{ reason: string; delta_g: number; after_weight_g: number }>();
    expect(logs.results).toEqual([
      { reason: 'init', delta_g: 220, after_weight_g: 220 },
      { reason: 'print_job', delta_g: -80, after_weight_g: 140 },
      { reason: 'print_job', delta_g: -90, after_weight_g: 50 },
      { reason: 'print_job', delta_g: -50, after_weight_g: 0 },
      { reason: 'reconcile_empty', delta_g: -30, after_weight_g: 0 },
    ]);

    // Repeat runout call is strictly idempotent
    const repeatRes = await postIngest('/filament-runout', {
      printer_serial: PRINTER_SERIAL,
      tray_uuid: UUID_A,
    });
    const repeatBody = (await repeatRes.json()) as { already_reconciled: boolean };
    expect(repeatBody.already_reconciled).toBe(true);
  });

  it('Scenario 2: allows negative remaining weight (-30g) during over-usage, then back-propagates initial capacity to 1030g when empty', async () => {
    await postIngest('/ams-snapshot', {
      printer_serial: PRINTER_SERIAL,
      printer_name: 'P3C',
      ams_units: [{ ams_id: 'AMS-33', slot_count: 7 }],
      slots: [
        {
          ams_id: 'AMS-33',
          slot_id: '2',
          is_empty: false,
          tray_uuid: UUID_B,
          material: 'PETG',
          color_hex: '000000FF',
          tray_weight_g: 1000,
          remain_pct: 100,
        },
      ],
    });

    // Confirm as full spool
    const sp = await env.DB
      .prepare('SELECT id FROM spools WHERE tray_uuid = ?')
      .bind(UUID_B)
      .first<{ id: number }>();
    await SELF.fetch(`https://example.com/api/spools/${sp!.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ confirm_weight: true }),
    });

    // Print 990g -> remaining = 10g; then 28g -> remaining = -18g; then 12g -> remaining = -30g
    for (const [idx, g] of [
      [1, 990],
      [2, 28],
      [3, 12],
    ] as const) {
      await postIngest('/print-job', {
        printer_serial: PRINTER_SERIAL,
        dedup_key: `job-neg-${idx}`,
        plate_name: `Big_${idx}`,
        status: 'finished',
        progress_pct: 100,
        duration_sec: 3600,
        usage_source: '3mf',
        finished_at: `2026-12-03T11:0${idx}:00Z`,
        usages: [{ ams_id: 'AMS-33', slot_id: '2', tray_uuid: UUID_B, material: 'PETG', color_hex: '000000FF', planned_g: g }],
      });
    }

    const negState = await env.DB
      .prepare('SELECT remaining_weight_g FROM spools WHERE id = ?')
      .bind(sp!.id)
      .first<{ remaining_weight_g: number }>();
    expect(negState?.remaining_weight_g).toBe(-30);

    // Trigger reconcile-empty (either via device or PWA manual button)
    const recRes = await SELF.fetch(`https://example.com/api/spools/${sp!.id}/reconcile-empty`, {
      method: 'POST',
      headers: { cookie },
    });
    expect(recRes.status).toBe(200);
    const recBody = (await recRes.json()) as {
      new_initial_weight_g: number;
      new_remaining_weight_g: number;
      reconcile_delta_g: number;
    };
    expect(recBody.new_initial_weight_g).toBe(1030);
    expect(recBody.new_remaining_weight_g).toBe(0);
    expect(recBody.reconcile_delta_g).toBe(30);

    const logs = await env.DB
      .prepare('SELECT reason, delta_g, after_weight_g FROM spool_weight_logs WHERE spool_id = ? ORDER BY id ASC')
      .bind(sp!.id)
      .all<{ reason: string; delta_g: number; after_weight_g: number }>();
    expect(logs.results).toEqual([
      { reason: 'init', delta_g: 1030, after_weight_g: 1030 },
      { reason: 'print_job', delta_g: -990, after_weight_g: 40 },
      { reason: 'print_job', delta_g: -28, after_weight_g: 12 },
      { reason: 'print_job', delta_g: -12, after_weight_g: 0 },
      { reason: 'reconcile_empty', delta_g: 30, after_weight_g: 0 },
    ]);
  });
});
