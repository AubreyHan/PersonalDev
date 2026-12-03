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
});
