import { applyD1Migrations, env, SELF } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { D1Migration } from '@cloudflare/vitest-pool-workers';
import { resolveOfficialColorName } from '../worker/services/bambuColors';

declare global {
  namespace Cloudflare {
    interface Env {
      DB: D1Database;
      TEST_MIGRATIONS: D1Migration[];
      INGEST_API_TOKEN: string;
    }
  }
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

describe('Official Bambu Color Name Resolution', () => {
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
    ]);
  });

  it('resolves all production spool colors accurately', () => {
    expect(resolveOfficialColorName({ trayInfoIdx: 'GFA01', colorHex: '0078BFFF' })).toBe('海蓝');
    expect(resolveOfficialColorName({ trayInfoIdx: 'GFA01', colorHex: 'F99963FF' })).toBe('橘橙');
    expect(resolveOfficialColorName({ trayInfoIdx: 'GFA02', colorHex: 'AA6443FF' })).toBe('咖啡金');
    expect(resolveOfficialColorName({ trayInfoIdx: 'GFG02', colorHex: '002E96FF' })).toBe('蓝色');
    expect(resolveOfficialColorName({ trayInfoIdx: 'GFA01', colorHex: '9B9EA0FF' })).toBe('岩石灰');
  });

  it('disambiguates variant suffixes, alpha channels, explicit names, and placeholders', () => {
    expect(
      resolveOfficialColorName({ trayInfoIdx: 'GFA05', variantId: 'A05-T2', colorHex: '0047BBFF' }),
    ).toBe('蓝红双色');
    expect(
      resolveOfficialColorName({ trayInfoIdx: 'GFA05', variantId: 'A05-T3', colorHex: '0047BBFF' }),
    ).toBe('蓝粉双色');
    expect(resolveOfficialColorName({ trayInfoIdx: 'GFC00', colorHex: '00000000' })).toBe('透明');
    expect(resolveOfficialColorName({ trayInfoIdx: 'GFC00', colorHex: '000000FF' })).toBe('黑色');
    expect(
      resolveOfficialColorName({ colorName: '自定义色', trayInfoIdx: 'GFA01', colorHex: '9B9EA0FF' }),
    ).toBe('自定义色');
    expect(resolveOfficialColorName({ colorHex: 'CCCCCCFF' })).toBe('');
  });

  it('auto-populates color_name on rfid-scan register and ams-snapshot', async () => {
    const rfidRes = await postIngest('/rfid-scan', {
      mode: 'register',
      tray_uuid: 'F876C295E01C475297EED8187C3DCD5B',
      tag_uid: '4D8BE241',
      material: 'PLA',
      sub_brand: 'PLA Matte',
      tray_info_idx: 'GFA01',
      variant_id: 'A01-D3',
      color_name: '',
      color_hex: '9B9EA0FF',
      tray_weight_g: 1000,
      spool_type: 'refill',
    });
    expect(rfidRes.status).toBe(201);
    const rfidJson = (await rfidRes.json()) as { spool: { color_name: string } };
    expect(rfidJson.spool.color_name).toBe('岩石灰');

    const amsRes = await postIngest('/ams-snapshot', {
      printer_serial: '331L9A01B6B0709682',
      printer_name: 'P3C',
      printer_model: 'P3C',
      ams_units: [{ ams_id: 'AMS-0', slot_count: 7 }],
      slots: [
        {
          ams_id: 'AMS-0',
          slot_id: '1',
          is_empty: false,
          tray_uuid: '11223344556677889900AABBCCDDEEFF',
          material: 'PLA',
          sub_brand: 'PLA Matte',
          tray_info_idx: 'GFA01',
          color_hex: 'F99963FF',
          tray_weight_g: 1000,
          remain_pct: 80,
        },
      ],
    });
    expect(amsRes.status).toBe(200);
    const createdRow = await env.DB.prepare('SELECT color_name FROM spools WHERE tray_uuid = ?')
      .bind('11223344556677889900AABBCCDDEEFF')
      .first<{ color_name: string }>();
    expect(createdRow?.color_name).toBe('橘橙');
  });
});
