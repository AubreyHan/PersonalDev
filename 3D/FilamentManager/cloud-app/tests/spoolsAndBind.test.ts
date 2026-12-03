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
const ZERO_UUID = '00000000000000000000000000000000';
const OFFICIAL_UUID = 'D1E2F3A4B5C60001D1E2F3A4B5C60001';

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

describe('Phase 2.2: Spools CRUD, Custom Naming & Manual Non-Bambu Slot Binding', () => {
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

  it('batch creates 3 non-Bambu spools and supports manual bind + auto-unbind when AMS slot empties', async () => {
    const createRes = await SELF.fetch('https://example.com/api/spools', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        brand: 'eSUN',
        material: 'PLA',
        sub_brand: 'PLA+',
        color_name: '冷白',
        color_hex: '#FFFFFF',
        initial_weight_g: 1000,
        quantity: 3,
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      spools: Array<{ id: number; spool_code: string; is_official: number; status: string; color_hex: string }>;
    };
    expect(created.spools.length).toBe(3);
    expect(new Set(created.spools.map((s) => s.spool_code)).size).toBe(3);
    expect(created.spools[0].is_official).toBe(0);
    expect(created.spools[0].color_hex).toBe('FFFFFFFF');
    const targetSpoolId = created.spools[0].id;

    // Edge reports slot 6 has a non-RFID white PLA spool
    await postIngest('/ams-snapshot', {
      printer_serial: PRINTER_SERIAL,
      printer_name: 'P3C',
      ams_units: [{ ams_id: 'AMS-0', slot_count: 7, temp: 25, humidity: 22 }],
      slots: [
        {
          ams_id: 'AMS-0',
          slot_id: '6',
          is_empty: false,
          tray_uuid: ZERO_UUID,
          material: 'PLA',
          color_hex: 'FFFFFFFF',
          remain_pct: -1,
        },
        { ams_id: 'AMS-0', slot_id: '7', is_empty: true },
      ],
    });

    // Manually bind spool #1 to slot 6
    const bindRes = await SELF.fetch(
      `https://example.com/api/printers/${PRINTER_SERIAL}/slots/AMS-0/6/bind`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ spool_id: targetSpoolId }),
      },
    );
    expect(bindRes.status).toBe(200);
    const bound = (await bindRes.json()) as {
      spool: { status: string; loc_printer: string; loc_ams: string; loc_slot: string; opened_at: string | null };
    };
    expect(bound.spool.status).toBe('in_use');
    expect(bound.spool.loc_printer).toBe('P3C');
    expect(bound.spool.loc_ams).toBe('AMS 3P');
    expect(bound.spool.loc_slot).toBe('6');
    expect(bound.spool.opened_at).toBeTruthy();

    // Subsequent snapshot still showing non-RFID PLA in slot 6 MUST preserve manual binding
    await postIngest('/ams-snapshot', {
      printer_serial: PRINTER_SERIAL,
      printer_name: 'P3C',
      ams_units: [{ ams_id: 'AMS-0', slot_count: 7 }],
      slots: [
        { ams_id: 'AMS-0', slot_id: '6', is_empty: false, tray_uuid: ZERO_UUID, material: 'PLA', color_hex: 'FFFFFFFF' },
        { ams_id: 'AMS-0', slot_id: '7', is_empty: true },
      ],
    });
    const stillInUse = await env.DB
      .prepare('SELECT status, loc_slot FROM spools WHERE id = ?')
      .bind(targetSpoolId)
      .first<{ status: string; loc_slot: string }>();
    expect(stillInUse).toEqual({ status: 'in_use', loc_slot: '6' });

    // Slot 6 becomes empty -> auto unbind and reset to 无/无/无 & opened
    await postIngest('/ams-snapshot', {
      printer_serial: PRINTER_SERIAL,
      printer_name: 'P3C',
      ams_units: [{ ams_id: 'AMS-0', slot_count: 7 }],
      slots: [
        { ams_id: 'AMS-0', slot_id: '6', is_empty: true },
        { ams_id: 'AMS-0', slot_id: '7', is_empty: true },
      ],
    });
    const afterEmpty = await env.DB
      .prepare('SELECT status, loc_printer_id, loc_ams_id, loc_printer, loc_ams, loc_slot FROM spools WHERE id = ?')
      .bind(targetSpoolId)
      .first<Record<string, unknown>>();
    expect(afterEmpty).toEqual({
      status: 'opened',
      loc_printer_id: null,
      loc_ams_id: null,
      loc_printer: '无',
      loc_ams: '无',
      loc_slot: '无',
    });
  });

  it('renaming printer & AMS immediately updates existing inventory and resists overwrite by later edge snapshots', async () => {
    await postIngest('/ams-snapshot', {
      printer_serial: PRINTER_SERIAL,
      printer_name: 'P3C',
      ams_units: [{ ams_id: 'AMS-0', slot_count: 7 }],
      slots: [
        {
          ams_id: 'AMS-0',
          slot_id: '1',
          is_empty: false,
          tray_uuid: OFFICIAL_UUID,
          material: 'PETG',
          sub_brand: 'PETG HF',
          color_hex: '000000FF',
          tray_weight_g: 1000,
          remain_pct: 90,
        },
      ],
    });

    // Rename printer -> immediately updates existing spool loc_printer
    const renamePrinter = await SELF.fetch(`https://example.com/api/printers/${PRINTER_SERIAL}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ name: '书房 P3C' }),
    });
    expect(renamePrinter.status).toBe(200);
    expect(await renamePrinter.json()).toEqual({
      ok: true,
      name: '书房 P3C',
      updated_spools_count: 1,
    });

    // Rename AMS -> immediately updates existing spool loc_ams
    const renameAms = await SELF.fetch(`https://example.com/api/printers/${PRINTER_SERIAL}/ams/AMS-0`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ name: '顶部7槽仓' }),
    });
    expect(renameAms.status).toBe(200);
    expect(await renameAms.json()).toEqual({
      ok: true,
      name: '顶部7槽仓',
      updated_spools_count: 1,
    });

    // Verify existing DB spool was updated immediately without any new edge snapshot
    const immediateSpool = await env.DB
      .prepare('SELECT loc_printer, loc_ams, loc_slot FROM spools WHERE tray_uuid = ?')
      .bind(OFFICIAL_UUID)
      .first<{ loc_printer: string; loc_ams: string; loc_slot: string }>();
    expect(immediateSpool).toEqual({
      loc_printer: '书房 P3C',
      loc_ams: '顶部7槽仓',
      loc_slot: '1',
    });

    // Edge sends a new snapshot with its default name "P3C" -> MUST NOT overwrite custom names
    await postIngest('/ams-snapshot', {
      printer_serial: PRINTER_SERIAL,
      printer_name: 'P3C',
      ams_units: [{ ams_id: 'AMS-0', slot_count: 7 }],
      slots: [
        {
          ams_id: 'AMS-0',
          slot_id: '2',
          is_empty: false,
          tray_uuid: OFFICIAL_UUID,
          material: 'PETG',
          sub_brand: 'PETG HF',
          color_hex: '000000FF',
          tray_weight_g: 1000,
          remain_pct: 88,
        },
      ],
    });

    const listRes = await SELF.fetch('https://example.com/api/spools', { headers: { cookie } });
    const listData = (await listRes.json()) as {
      spools: Array<{ loc_printer: string; loc_ams: string; loc_slot: string }>;
    };
    expect(listData.spools[0].loc_printer).toBe('书房 P3C');
    expect(listData.spools[0].loc_ams).toBe('顶部7槽仓');
    expect(listData.spools[0].loc_slot).toBe('2');
  });

  it('flags weight_drift_warning when >15% drift, logs manual calibration & supports align_with_ams', async () => {
    await postIngest('/ams-snapshot', {
      printer_serial: PRINTER_SERIAL,
      printer_name: 'P3C',
      ams_units: [{ ams_id: 'AMS-0', slot_count: 7 }],
      slots: [
        {
          ams_id: 'AMS-0',
          slot_id: '1',
          is_empty: false,
          tray_uuid: OFFICIAL_UUID,
          material: 'PLA',
          color_hex: '123456FF',
          tray_weight_g: 1000,
          remain_pct: 80,
        },
      ],
    });

    // AMS later reports 50% (500g) while ledger is still 800g -> drift = 30% > 15%
    await postIngest('/ams-snapshot', {
      printer_serial: PRINTER_SERIAL,
      printer_name: 'P3C',
      ams_units: [{ ams_id: 'AMS-0', slot_count: 7 }],
      slots: [
        {
          ams_id: 'AMS-0',
          slot_id: '1',
          is_empty: false,
          tray_uuid: OFFICIAL_UUID,
          material: 'PLA',
          color_hex: '123456FF',
          tray_weight_g: 1000,
          remain_pct: 50,
        },
      ],
    });

    const listRes = await SELF.fetch('https://example.com/api/spools', { headers: { cookie } });
    const listData = (await listRes.json()) as {
      spools: Array<{ id: number; remaining_weight_g: number; ams_est_g: number; weight_drift_warning: boolean }>;
    };
    const sp = listData.spools[0];
    expect(sp.remaining_weight_g).toBe(800);
    expect(sp.ams_est_g).toBe(500);
    expect(sp.weight_drift_warning).toBe(true);

    // Manual calibration to 520g writes spool_weight_logs
    const calRes = await SELF.fetch(`https://example.com/api/spools/${sp.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ remaining_weight_g: 520 }),
    });
    expect(calRes.status).toBe(200);
    const calBody = (await calRes.json()) as { spool: { remaining_weight_g: number; weight_drift_warning: boolean } };
    expect(calBody.spool.remaining_weight_g).toBe(520);
    expect(calBody.spool.weight_drift_warning).toBe(false);

    // One-click align_with_ams sets remaining_weight_g to 500g
    const alignRes = await SELF.fetch(`https://example.com/api/spools/${sp.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ align_with_ams: true }),
    });
    expect(alignRes.status).toBe(200);
    const alignBody = (await alignRes.json()) as { spool: { remaining_weight_g: number } };
    expect(alignBody.spool.remaining_weight_g).toBe(500);

    // Detail endpoint includes weight logs (init, manual_calibrate, ams_align)
    const detailRes = await SELF.fetch(`https://example.com/api/spools/${sp.id}`, { headers: { cookie } });
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as { weight_logs: Array<{ reason: string; delta_g: number; after_weight_g: number }> };
    expect(detail.weight_logs.map((l) => l.reason)).toEqual(['ams_align', 'manual_calibrate', 'init']);
    // After aligning to 500g with no prints in between, back-propagation reconciles init to 500g
    expect(detail.weight_logs[0]).toMatchObject({ reason: 'ams_align', delta_g: -20, after_weight_g: 500 });
    expect(detail.weight_logs[1]).toMatchObject({ reason: 'manual_calibrate', delta_g: 0, after_weight_g: 500 });
    expect(detail.weight_logs[2]).toMatchObject({ reason: 'init', delta_g: 500, after_weight_g: 500 });
  });
});
