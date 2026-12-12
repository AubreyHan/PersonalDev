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

const UUID_1 = 'A1B2C3D4E5F60001A1B2C3D4E5F60001';
const UUID_2 = 'B2C3D4E5F60002B2C3D4E5F600020002';
const UUID_3 = 'C3D4E5F60003C3D4E5F60003C3D40003';
const ZERO_UUID = '00000000000000000000000000000000';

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

function make7SlotSnapshot(
  overrides: Partial<Record<number, Record<string, unknown>>> = {},
  printer: { serial?: string; name?: string } = {},
) {
  const slots = Array.from({ length: 7 }, (_, i) => {
    const slotNum = i + 1;
    return {
      ams_id: 'AMS-0',
      slot_id: String(slotNum),
      is_empty: true,
      ...(overrides[slotNum] ?? {}),
    };
  });
  return {
    printer_serial: printer.serial ?? '331L9A01B6B0709682',
    printer_name: printer.name ?? 'P3C',
    printer_model: 'P3C',
    gcode_state: 'IDLE',
    ams_units: [{ ams_id: 'AMS-0', slot_count: 7, temp: 26.5, humidity: 24, dry_time: 0 }],
    slots,
  };
}

describe('Phase 2.1: AMS Full Snapshot Idempotent Sync Engine', () => {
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
  });

  it('Scenario 1 & 2: auto-upserts printer & AMS 3P 7 slots, creates spools with non-colliding SP codes, and stays strictly idempotent', async () => {
    const payload = make7SlotSnapshot({
      1: {
        is_empty: false,
        tray_uuid: UUID_1,
        material: 'PETG',
        sub_brand: 'PETG HF',
        color_hex: '000000FF',
        tray_weight_g: 1000,
        remain_pct: 86,
        nozzle_temp_min: 230,
        nozzle_temp_max: 260,
        bed_temp: 70,
        drying_temp: 65,
        drying_time_h: 8,
      },
      2: {
        is_empty: false,
        tray_uuid: UUID_2,
        material: 'PLA',
        sub_brand: 'PLA Matte',
        color_hex: 'FFFFFFFF',
        tray_weight_g: 1000,
        remain_pct: -1,
      },
    });

    const res1 = await postIngest('/ams-snapshot', payload);
    expect(res1.status).toBe(200);
    const data1 = (await res1.json()) as { created_spools: string[]; removed_spools: string[] };
    expect(data1.created_spools.length).toBe(2);
    expect(data1.created_spools[0]).toMatch(/^SP-\d{3,}$/);

    // Repeat identical snapshot 3 times -> no duplicates
    for (let i = 0; i < 3; i++) {
      const rep = await postIngest('/ams-snapshot', payload);
      expect(rep.status).toBe(200);
      const repData = (await rep.json()) as { created_spools: string[]; updated_spools: string[] };
      expect(repData.created_spools).toEqual([]);
      expect(repData.updated_spools).toEqual([]);
    }

    const spools = await env.DB.prepare('SELECT * FROM spools ORDER BY id ASC').all<Record<string, unknown>>();
    expect(spools.results.length).toBe(2);
    expect(spools.results[0].remaining_weight_g).toBe(860);
    expect(spools.results[0].weight_needs_verify).toBe(0);
    expect(spools.results[0].loc_printer).toBe('P3C');
    expect(spools.results[0].loc_ams).toBe('AMS 3P');
    expect(spools.results[0].loc_slot).toBe('1');
    expect(spools.results[0].status).toBe('in_use');

    // remain_pct = -1 falls back to 1000g and sets weight_needs_verify = 1
    expect(spools.results[1].remaining_weight_g).toBe(1000);
    expect(spools.results[1].weight_needs_verify).toBe(1);

    // Delete spool #1 and insert a new spool -> SP code is based on autoincrement id, never collides
    const deletedId = Number(spools.results[0].id);
    await env.DB.prepare('DELETE FROM spools WHERE id = ?').bind(deletedId).run();
    const res3 = await postIngest(
      '/ams-snapshot',
      make7SlotSnapshot({
        2: { is_empty: false, tray_uuid: UUID_2, material: 'PLA', color_hex: 'FFFFFFFF' },
        3: { is_empty: false, tray_uuid: UUID_3, material: 'ABS', color_hex: 'FF0000FF', remain_pct: 100 },
      }),
    );
    expect(res3.status).toBe(200);
    const data3 = (await res3.json()) as { created_spools: string[] };
    expect(data3.created_spools.length).toBe(1);
    expect(data3.created_spools[0]).not.toBe(spools.results[0].spool_code);
  });

  it('Scenario 3, 4, 5 & 6: unopened -> in_use sets opened_at, same-printer slot move, removal to 无/无/无 & opened, and empty slots[] safety', async () => {
    // Pre-register unopened spool via RFID scan endpoint
    const reg = await postIngest('/rfid-scan', {
      mode: 'register',
      tray_uuid: UUID_1,
      material: 'PETG',
      sub_brand: 'PETG HF',
      color_hex: '000000FF',
      tray_weight_g: 1000,
    });
    expect(reg.status).toBe(201);
    const regBody = (await reg.json()) as { spool: { id: number; status: string; opened_at: string | null } };
    expect(regBody.spool.status).toBe('unopened');
    expect(regBody.spool.opened_at).toBeNull();

    // Put into slot 1 -> transitions to in_use and stamps opened_at
    await postIngest(
      '/ams-snapshot',
      make7SlotSnapshot({
        1: { is_empty: false, tray_uuid: UUID_1, material: 'PETG', color_hex: '000000FF', remain_pct: 100 },
      }),
    );
    const afterLoad = await env.DB
      .prepare('SELECT status, opened_at, loc_slot FROM spools WHERE tray_uuid = ?')
      .bind(UUID_1)
      .first<{ status: string; opened_at: string | null; loc_slot: string }>();
    expect(afterLoad?.status).toBe('in_use');
    expect(afterLoad?.opened_at).toBeTruthy();
    expect(afterLoad?.loc_slot).toBe('1');
    const firstOpenedAt = afterLoad?.opened_at;

    // Move from slot 1 -> slot 5 on same printer
    await postIngest(
      '/ams-snapshot',
      make7SlotSnapshot({
        5: { is_empty: false, tray_uuid: UUID_1, material: 'PETG', color_hex: '000000FF', remain_pct: 95 },
      }),
    );
    const afterMove = await env.DB
      .prepare('SELECT status, opened_at, loc_slot, remaining_weight_g FROM spools WHERE tray_uuid = ?')
      .bind(UUID_1)
      .first<{ status: string; opened_at: string; loc_slot: string; remaining_weight_g: number }>();
    expect(afterMove?.status).toBe('in_use');
    expect(afterMove?.loc_slot).toBe('5');
    expect(afterMove?.opened_at).toBe(firstOpenedAt);
    // Ledger weight must NOT be overwritten by AMS remain%
    expect(afterMove?.remaining_weight_g).toBe(1000);

    // Scenario 6: Incomplete snapshot with slots: [] must NOT clear in-use spools
    const emptyRes = await postIngest('/ams-snapshot', {
      printer_serial: '331L9A01B6B0709682',
      printer_name: 'P3C',
      slots: [],
    });
    expect(emptyRes.status).toBe(200);
    const afterEmpty = await env.DB
      .prepare('SELECT status, loc_slot FROM spools WHERE tray_uuid = ?')
      .bind(UUID_1)
      .first<{ status: string; loc_slot: string }>();
    expect(afterEmpty?.status).toBe('in_use');
    expect(afterEmpty?.loc_slot).toBe('5');

    // Scenario 5: Remove from AMS -> status = opened, location = 无/无/无
    const removeRes = await postIngest('/ams-snapshot', make7SlotSnapshot({}));
    const removeBody = (await removeRes.json()) as { removed_spools: string[] };
    expect(removeBody.removed_spools.length).toBe(1);

    const afterRemove = await env.DB
      .prepare('SELECT status, loc_printer_id, loc_ams_id, loc_printer, loc_ams, loc_slot, opened_at FROM spools WHERE tray_uuid = ?')
      .bind(UUID_1)
      .first<Record<string, unknown>>();
    expect(afterRemove).toMatchObject({
      status: 'opened',
      loc_printer_id: null,
      loc_ams_id: null,
      loc_printer: '无',
      loc_ams: '无',
      loc_slot: '无',
      opened_at: firstOpenedAt,
    });
  });

  it('Scenario 7: empty spool remaining in AMS does NOT auto-revive until manually restored', async () => {
    await postIngest(
      '/ams-snapshot',
      make7SlotSnapshot({
        1: { is_empty: false, tray_uuid: UUID_1, material: 'PLA', color_hex: 'FFFFFFFF', remain_pct: 5 },
      }),
    );

    // Mark finished via rfid-scan finish mode
    const finRes = await postIngest('/rfid-scan', { mode: 'finish', tray_uuid: UUID_1 });
    expect(finRes.status).toBe(200);

    // Next AMS snapshot still sees the empty spool sitting in slot 1
    await postIngest(
      '/ams-snapshot',
      make7SlotSnapshot({
        1: { is_empty: false, tray_uuid: UUID_1, material: 'PLA', color_hex: 'FFFFFFFF', remain_pct: 5 },
      }),
    );

    const sp = await env.DB
      .prepare('SELECT id, status, loc_printer, loc_ams, loc_slot FROM spools WHERE tray_uuid = ?')
      .bind(UUID_1)
      .first<{ id: number; status: string; loc_printer: string; loc_ams: string; loc_slot: string }>();
    expect(sp?.status).toBe('empty');
    expect(sp?.loc_printer).toBe('无');

    // Printer API flags this slot as waiting for empty spool removal
    const cookie = await loginAsAdmin();
    const printersRes = await SELF.fetch('https://example.com/api/printers', {
      headers: { cookie },
    });
    const printersData = (await printersRes.json()) as {
      printers: Array<{ ams_units: Array<{ slots: Array<{ slot_id: string; is_empty_spool_waiting_removal: boolean }> }> }>;
    };
    const slot1 = printersData.printers[0].ams_units[0].slots.find((s) => s.slot_id === '1');
    expect(slot1?.is_empty_spool_waiting_removal).toBe(true);

    // User manually restores spool to opened -> next snapshot resumes auto in_use
    const restoreRes = await SELF.fetch(`https://example.com/api/spools/${sp!.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ status: 'opened' }),
    });
    expect(restoreRes.status).toBe(200);

    await postIngest(
      '/ams-snapshot',
      make7SlotSnapshot({
        1: { is_empty: false, tray_uuid: UUID_1, material: 'PLA', color_hex: 'FFFFFFFF', remain_pct: 5 },
      }),
    );
    const spAfterRestore = await env.DB
      .prepare('SELECT status, loc_slot FROM spools WHERE tray_uuid = ?')
      .bind(UUID_1)
      .first<{ status: string; loc_slot: string }>();
    expect(spAfterRestore?.status).toBe('in_use');
    expect(spAfterRestore?.loc_slot).toBe('1');
  });

  it('Scenario 8 & 9: cross-printer spool move clears old printer slot without stale overwrite, and printer rename preserves tracking via loc_printer_id', async () => {
    const printerA = { serial: 'SN-PRINTER-A', name: 'P3C-A' };
    const printerB = { serial: 'SN-PRINTER-B', name: 'P3C-B' };

    // Load UUID_1 on Printer A slot 1
    await postIngest(
      '/ams-snapshot',
      make7SlotSnapshot(
        { 1: { is_empty: false, tray_uuid: UUID_1, material: 'PETG', color_hex: '112233FF', remain_pct: 90 } },
        printerA,
      ),
    );

    // Move physically to Printer B slot 3 (Printer B snapshot arrives FIRST)
    await postIngest(
      '/ams-snapshot',
      make7SlotSnapshot(
        { 3: { is_empty: false, tray_uuid: UUID_1, material: 'PETG', color_hex: '112233FF', remain_pct: 90 } },
        printerB,
      ),
    );

    // Printer A old slot 1 must already be cleared
    const oldSlotA = await env.DB
      .prepare("SELECT is_empty, spool_id FROM ams_slots WHERE printer_id = ? AND ams_id = 'AMS-0' AND slot_id = '1'")
      .bind(printerA.serial)
      .first<{ is_empty: number; spool_id: number | null }>();
    expect(oldSlotA?.is_empty).toBe(1);
    expect(oldSlotA?.spool_id).toBeNull();

    // Now Printer A reports empty snapshot -> must NOT knock UUID_1 off Printer B!
    await postIngest('/ams-snapshot', make7SlotSnapshot({}, printerA));
    const spoolOnB = await env.DB
      .prepare('SELECT status, loc_printer_id, loc_printer, loc_slot FROM spools WHERE tray_uuid = ?')
      .bind(UUID_1)
      .first<Record<string, unknown>>();
    expect(spoolOnB).toEqual({
      status: 'in_use',
      loc_printer_id: printerB.serial,
      loc_printer: 'P3C-B',
      loc_slot: '3',
    });

    // Scenario 9: Rename Printer B via API, then pull spool out -> still accurately removed by loc_printer_id
    const cookie = await loginAsAdmin();
    const renameRes = await SELF.fetch(`https://example.com/api/printers/${printerB.serial}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ name: '书房主力机' }),
    });
    expect(renameRes.status).toBe(200);

    // Subsequent snapshot with empty slots on Printer B still cleanly moves spool to 无/无/无
    await postIngest('/ams-snapshot', make7SlotSnapshot({}, printerB));
    const afterRemoveB = await env.DB
      .prepare('SELECT status, loc_printer, loc_ams, loc_slot FROM spools WHERE tray_uuid = ?')
      .bind(UUID_1)
      .first<Record<string, unknown>>();
    expect(afterRemoveB).toEqual({
      status: 'opened',
      loc_printer: '无',
      loc_ams: '无',
      loc_slot: '无',
    });
  });

  it('handles heartbeat and rfid-scan lookup without mutating slots', async () => {
    const hb = await postIngest('/heartbeat', {
      printer_serial: '331L9A01B6B0709682',
      printer_name: 'P3C',
      gcode_state: 'RUNNING',
      last_sync_error: null,
    });
    expect(hb.status).toBe(200);

    const lookupMiss = await postIngest('/rfid-scan', { mode: 'lookup', tray_uuid: UUID_1 });
    expect(lookupMiss.status).toBe(200);
    expect(await lookupMiss.json()).toEqual({ ok: true, found: false, spool: null });

    const invalidZero = await postIngest('/rfid-scan', { mode: 'register', tray_uuid: ZERO_UUID });
    expect(invalidZero.status).toBe(400);
  });

  it('auto-corrects weight on first real AMS measurement (<100%) for newly discovered used spools, and locks weight after confirm_weight', async () => {
    // 1. Used spool from another printer inserted into P3C -> P3C initially reports remain_pct=100
    await postIngest(
      '/ams-snapshot',
      make7SlotSnapshot({
        1: { is_empty: false, tray_uuid: UUID_1, material: 'PLA', color_hex: '0078BFFF', tray_weight_g: 1000, remain_pct: 100 },
        2: { is_empty: false, tray_uuid: UUID_2, material: 'PLA', color_hex: 'FFFFFFFF', tray_weight_g: 1000, remain_pct: 100 },
      }),
    );

    const init1 = await env.DB
      .prepare('SELECT id, remaining_weight_g, weight_needs_verify FROM spools WHERE tray_uuid = ?')
      .bind(UUID_1)
      .first<{ id: number; remaining_weight_g: number; weight_needs_verify: number }>();
    const init2 = await env.DB
      .prepare('SELECT id, remaining_weight_g, weight_needs_verify FROM spools WHERE tray_uuid = ?')
      .bind(UUID_2)
      .first<{ id: number; remaining_weight_g: number; weight_needs_verify: number }>();
    expect(init1?.weight_needs_verify).toBe(1);
    expect(init2?.weight_needs_verify).toBe(1);

    // Confirm spool 2 as genuinely full via API -> clears weight_needs_verify
    const cookie = await loginAsAdmin();
    const confirmRes = await SELF.fetch(`https://example.com/api/spools/${init2!.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ confirm_weight: true }),
    });
    expect(confirmRes.status).toBe(200);

    // 2. AMS pulls filament and reports true estimates: spool 1 -> 45%, spool 2 -> 95%
    await postIngest(
      '/ams-snapshot',
      make7SlotSnapshot({
        1: { is_empty: false, tray_uuid: UUID_1, material: 'PLA', color_hex: '0078BFFF', tray_weight_g: 1000, remain_pct: 45 },
        2: { is_empty: false, tray_uuid: UUID_2, material: 'PLA', color_hex: 'FFFFFFFF', tray_weight_g: 1000, remain_pct: 95 },
      }),
    );

    // Spool 1 auto-corrects to 450g and clears weight_needs_verify; spool 2 keeps 1000g (confirmed)
    const after1 = await env.DB
      .prepare('SELECT remaining_weight_g, weight_needs_verify FROM spools WHERE id = ?')
      .bind(init1!.id)
      .first<{ remaining_weight_g: number; weight_needs_verify: number }>();
    const after2 = await env.DB
      .prepare('SELECT remaining_weight_g, weight_needs_verify FROM spools WHERE id = ?')
      .bind(init2!.id)
      .first<{ remaining_weight_g: number; weight_needs_verify: number }>();
    expect(after1).toEqual({ remaining_weight_g: 450, weight_needs_verify: 0 });
    expect(after2).toEqual({ remaining_weight_g: 1000, weight_needs_verify: 0 });

    // 3. Subsequent AMS estimate drop (45% -> 40%) does NOT overwrite spool 1 ledger anymore
    await postIngest(
      '/ams-snapshot',
      make7SlotSnapshot({
        1: { is_empty: false, tray_uuid: UUID_1, material: 'PLA', color_hex: '0078BFFF', tray_weight_g: 1000, remain_pct: 40 },
      }),
    );
    const locked1 = await env.DB
      .prepare('SELECT remaining_weight_g, ams_remain_pct FROM spools WHERE id = ?')
      .bind(init1!.id)
      .first<{ remaining_weight_g: number; ams_remain_pct: number }>();
    expect(locked1).toEqual({ remaining_weight_g: 450, ams_remain_pct: 40 });
  });

  it('auto-backfills tray_uuid for manually checked-in Bambu TPU 75A (2.85mm) on first AMS load and stays idempotent', async () => {
    const cookie = await loginAsAdmin();
    const createRes = await SELF.fetch('https://example.com/api/spools', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        brand: 'Bambu Lab',
        material: 'TPU',
        sub_brand: 'TPU 75A (2.85mm)',
        tray_info_idx: 'GFU06',
        color_name: '黑色',
        color_hex: '#000000',
        diameter_mm: 2.85,
        spool_type: 'spooled',
        tare_weight_g: 250,
        initial_weight_g: 1000,
        status: 'unopened',
        nozzle_temp_min: 200,
        nozzle_temp_max: 250,
        bed_temp: 35,
        drying_temp: 70,
        drying_time_h: 8,
        notes: '手动预入库',
      }),
    });
    expect(createRes.status).toBe(201);
    const createdBody = (await createRes.json()) as {
      spools: Array<{ id: number; spool_code: string; tray_uuid: string | null; is_official: number }>;
    };
    const manualSpool = createdBody.spools[0];
    expect(manualSpool.tray_uuid).toBeNull();
    expect(manualSpool.is_official).toBe(1);

    // First AMS insertion with RFID UUID read (MQTT sends shorter sub_brand & omits diameter_mm)
    const snap1 = await postIngest(
      '/ams-snapshot',
      make7SlotSnapshot({
        1: {
          is_empty: false,
          tray_uuid: UUID_1,
          tag_uid: 'ABCD1234',
          material: 'TPU',
          sub_brand: 'TPU 75A',
          tray_info_idx: 'GFU06',
          color_hex: '000000FF',
          remain_pct: 96,
          nozzle_temp_min: 220,
          nozzle_temp_max: 245,
          bed_temp: 40,
        },
      }),
    );
    expect(snap1.status).toBe(200);
    const snap1Body = (await snap1.json()) as {
      created_spools: string[];
      backfilled_spools: string[];
      updated_spools: string[];
    };
    expect(snap1Body.created_spools).toEqual([]);
    expect(snap1Body.backfilled_spools).toEqual([manualSpool.spool_code]);
    expect(snap1Body.updated_spools).toContain(manualSpool.spool_code);

    const spoolsCount = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM spools').first<{ cnt: number }>();
    expect(spoolsCount?.cnt).toBe(1);

    const updated = await env.DB
      .prepare(
        `SELECT tray_uuid, tag_uid, is_official, status, opened_at, loc_slot,
                remaining_weight_g, nozzle_temp_min, nozzle_temp_max, bed_temp, diameter_mm, ams_remain_pct
         FROM spools WHERE id = ?`,
      )
      .bind(manualSpool.id)
      .first<Record<string, unknown>>();
    expect(updated).toMatchObject({
      tray_uuid: UUID_1,
      tag_uid: 'ABCD1234',
      is_official: 1,
      status: 'in_use',
      loc_slot: '1',
      remaining_weight_g: 1000,
      nozzle_temp_min: 200,
      nozzle_temp_max: 250,
      bed_temp: 35,
      diameter_mm: 2.85,
      ams_remain_pct: 96,
    });
    expect(updated?.opened_at).toBeTruthy();

    const slot1 = await env.DB
      .prepare("SELECT binding_mode, tray_uuid, spool_id FROM ams_slots WHERE ams_id = 'AMS-0' AND slot_id = '1'")
      .first<{ binding_mode: string; tray_uuid: string; spool_id: number }>();
    expect(slot1).toEqual({
      binding_mode: 'auto_rfid',
      tray_uuid: UUID_1,
      spool_id: manualSpool.id,
    });

    // Repeat snapshot stays idempotent (no duplicate, no redundant backfill)
    const snap2 = await postIngest(
      '/ams-snapshot',
      make7SlotSnapshot({
        1: {
          is_empty: false,
          tray_uuid: UUID_1,
          tag_uid: 'ABCD1234',
          material: 'TPU',
          sub_brand: 'TPU 75A',
          tray_info_idx: 'GFU06',
          color_hex: '000000FF',
          remain_pct: 96,
        },
      }),
    );
    const snap2Body = (await snap2.json()) as {
      created_spools: string[];
      backfilled_spools: string[];
      updated_spools: string[];
    };
    expect(snap2Body.created_spools).toEqual([]);
    expect(snap2Body.backfilled_spools).toEqual([]);
    expect(snap2Body.updated_spools).toEqual([]);
  });

  it('POST /api/spools marks 拓竹/Bambu brands as is_official=1 and backfills tray_info_idx & tray_uuid on AMS load', async () => {
    const cookie = await loginAsAdmin();
    const createRes = await SELF.fetch('https://example.com/api/spools', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        brand: '拓竹',
        material: 'PLA',
        sub_brand: 'PLA Matte',
        color_hex: '#000000',
        initial_weight_g: 1000,
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      spools: Array<{ id: number; spool_code: string; is_official: number; color_name: string }>;
    };
    expect(created.spools[0].is_official).toBe(1);
    expect(created.spools[0].color_name).toBe('炭黑');

    const res = await postIngest(
      '/ams-snapshot',
      make7SlotSnapshot({
        2: {
          is_empty: false,
          tray_uuid: UUID_2,
          material: 'PLA',
          sub_brand: 'PLA Matte',
          tray_info_idx: 'GFA01',
          color_hex: '000000FF',
          remain_pct: 100,
        },
      }),
    );
    const body = (await res.json()) as { created_spools: string[]; backfilled_spools: string[] };
    expect(body.created_spools).toEqual([]);
    expect(body.backfilled_spools).toEqual([created.spools[0].spool_code]);

    const row = await env.DB
      .prepare('SELECT tray_uuid, tray_info_idx, is_official FROM spools WHERE id = ?')
      .bind(created.spools[0].id)
      .first<{ tray_uuid: string; tray_info_idx: string; is_official: number }>();
    expect(row).toEqual({
      tray_uuid: UUID_2,
      tray_info_idx: 'GFA01',
      is_official: 1,
    });
  });

  it('claims multiple identical manual Bambu spools deterministically FIFO in the same AMS snapshot without collision', async () => {
    const cookie = await loginAsAdmin();
    const createRes = await SELF.fetch('https://example.com/api/spools', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        brand: 'Bambu Lab',
        material: 'PLA',
        sub_brand: 'PLA Basic',
        color_hex: '#000000',
        initial_weight_g: 1000,
        quantity: 2,
      }),
    });
    const created = (await createRes.json()) as { spools: Array<{ id: number; spool_code: string }> };
    expect(created.spools.length).toBe(2);

    const res = await postIngest(
      '/ams-snapshot',
      make7SlotSnapshot({
        1: {
          is_empty: false,
          tray_uuid: UUID_1,
          material: 'PLA',
          sub_brand: 'PLA Basic',
          tray_info_idx: 'GFA00',
          color_hex: '000000FF',
        },
        2: {
          is_empty: false,
          tray_uuid: UUID_2,
          material: 'PLA',
          sub_brand: 'PLA Basic',
          tray_info_idx: 'GFA00',
          color_hex: '000000FF',
        },
      }),
    );
    const body = (await res.json()) as { created_spools: string[]; backfilled_spools: string[] };
    expect(body.created_spools).toEqual([]);
    expect(body.backfilled_spools).toEqual([created.spools[0].spool_code, created.spools[1].spool_code]);

    const rows = await env.DB
      .prepare('SELECT id, tray_uuid, loc_slot FROM spools ORDER BY id ASC')
      .all<{ id: number; tray_uuid: string; loc_slot: string }>();
    expect(rows.results).toEqual([
      { id: created.spools[0].id, tray_uuid: UUID_1, loc_slot: '1' },
      { id: created.spools[1].id, tray_uuid: UUID_2, loc_slot: '2' },
    ]);
  });

  it('prioritizes pre-existing manual slot binding when upgrading to auto_rfid and backfills that exact spool', async () => {
    const cookie = await loginAsAdmin();
    // Create 2 identical Bambu PLA Basic Black spools (spool #1 unopened, spool #2 manually bound to slot 3)
    const createRes = await SELF.fetch('https://example.com/api/spools', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        brand: 'Bambu Lab',
        material: 'PLA',
        sub_brand: 'PLA Basic',
        color_hex: '#000000',
        initial_weight_g: 1000,
        quantity: 2,
      }),
    });
    const created = (await createRes.json()) as { spools: Array<{ id: number; spool_code: string }> };
    const [spool1, spool2] = created.spools;

    // Non-RFID slot 3 first appears, user binds spool2 manually to slot 3
    await postIngest(
      '/ams-snapshot',
      make7SlotSnapshot({
        3: { is_empty: false, tray_uuid: ZERO_UUID, material: 'PLA', color_hex: '000000FF' },
      }),
    );
    const bindRes = await SELF.fetch('https://example.com/api/printers/331L9A01B6B0709682/slots/AMS-0/3/bind', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ spool_id: spool2.id }),
    });
    expect(bindRes.status).toBe(200);

    // Next snapshot reads RFID UUID_3 on slot 3 -> must backfill spool2 (not spool1!) and upgrade binding_mode
    const snapRes = await postIngest(
      '/ams-snapshot',
      make7SlotSnapshot({
        3: {
          is_empty: false,
          tray_uuid: UUID_3,
          material: 'PLA',
          sub_brand: 'PLA Basic',
          tray_info_idx: 'GFA00',
          color_hex: '000000FF',
          remain_pct: 99,
        },
      }),
    );
    const snapBody = (await snapRes.json()) as { backfilled_spools: string[]; created_spools: string[] };
    expect(snapBody.created_spools).toEqual([]);
    expect(snapBody.backfilled_spools).toEqual([spool2.spool_code]);

    const s1 = await env.DB.prepare('SELECT tray_uuid, status FROM spools WHERE id = ?').bind(spool1.id).first();
    const s2 = await env.DB.prepare('SELECT tray_uuid, status, loc_slot FROM spools WHERE id = ?').bind(spool2.id).first();
    expect(s1).toEqual({ tray_uuid: null, status: 'unopened' });
    expect(s2).toEqual({ tray_uuid: UUID_3, status: 'in_use', loc_slot: '3' });

    const slot3 = await env.DB
      .prepare("SELECT binding_mode, spool_id, tray_uuid FROM ams_slots WHERE ams_id = 'AMS-0' AND slot_id = '3'")
      .first();
    expect(slot3).toEqual({ binding_mode: 'auto_rfid', spool_id: spool2.id, tray_uuid: UUID_3 });
  });

  it('does NOT hijack third-party brands, mismatched series/diameters/colors, or empty spools', async () => {
    const cookie = await loginAsAdmin();
    // 1. Third-party eSUN PLA Black
    await SELF.fetch('https://example.com/api/spools', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        brand: 'eSUN',
        material: 'PLA',
        sub_brand: 'PLA Basic',
        color_hex: '#000000',
        initial_weight_g: 1000,
      }),
    });
    // 2. Bambu PLA Matte Black
    await SELF.fetch('https://example.com/api/spools', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        brand: 'Bambu Lab',
        material: 'PLA',
        sub_brand: 'PLA Matte',
        color_hex: '#000000',
        initial_weight_g: 1000,
      }),
    });
    // 3. Bambu TPU 75A (2.85mm) Black
    await SELF.fetch('https://example.com/api/spools', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        brand: 'Bambu Lab',
        material: 'TPU',
        sub_brand: 'TPU 75A (2.85mm)',
        tray_info_idx: 'GFU06',
        color_hex: '#000000',
        diameter_mm: 2.85,
        initial_weight_g: 1000,
      }),
    });
    // 4. Empty Bambu PLA Basic Black (cannot be revived/hijacked)
    const emptyRes = await SELF.fetch('https://example.com/api/spools', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        brand: 'Bambu Lab',
        material: 'PLA',
        sub_brand: 'PLA Basic',
        color_hex: '#000000',
        initial_weight_g: 1000,
        status: 'opened',
      }),
    });
    const emptyId = ((await emptyRes.json()) as { spools: Array<{ id: number }> }).spools[0].id;
    await env.DB.prepare("UPDATE spools SET status = 'empty' WHERE id = ?").bind(emptyId).run();

    // Load: slot 1 = Bambu PLA Basic Black, slot 2 = TPU 95A HF (1.75mm) Black, slot 3 = TPU 75A Red
    const snapRes = await postIngest(
      '/ams-snapshot',
      make7SlotSnapshot({
        1: {
          is_empty: false,
          tray_uuid: UUID_1,
          material: 'PLA',
          sub_brand: 'PLA Basic',
          tray_info_idx: 'GFA00',
          color_hex: '000000FF',
        },
        2: {
          is_empty: false,
          tray_uuid: UUID_2,
          material: 'TPU',
          sub_brand: 'TPU 95A HF',
          tray_info_idx: 'GFU01',
          color_hex: '000000FF',
          diameter_mm: 1.75,
        },
        3: {
          is_empty: false,
          tray_uuid: UUID_3,
          material: 'TPU',
          sub_brand: 'TPU 75A (2.85mm)',
          tray_info_idx: 'GFU06',
          color_hex: 'E4002BFF',
          diameter_mm: 2.85,
        },
      }),
    );
    const snapBody = (await snapRes.json()) as { backfilled_spools: string[]; created_spools: string[] };
    // None of the 4 existing manual spools matched -> all 3 AMS slots create brand-new spools
    expect(snapBody.backfilled_spools).toEqual([]);
    expect(snapBody.created_spools.length).toBe(3);

    const untouched = await env.DB
      .prepare('SELECT id, brand, sub_brand, tray_uuid FROM spools WHERE id <= 4 ORDER BY id ASC')
      .all<{ id: number; brand: string; sub_brand: string; tray_uuid: string | null }>();
    for (const row of untouched.results) {
      expect(row.tray_uuid).toBeNull();
    }
  });

  it('rfid-scan overwrite=true deletes old spool (and unbinds AMS slot) and assigns a new spool_code', async () => {
    const firstRes = await postIngest('/rfid-scan', {
      mode: 'register',
      tray_uuid: UUID_1,
      tag_uid: 'B79EEF2A',
      material: 'PETG',
      sub_brand: 'PETG HF',
      tray_info_idx: 'GFG02',
      variant_id: 'G02-G2',
      color_hex: '39541AFF',
      tray_weight_g: 1000,
    });
    expect(firstRes.status).toBe(201);
    const firstBody = (await firstRes.json()) as {
      ok: boolean;
      already_exists: boolean;
      spool: { id: number; spool_code: string; color_name: string };
    };
    expect(firstBody.ok).toBe(true);
    expect(firstBody.already_exists).toBe(false);
    expect(firstBody.spool.color_name).toBe('丛林绿');
    const oldCode = firstBody.spool.spool_code;

    // Bind spool to AMS slot first to ensure overwrite unbinds cleanly
    await postIngest(
      '/ams-snapshot',
      make7SlotSnapshot({
        1: {
          is_empty: false,
          tray_uuid: UUID_1,
          material: 'PETG',
          sub_brand: 'PETG HF',
          color_hex: '39541AFF',
        },
      }),
    );

    // Without overwrite -> preserves existing spool_code
    const dupRes = await postIngest('/rfid-scan', {
      mode: 'register',
      tray_uuid: UUID_1,
      material: 'PETG',
      sub_brand: 'PETG HF',
      tray_info_idx: 'GFG02',
      variant_id: 'G02-G2',
      color_hex: '39541AFF',
      tray_weight_g: 1000,
    });
    expect(dupRes.status).toBe(200);
    const dupBody = (await dupRes.json()) as {
      already_exists: boolean;
      spool: { spool_code: string };
    };
    expect(dupBody.already_exists).toBe(true);
    expect(dupBody.spool.spool_code).toBe(oldCode);

    // With overwrite=true -> deletes old spool, unbinds AMS slot, and issues new spool_code
    const ovRes = await postIngest('/rfid-scan', {
      mode: 'register',
      overwrite: true,
      tray_uuid: UUID_1,
      tag_uid: 'B79EEF2A',
      material: 'PLA',
      sub_brand: 'PLA Basic',
      tray_info_idx: 'GFA00',
      variant_id: 'A00-G6',
      color_hex: '00AE42FF',
      tray_weight_g: 1000,
    });
    expect(ovRes.status).toBe(201);
    const ovBody = (await ovRes.json()) as {
      ok: boolean;
      already_exists: boolean;
      overwritten: boolean;
      replaced_spool_code: string;
      spool: { id: number; spool_code: string; material: string; color_name: string };
    };
    expect(ovBody.ok).toBe(true);
    expect(ovBody.already_exists).toBe(false);
    expect(ovBody.overwritten).toBe(true);
    expect(ovBody.replaced_spool_code).toBe(oldCode);
    expect(ovBody.spool.spool_code).not.toBe(oldCode);
    expect(ovBody.spool.material).toBe('PLA');
    expect(ovBody.spool.color_name).toBe('拓竹绿');

    const slot = await env.DB
      .prepare('SELECT spool_id, binding_mode FROM ams_slots WHERE slot_id = ?')
      .bind('1')
      .first<{ spool_id: number | null; binding_mode: string }>();
    expect(slot).toEqual({ spool_id: null, binding_mode: 'none' });
  });

  it('GET /api/ingest/uuids and /api/ingest/bambu-catalog support JSON, TSV, and version hash 304', async () => {
    await postIngest('/rfid-scan', {
      mode: 'register',
      tray_uuid: UUID_2,
      material: 'PETG',
      sub_brand: 'PETG HF',
      tray_info_idx: 'GFG02',
      variant_id: 'G02-G2',
      color_hex: '39541AFF',
      tray_weight_g: 1000,
    });

    const uuidsJsonRes = await SELF.fetch('https://example.com/api/ingest/uuids', {
      headers: { authorization: `Bearer ${env.INGEST_API_TOKEN}` },
    });
    expect(uuidsJsonRes.status).toBe(200);
    const uuidsJson = (await uuidsJsonRes.json()) as {
      ok: boolean;
      count: number;
      items: Array<{ tray_uuid: string; spool_code: string }>;
    };
    expect(uuidsJson.ok).toBe(true);
    expect(uuidsJson.count).toBe(1);
    expect(uuidsJson.items[0].tray_uuid).toBe(UUID_2);

    const uuidsTsvRes = await SELF.fetch('https://example.com/api/ingest/uuids?format=tsv', {
      headers: { authorization: `Bearer ${env.INGEST_API_TOKEN}` },
    });
    expect(uuidsTsvRes.status).toBe(200);
    expect(await uuidsTsvRes.text()).toBe(`${UUID_2}\t${uuidsJson.items[0].spool_code}`);

    const catJsonRes = await SELF.fetch('https://example.com/api/ingest/bambu-catalog', {
      headers: { authorization: `Bearer ${env.INGEST_API_TOKEN}` },
    });
    expect(catJsonRes.status).toBe(200);
    const catJson = (await catJsonRes.json()) as {
      ok: boolean;
      unchanged: boolean;
      version: string;
      count: number;
      tsv: string;
    };
    expect(catJson.ok).toBe(true);
    expect(catJson.unchanged).toBe(false);
    expect(catJson.version).toMatch(/^[0-9a-f]{16}$/);
    expect(catJson.count).toBeGreaterThanOrEqual(300);
    expect(catJson.tsv).toContain('GFG02\tG2\tPETG\tPETG HF\t39541AFF\t丛林绿');

    const catTsvRes = await SELF.fetch('https://example.com/api/ingest/bambu-catalog?format=tsv', {
      headers: { authorization: `Bearer ${env.INGEST_API_TOKEN}` },
    });
    expect(catTsvRes.status).toBe(200);
    expect(catTsvRes.headers.get('x-catalog-version')).toBe(catJson.version);
    expect(await catTsvRes.text()).toContain('GFG02\tG2\tPETG\tPETG HF\t39541AFF\t丛林绿');

    const sameJsonRes = await SELF.fetch(
      `https://example.com/api/ingest/bambu-catalog?version=${catJson.version}`,
      { headers: { authorization: `Bearer ${env.INGEST_API_TOKEN}` } },
    );
    expect(sameJsonRes.status).toBe(200);
    const sameJson = (await sameJsonRes.json()) as { ok: boolean; unchanged: boolean; version: string };
    expect(sameJson.ok).toBe(true);
    expect(sameJson.unchanged).toBe(true);
    expect(sameJson.version).toBe(catJson.version);

    const sameTsvRes = await SELF.fetch(
      `https://example.com/api/ingest/bambu-catalog?format=tsv&version=${catJson.version}`,
      { headers: { authorization: `Bearer ${env.INGEST_API_TOKEN}` } },
    );
    expect(sameTsvRes.status).toBe(304);

    // Unified sync-bundle endpoint (initial & version-matched)
    const bundleFullRes = await SELF.fetch('https://example.com/api/ingest/sync-bundle', {
      headers: { authorization: `Bearer ${env.INGEST_API_TOKEN}` },
    });
    expect(bundleFullRes.status).toBe(200);
    const bundleFull = (await bundleFullRes.json()) as {
      ok: boolean;
      catalog_version: string;
      catalog_unchanged: boolean;
      catalog_count: number;
      catalog_tsv?: string;
      uuid_count: number;
      uuids_tsv: string;
    };
    expect(bundleFull.ok).toBe(true);
    expect(bundleFull.catalog_version).toBe(catJson.version);
    expect(bundleFull.catalog_unchanged).toBe(false);
    expect(bundleFull.catalog_count).toBe(catJson.count);
    expect(bundleFull.catalog_tsv).toContain('GFG02\tG2\tPETG\tPETG HF\t39541AFF\t丛林绿');
    expect(bundleFull.uuid_count).toBe(1);
    expect(bundleFull.uuids_tsv).toBe(`${UUID_2}\t${uuidsJson.items[0].spool_code}`);

    const bundleFastRes = await SELF.fetch(
      `https://example.com/api/ingest/sync-bundle?version=${catJson.version}`,
      { headers: { authorization: `Bearer ${env.INGEST_API_TOKEN}` } },
    );
    expect(bundleFastRes.status).toBe(200);
    const bundleFast = (await bundleFastRes.json()) as {
      ok: boolean;
      catalog_unchanged: boolean;
      catalog_tsv?: string;
      uuid_count: number;
      uuids_tsv: string;
    };
    expect(bundleFast.ok).toBe(true);
    expect(bundleFast.catalog_unchanged).toBe(true);
    expect(bundleFast.catalog_tsv).toBeUndefined();
    expect(bundleFast.uuid_count).toBe(1);
    expect(bundleFast.uuids_tsv).toBe(`${UUID_2}\t${uuidsJson.items[0].spool_code}`);
  });
});
