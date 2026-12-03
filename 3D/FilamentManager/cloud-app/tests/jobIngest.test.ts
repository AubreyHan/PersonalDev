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
const UUID_BLACK = '11111111111111111111111111111111';
const ZERO_UUID = '00000000000000000000000000000000';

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

describe('Phase 3.1: Print Job Ingest, Idempotency & Ledger Deduction', () => {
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

  it('deducts exact weight from both official RFID spool and manually bound non-Bambu spool, and stays idempotent on duplicate dedup_key', async () => {
    // 1. Create non-Bambu spool (800g remaining)
    const manualRes = await SELF.fetch('https://example.com/api/spools', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        brand: 'eSUN',
        material: 'PLA',
        sub_brand: 'PLA+',
        color_name: '冷白',
        color_hex: 'FFFFFFFF',
        initial_weight_g: 1000,
        remaining_weight_g: 800,
      }),
    });
    const manualBody = (await manualRes.json()) as { spools: Array<{ id: number }> };
    const manualSpoolId = manualBody.spools[0].id;

    // 2. AMS snapshot with official black PETG (900g) in slot 1 & non-RFID white PLA in slot 2
    await postIngest('/ams-snapshot', {
      printer_serial: PRINTER_SERIAL,
      printer_name: 'P3C',
      ams_units: [{ ams_id: 'AMS-0', slot_count: 7 }],
      slots: [
        {
          ams_id: 'AMS-0',
          slot_id: '1',
          is_empty: false,
          tray_uuid: UUID_BLACK,
          material: 'PETG',
          sub_brand: 'PETG HF',
          color_hex: '000000FF',
          tray_weight_g: 1000,
          remain_pct: 90,
        },
        {
          ams_id: 'AMS-0',
          slot_id: '2',
          is_empty: false,
          tray_uuid: ZERO_UUID,
          material: 'PLA',
          color_hex: 'FFFFFFFF',
        },
      ],
    });

    // Bind non-Bambu spool to slot 2
    await SELF.fetch(`https://example.com/api/printers/${PRINTER_SERIAL}/slots/AMS-0/2/bind`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ spool_id: manualSpoolId }),
    });

    // 3. Report finished dual-color print job
    const jobPayload = {
      printer_serial: PRINTER_SERIAL,
      dedup_key: `${PRINTER_SERIAL}:subtask-1001`,
      plate_name: 'MINISO_Car_Holder_plate_1.gcode.3mf',
      gcode_file: '/cache/MINISO_Car_Holder.3mf',
      status: 'finished',
      progress_pct: 100,
      duration_sec: 3600,
      usage_source: '3mf',
      thumbnail: 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4',
      finished_at: '2026-12-03T12:00:00Z',
      usages: [
        {
          ams_id: 'AMS-0',
          slot_id: '1',
          tray_uuid: UUID_BLACK,
          material: 'PETG HF',
          color_hex: '000000FF',
          planned_g: 32.5,
        },
        {
          ams_id: 'AMS-0',
          slot_id: '2',
          tray_uuid: ZERO_UUID,
          material: 'PLA+',
          color_hex: 'FFFFFFFF',
          planned_g: 12.0,
        },
      ],
    };

    const res1 = await postIngest('/print-job', jobPayload);
    expect(res1.status).toBe(201);
    const body1 = (await res1.json()) as { deduplicated: boolean; project_id: number; job_id: number };
    expect(body1.deduplicated).toBe(false);

    // Duplicate delivery -> 200 deduplicated, MUST NOT deduct again
    const res2 = await postIngest('/print-job', jobPayload);
    expect(res2.status).toBe(200);
    const body2 = (await res2.json()) as { deduplicated: boolean; project_id: number; job_id: number };
    expect(body2.deduplicated).toBe(true);
    expect(body2.job_id).toBe(body1.job_id);

    // Verify exact remaining weights: 900 - 32.5 = 867.5, 800 - 12.0 = 788.0
    const blackSpool = await env.DB
      .prepare('SELECT remaining_weight_g FROM spools WHERE tray_uuid = ?')
      .bind(UUID_BLACK)
      .first<{ remaining_weight_g: number }>();
    const whiteSpool = await env.DB
      .prepare('SELECT remaining_weight_g FROM spools WHERE id = ?')
      .bind(manualSpoolId)
      .first<{ remaining_weight_g: number }>();

    expect(blackSpool?.remaining_weight_g).toBe(867.5);
    expect(whiteSpool?.remaining_weight_g).toBe(788);

    // Verify cleaned project name
    const proj = await env.DB
      .prepare('SELECT name FROM print_projects WHERE id = ?')
      .bind(body1.project_id)
      .first<{ name: string }>();
    expect(proj?.name).toBe('MINISO_Car_Holder_plate_1');
  });

  it('prorates cancelled/failed job by progress_pct, adjusts ledger on usage edit, and moves single-job project to recycle bin without refunding weight on job delete', async () => {
    await postIngest('/ams-snapshot', {
      printer_serial: PRINTER_SERIAL,
      printer_name: 'P3C',
      ams_units: [{ ams_id: 'AMS-0', slot_count: 7 }],
      slots: [
        {
          ams_id: 'AMS-0',
          slot_id: '1',
          is_empty: false,
          tray_uuid: UUID_BLACK,
          material: 'PETG',
          color_hex: '000000FF',
          tray_weight_g: 1000,
          remain_pct: 90,
        },
      ],
    });

    // Cancelled at 40% of 100g -> deducts 40g (900 -> 860)
    const cancelRes = await postIngest('/print-job', {
      printer_serial: PRINTER_SERIAL,
      dedup_key: `${PRINTER_SERIAL}:subtask-cancel-1`,
      plate_name: 'Failed_Test_Part',
      status: 'cancelled',
      progress_pct: 40,
      duration_sec: 1200,
      usage_source: '3mf',
      finished_at: '2026-12-03T12:10:00Z',
      usages: [
        {
          ams_id: 'AMS-0',
          slot_id: '1',
          tray_uuid: UUID_BLACK,
          material: 'PETG',
          color_hex: '000000FF',
          planned_g: 100,
        },
      ],
    });
    expect(cancelRes.status).toBe(201);
    const { project_id, job_id } = (await cancelRes.json()) as { project_id: number; job_id: number };

    const afterCancel = await env.DB
      .prepare('SELECT remaining_weight_g FROM spools WHERE tray_uuid = ?')
      .bind(UUID_BLACK)
      .first<{ remaining_weight_g: number }>();
    expect(afterCancel?.remaining_weight_g).toBe(860);

    // Fetch usage id and edit 40g -> 38g (should refund +2g -> 862g)
    const usageRow = await env.DB
      .prepare('SELECT id, used_g FROM print_job_usages WHERE job_id = ?')
      .bind(job_id)
      .first<{ id: number; used_g: number }>();
    expect(usageRow?.used_g).toBe(40);

    const editRes = await SELF.fetch(
      `https://example.com/api/jobs/${job_id}/usages/${usageRow!.id}`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ used_g: 38 }),
      },
    );
    expect(editRes.status).toBe(200);
    const editBody = (await editRes.json()) as { spool_remaining_g: number };
    expect(editBody.spool_remaining_g).toBe(862);

    // Delete the only job -> moves project into recycle bin WITHOUT refunding filament weight (remains 862g)
    const delRes = await SELF.fetch(`https://example.com/api/jobs/${job_id}`, {
      method: 'DELETE',
      headers: { cookie },
    });
    expect(delRes.status).toBe(200);
    expect(await delRes.json()).toEqual({ ok: true, project_deleted: true, moved_to_trash: true });

    const afterDelete = await env.DB
      .prepare('SELECT remaining_weight_g FROM spools WHERE tray_uuid = ?')
      .bind(UUID_BLACK)
      .first<{ remaining_weight_g: number }>();
    expect(afterDelete?.remaining_weight_g).toBe(862);

    const projInTrash = await env.DB
      .prepare('SELECT id, deleted_at FROM print_projects WHERE id = ?')
      .bind(project_id)
      .first<{ id: number; deleted_at: string | null }>();
    expect(projInTrash?.id).toBe(project_id);
    expect(projInTrash?.deleted_at).not.toBeNull();
  });
});
