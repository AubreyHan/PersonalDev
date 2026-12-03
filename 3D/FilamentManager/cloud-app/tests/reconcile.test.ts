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

    // Security gate: BEFORE printer reports runout, manual reconcile-empty & status='empty' MUST be rejected with 400!
    const blockedRec = await SELF.fetch(`https://example.com/api/spools/${sp!.id}/reconcile-empty`, {
      method: 'POST',
      headers: { cookie },
    });
    expect(blockedRec.status).toBe(400);
    const blockedPatch = await SELF.fetch(`https://example.com/api/spools/${sp!.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ status: 'empty' }),
    });
    expect(blockedPatch.status).toBe(400);

    // Printer reports real runout -> sets runout_confirmed = 1 and reconciles initial_weight_g = a = 1030g
    const recRes = await postIngest('/filament-runout', {
      printer_serial: PRINTER_SERIAL,
      tray_uuid: UUID_B,
      ams_id: 'AMS-33',
      slot_id: '2',
      hms_code: '07008011',
    });
    expect(recRes.status).toBe(200);
    const recBody = (await recRes.json()) as {
      new_initial_weight_g: number;
      new_remaining_weight_g: number;
      total_consumed_g: number;
      reconcile_delta_g: number;
    };
    expect(recBody.new_initial_weight_g).toBe(1030);
    expect(recBody.total_consumed_g).toBe(1030);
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

  it('Scenario 3: mid-life AMS actual capacity discovery back-propagates initial & prior print remaining without touching print usage, then runout back-propagates again seamlessly', async () => {
    // 1. Used spool inserted into P3C initially reported as 100% (1000g)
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
          remain_pct: 100,
        },
      ],
    });

    // 2. Print Job 1 consumes 30g -> remaining = 970g
    await postIngest('/print-job', {
      printer_serial: PRINTER_SERIAL,
      dedup_key: 'mid-job-1',
      plate_name: 'Mid_Part_1',
      status: 'finished',
      progress_pct: 100,
      duration_sec: 1200,
      usage_source: '3mf',
      finished_at: '2026-12-03T12:00:00Z',
      usages: [{ ams_id: 'AMS-33', slot_id: '1', tray_uuid: UUID_A, material: 'PLA Matte', color_hex: '0078BFFF', planned_g: 30 }],
    });

    // 3. Rule 3: AMS discovers true capacity is 45% (450g of nominal 1000g) -> back-propagates initial to 480g, Job 1 after=450g, Job 1 usage remains 30g!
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
          remain_pct: 45,
        },
      ],
    });

    const spMid = await env.DB
      .prepare('SELECT id, nominal_weight_g, initial_weight_g, remaining_weight_g, weight_needs_verify FROM spools WHERE tray_uuid = ?')
      .bind(UUID_A)
      .first<{ id: number; nominal_weight_g: number; initial_weight_g: number; remaining_weight_g: number; weight_needs_verify: number }>();
    expect(spMid).toMatchObject({
      nominal_weight_g: 1000,
      initial_weight_g: 480,
      remaining_weight_g: 450,
      weight_needs_verify: 0,
    });

    // Verify Job 1 print_job_usages.used_g was NEVER altered
    const job1Usage = await env.DB
      .prepare("SELECT used_g FROM print_job_usages WHERE material_snapshot = 'PLA Matte'")
      .first<{ used_g: number }>();
    expect(job1Usage?.used_g).toBe(30);

    // 4. Print Job 2 (200g -> 250g) and Job 3 (260g -> -10g negative!)
    for (const [idx, g] of [
      [2, 200],
      [3, 260],
    ] as const) {
      await postIngest('/print-job', {
        printer_serial: PRINTER_SERIAL,
        dedup_key: `mid-job-${idx}`,
        plate_name: `Mid_Part_${idx}`,
        status: 'finished',
        progress_pct: 100,
        duration_sec: 1800,
        usage_source: '3mf',
        finished_at: `2026-12-03T13:0${idx}:00Z`,
        usages: [{ ams_id: 'AMS-33', slot_id: '1', tray_uuid: UUID_A, material: 'PLA Matte', color_hex: '0078BFFF', planned_g: g }],
      });
    }

    // 5. Rule 4: Physical runout -> penetrates through ams_init_sync and reconciles initial_weight_g to 30+200+260 = 490g!
    const runoutRes = await postIngest('/filament-runout', {
      printer_serial: PRINTER_SERIAL,
      tray_uuid: UUID_A,
      ams_id: 'AMS-33',
      slot_id: '1',
      hms_code: '07008011',
    });
    expect(runoutRes.status).toBe(200);

    const spEnd = await env.DB
      .prepare('SELECT status, nominal_weight_g, initial_weight_g, remaining_weight_g FROM spools WHERE id = ?')
      .bind(spMid!.id)
      .first<Record<string, unknown>>();
    expect(spEnd).toEqual({
      status: 'empty',
      nominal_weight_g: 1000,
      initial_weight_g: 490,
      remaining_weight_g: 0,
    });

    const finalLogs = await env.DB
      .prepare('SELECT reason, delta_g, after_weight_g FROM spool_weight_logs WHERE spool_id = ? ORDER BY id ASC')
      .bind(spMid!.id)
      .all<{ reason: string; delta_g: number; after_weight_g: number }>();
    expect(finalLogs.results).toEqual([
      { reason: 'init', delta_g: 490, after_weight_g: 490 },
      { reason: 'print_job', delta_g: -30, after_weight_g: 460 },
      { reason: 'ams_init_sync', delta_g: 0, after_weight_g: 460 },
      { reason: 'print_job', delta_g: -200, after_weight_g: 260 },
      { reason: 'print_job', delta_g: -260, after_weight_g: 0 },
      { reason: 'reconcile_empty', delta_g: 10, after_weight_g: 0 },
    ]);
  });

  it('Scenario 4: mid-print runout arriving BEFORE current print-job finishes automatically re-reconciles when print-job (and later usage edits) arrive', async () => {
    // 1. Spool enters AMS at 100%, prints small 1.63g job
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
          remain_pct: 100,
        },
      ],
    });

    await postIngest('/print-job', {
      printer_serial: PRINTER_SERIAL,
      dedup_key: 'sp002-small-1',
      plate_name: 'Small_Test',
      status: 'finished',
      progress_pct: 100,
      duration_sec: 300,
      usage_source: '3mf',
      finished_at: '2026-12-03T09:44:00Z',
      usages: [{ ams_id: 'AMS-33', slot_id: '1', tray_uuid: UUID_A, material: 'PLA Matte', color_hex: '0078BFFF', planned_g: 1.63 }],
    });

    // 2. Spool runs out mid-print during a 130g print BEFORE print-job finishes
    await postIngest('/filament-runout', {
      printer_serial: PRINTER_SERIAL,
      tray_uuid: UUID_A,
      ams_id: 'AMS-33',
      slot_id: '1',
      hms_code: '07008011',
    });

    const spMidRunout = await env.DB
      .prepare('SELECT id, status, initial_weight_g, remaining_weight_g FROM spools WHERE tray_uuid = ?')
      .bind(UUID_A)
      .first<{ id: number; status: string; initial_weight_g: number; remaining_weight_g: number }>();
    expect(spMidRunout).toMatchObject({ status: 'empty', initial_weight_g: 1.63, remaining_weight_g: 0 });

    // 3. The 130g print finally finishes and reports its usage -> Cloud MUST auto re-reconcile to 131.63g (NOT -130g!)
    const lateJobRes = await postIngest('/print-job', {
      printer_serial: PRINTER_SERIAL,
      dedup_key: 'sp002-big-2',
      plate_name: 'Big_Print_With_Runout',
      status: 'finished',
      progress_pct: 100,
      duration_sec: 7200,
      usage_source: '3mf',
      finished_at: '2026-12-03T13:15:00Z',
      usages: [{ ams_id: 'AMS-33', slot_id: '1', tray_uuid: UUID_A, material: 'PLA Matte', color_hex: '0078BFFF', planned_g: 130, used_g: 130 }],
    });
    expect(lateJobRes.status).toBe(201);
    const { job_id } = (await lateJobRes.json()) as { job_id: number };

    const spAfterLateJob = await env.DB
      .prepare('SELECT status, initial_weight_g, remaining_weight_g FROM spools WHERE id = ?')
      .bind(spMidRunout!.id)
      .first<Record<string, unknown>>();
    expect(spAfterLateJob).toEqual({
      status: 'empty',
      initial_weight_g: 131.63,
      remaining_weight_g: 0,
    });

    const logsAfterLateJob = await env.DB
      .prepare('SELECT reason, delta_g, after_weight_g FROM spool_weight_logs WHERE spool_id = ? ORDER BY id ASC')
      .bind(spMidRunout!.id)
      .all<{ reason: string; delta_g: number; after_weight_g: number }>();
    expect(logsAfterLateJob.results).toEqual([
      { reason: 'init', delta_g: 131.63, after_weight_g: 131.63 },
      { reason: 'print_job', delta_g: -1.63, after_weight_g: 130 },
      { reason: 'print_job', delta_g: -130, after_weight_g: 0 },
      { reason: 'reconcile_empty', delta_g: 130, after_weight_g: 0 },
    ]);

    // 4. Editing that job's usage from 130g -> 135g also auto re-reconciles empty spool to 136.63g
    const usageRow = await env.DB
      .prepare('SELECT id FROM print_job_usages WHERE job_id = ?')
      .bind(job_id)
      .first<{ id: number }>();
    const editRes = await SELF.fetch(`https://example.com/api/jobs/${job_id}/usages/${usageRow!.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ used_g: 135 }),
    });
    expect(editRes.status).toBe(200);

    const spAfterEdit = await env.DB
      .prepare('SELECT status, initial_weight_g, remaining_weight_g FROM spools WHERE id = ?')
      .bind(spMidRunout!.id)
      .first<Record<string, unknown>>();
    expect(spAfterEdit).toEqual({
      status: 'empty',
      initial_weight_g: 136.63,
      remaining_weight_g: 0,
    });
  });

  it('Scenario 5: instant mid-print runout with consumed_g_before_runout reconciles immediately, and subsequent print-job with already_deducted=true avoids double deduction', async () => {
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
          remain_pct: 100,
        },
        {
          ams_id: 'AMS-33',
          slot_id: '3',
          is_empty: false,
          tray_uuid: UUID_B,
          material: 'PLA',
          sub_brand: 'PLA Matte',
          color_hex: '0078BFFF',
          tray_weight_g: 1000,
          remain_pct: 50,
        },
      ],
    });

    // Previous small print of 1.63g on UUID_A
    await postIngest('/print-job', {
      printer_serial: PRINTER_SERIAL,
      dedup_key: 'inst-small-1',
      plate_name: 'Small_1',
      status: 'finished',
      progress_pct: 100,
      duration_sec: 180,
      usage_source: '3mf',
      finished_at: '2026-12-03T09:00:00Z',
      usages: [{ ams_id: 'AMS-33', slot_id: '1', tray_uuid: UUID_A, material: 'PLA Matte', color_hex: '0078BFFF', planned_g: 1.63 }],
    });

    // Mid-print runout arrives IMMEDIATELY with G-code exact consumed_g_before_runout = 130.42g
    const runoutKey = `${PRINTER_SERIAL}:big-subtask:runout:${UUID_A}`;
    const runoutRes = await postIngest('/filament-runout', {
      printer_serial: PRINTER_SERIAL,
      tray_uuid: UUID_A,
      ams_id: 'AMS-33',
      slot_id: '1',
      reason: 'auto_refill_exhausted',
      consumed_g_before_runout: 130.42,
      runout_dedup_key: runoutKey,
    });
    expect(runoutRes.status).toBe(200);
    const runoutBody = (await runoutRes.json()) as {
      new_initial_weight_g: number;
      new_remaining_weight_g: number;
      pre_settled_g: number;
    };
    expect(runoutBody.pre_settled_g).toBe(130.42);
    expect(runoutBody.new_initial_weight_g).toBe(132.05);
    expect(runoutBody.new_remaining_weight_g).toBe(0);

    // Duplicate runout delivery with same runout_dedup_key MUST remain idempotent (still 132.05g)
    const dupRunout = await postIngest('/filament-runout', {
      printer_serial: PRINTER_SERIAL,
      tray_uuid: UUID_A,
      ams_id: 'AMS-33',
      slot_id: '1',
      reason: 'auto_refill_exhausted',
      consumed_g_before_runout: 130.42,
      runout_dedup_key: runoutKey,
    });
    expect(dupRunout.status).toBe(200);

    const spAImmediate = await env.DB
      .prepare('SELECT id, status, runout_confirmed, initial_weight_g, remaining_weight_g FROM spools WHERE tray_uuid = ?')
      .bind(UUID_A)
      .first<Record<string, unknown>>();
    expect(spAImmediate).toMatchObject({
      status: 'empty',
      runout_confirmed: 1,
      initial_weight_g: 132.05,
      remaining_weight_g: 0,
    });

    // Later the print finishes: print-job records BOTH UUID_A (already_deducted=true) and UUID_B (69.58g)
    const finishRes = await postIngest('/print-job', {
      printer_serial: PRINTER_SERIAL,
      dedup_key: 'inst-big-2',
      plate_name: 'Big_AutoRefill_Part',
      status: 'finished',
      progress_pct: 100,
      duration_sec: 7200,
      usage_source: '3mf',
      finished_at: '2026-12-03T12:00:00Z',
      usages: [
        {
          ams_id: 'AMS-33',
          slot_id: '1',
          tray_uuid: UUID_A,
          material: 'PLA Matte',
          color_hex: '0078BFFF',
          planned_g: 130.42,
          used_g: 130.42,
          already_deducted: true,
          runout_dedup_key: runoutKey,
        },
        {
          ams_id: 'AMS-33',
          slot_id: '3',
          tray_uuid: UUID_B,
          material: 'PLA Matte',
          color_hex: '0078BFFF',
          planned_g: 69.58,
          used_g: 69.58,
        },
      ],
    });
    expect(finishRes.status).toBe(201);
    const { project_id, job_id } = (await finishRes.json()) as { project_id: number; job_id: number };

    // UUID_A MUST NOT be double-deducted (remains 132.05 / 0), and its pre-settled log now links ref_job_id!
    const spAFinal = await env.DB
      .prepare('SELECT status, initial_weight_g, remaining_weight_g FROM spools WHERE tray_uuid = ?')
      .bind(UUID_A)
      .first<Record<string, unknown>>();
    expect(spAFinal).toEqual({ status: 'empty', initial_weight_g: 132.05, remaining_weight_g: 0 });

    const linkedLog = await env.DB
      .prepare('SELECT ref_job_id, delta_g FROM spool_weight_logs WHERE runout_dedup_key = ?')
      .bind(runoutKey)
      .first<{ ref_job_id: number; delta_g: number }>();
    expect(linkedLog).toEqual({ ref_job_id: job_id, delta_g: -130.42 });

    // UUID_B deducted exactly 69.58g from 500g -> 430.42g
    const spBFinal = await env.DB
      .prepare('SELECT remaining_weight_g FROM spools WHERE tray_uuid = ?')
      .bind(UUID_B)
      .first<{ remaining_weight_g: number }>();
    expect(spBFinal?.remaining_weight_g).toBe(430.42);

    // Project summary shows full 200g total across both spools
    const projRes = await SELF.fetch(`https://example.com/api/projects/${project_id}`, {
      headers: { cookie },
    });
    const projBody = (await projRes.json()) as { project: { total_used_g: number } };
    expect(projBody.project.total_used_g).toBe(200);
  });
});
