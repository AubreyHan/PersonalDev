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
const UUID_BLACK = 'AAAA0001AAAA0001AAAA0001AAAA0001';
const UUID_WHITE = 'BBBB0002BBBB0002BBBB0002BBBB0002';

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

describe('Phase 3.2: Print Projects Aggregation, Rename, Merge, Detach & Cover Refresh', () => {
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

  it('merges 3 multi-plate projects with custom printer/AMS names, supports rename, detach, and automatic cover_thumbnail refresh', async () => {
    // Setup printer + 2 spools in AMS 3P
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
          remain_pct: 100,
        },
        {
          ams_id: 'AMS-0',
          slot_id: '2',
          is_empty: false,
          tray_uuid: UUID_WHITE,
          material: 'PLA',
          sub_brand: 'PLA Matte',
          color_hex: 'FFFFFFFF',
          tray_weight_g: 1000,
          remain_pct: 100,
        },
      ],
    });

    // Give printer and AMS custom memorable names
    await SELF.fetch(`https://example.com/api/printers/${PRINTER_SERIAL}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ name: '书房 P3C' }),
    });
    await SELF.fetch(`https://example.com/api/printers/${PRINTER_SERIAL}/ams/AMS-0`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ name: '顶部主力仓' }),
    });

    // Plate 1 (finished): Black PETG 40g, thumb1
    const j1 = (await (
      await postIngest('/print-job', {
        printer_serial: PRINTER_SERIAL,
        dedup_key: `${PRINTER_SERIAL}:p1`,
        plate_name: 'Holder_Plate1',
        status: 'finished',
        progress_pct: 100,
        duration_sec: 1800,
        usage_source: '3mf',
        thumbnail: 'data:image/webp;base64,THUMB_PLATE_1',
        finished_at: '2026-12-03T10:00:00Z',
        usages: [
          { ams_id: 'AMS-0', slot_id: '1', tray_uuid: UUID_BLACK, material: 'PETG HF', color_hex: '000000FF', planned_g: 40 },
        ],
      })
    ).json()) as { project_id: number; job_id: number };

    // Plate 2 (finished): Black PETG 35g + White PLA 10g, thumb2
    const j2 = (await (
      await postIngest('/print-job', {
        printer_serial: PRINTER_SERIAL,
        dedup_key: `${PRINTER_SERIAL}:p2`,
        plate_name: 'Holder_Plate2',
        status: 'finished',
        progress_pct: 100,
        duration_sec: 2400,
        usage_source: '3mf',
        thumbnail: 'data:image/webp;base64,THUMB_PLATE_2',
        finished_at: '2026-12-03T11:00:00Z',
        usages: [
          { ams_id: 'AMS-0', slot_id: '1', tray_uuid: UUID_BLACK, material: 'PETG HF', color_hex: '000000FF', planned_g: 35 },
          { ams_id: 'AMS-0', slot_id: '2', tray_uuid: UUID_WHITE, material: 'PLA Matte', color_hex: 'FFFFFFFF', planned_g: 10 },
        ],
      })
    ).json()) as { project_id: number; job_id: number };

    // Plate 3 (failed at 50% of 30g = 15g White PLA), thumb3
    const j3 = (await (
      await postIngest('/print-job', {
        printer_serial: PRINTER_SERIAL,
        dedup_key: `${PRINTER_SERIAL}:p3`,
        plate_name: 'Holder_Plate3_Retry',
        status: 'failed',
        progress_pct: 50,
        duration_sec: 900,
        usage_source: '3mf',
        thumbnail: 'data:image/webp;base64,THUMB_PLATE_3',
        finished_at: '2026-12-03T12:00:00Z',
        usages: [
          { ams_id: 'AMS-0', slot_id: '2', tray_uuid: UUID_WHITE, material: 'PLA Matte', color_hex: 'FFFFFFFF', planned_g: 30 },
        ],
      })
    ).json()) as { project_id: number; job_id: number };

    // Before merge/rename, all 3 auto-ingested projects MUST be raw (is_organized = false)
    const rawListRes = await SELF.fetch('https://example.com/api/projects', { headers: { cookie } });
    const rawListBody = (await rawListRes.json()) as {
      projects: Array<{ id: number; is_organized: boolean }>;
    };
    expect(rawListBody.projects.every((x) => x.is_organized === false)).toBe(true);

    // Merge all 3 projects into one -> becomes organized (is_organized = true)
    const mergeRes = await SELF.fetch('https://example.com/api/projects/merge', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        project_ids: [j1.project_id, j2.project_id, j3.project_id],
        target_name: '车载支架完整版',
      }),
    });
    expect(mergeRes.status).toBe(200);
    const mergedId = ((await mergeRes.json()) as { project_id: number }).project_id;

    // Verify listProjects aggregation & custom printer names
    const listRes = await SELF.fetch('https://example.com/api/projects', { headers: { cookie } });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      projects: Array<{
        id: number;
        name: string;
        cover_thumbnail: string | null;
        is_organized: boolean;
        job_count: number;
        finished_count: number;
        failed_count: number;
        total_used_g: number;
        total_duration_sec: number;
        printer_names: string[];
        material_summary: Array<{ material: string; used_g: number }>;
      }>;
    };
    expect(listBody.projects.length).toBe(1);
    const p = listBody.projects[0];
    expect(p.id).toBe(mergedId);
    expect(p.name).toBe('车载支架完整版');
    expect(p.is_organized).toBe(true);
    expect(p.cover_thumbnail).toBe('data:image/webp;base64,THUMB_PLATE_1');
    expect(p.job_count).toBe(3);
    expect(p.finished_count).toBe(2);
    expect(p.failed_count).toBe(1);
    expect(p.total_used_g).toBe(100); // 40 + 35 + 10 + 15
    expect(p.total_duration_sec).toBe(5100);
    expect(p.printer_names).toEqual(['书房 P3C']);
    expect(p.material_summary.map((m) => [m.material, m.used_g])).toEqual([
      ['PETG HF', 75],
      ['PLA Matte', 25],
    ]);

    // Verify project detail exposes custom printer_name & ams_name (not serial / AMS-0)
    const detailRes = await SELF.fetch(`https://example.com/api/projects/${mergedId}`, {
      headers: { cookie },
    });
    const detailBody = (await detailRes.json()) as {
      project: {
        jobs: Array<{
          printer_name: string;
          usages: Array<{ ams_name: string }>;
        }>;
      };
    };
    expect(detailBody.project.jobs[0].printer_name).toBe('书房 P3C');
    expect(detailBody.project.jobs[0].usages[0].ams_name).toBe('顶部主力仓');

    // Rename merged project
    const renameRes = await SELF.fetch(`https://example.com/api/projects/${mergedId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ name: '名创车载底盒 V2' }),
    });
    expect(renameRes.status).toBe(200);

    // Detach Plate 1 (which currently owns the cover_thumbnail) -> merged project cover refreshes to THUMB_PLATE_2!
    const detachRes = await SELF.fetch(`https://example.com/api/jobs/${j1.job_id}/detach`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ new_project_name: '拆出的首盘' }),
    });
    expect(detachRes.status).toBe(200);
    const detachedProjId = ((await detachRes.json()) as { new_project_id: number }).new_project_id;

    const afterDetachMerged = (await (
      await SELF.fetch(`https://example.com/api/projects/${mergedId}`, { headers: { cookie } })
    ).json()) as { project: { name: string; cover_thumbnail: string | null; total_used_g: number; job_count: number } };
    expect(afterDetachMerged.project.name).toBe('名创车载底盒 V2');
    expect(afterDetachMerged.project.job_count).toBe(2);
    expect(afterDetachMerged.project.total_used_g).toBe(60); // 100 - 40
    expect(afterDetachMerged.project.cover_thumbnail).toBe('data:image/webp;base64,THUMB_PLATE_2');

    const detachedProj = (await (
      await SELF.fetch(`https://example.com/api/projects/${detachedProjId}`, { headers: { cookie } })
    ).json()) as { project: { name: string; is_organized: boolean; cover_thumbnail: string | null; total_used_g: number } };
    expect(detachedProj.project.name).toBe('拆出的首盘');
    expect(detachedProj.project.is_organized).toBe(true);
    expect(detachedProj.project.total_used_g).toBe(40);
    expect(detachedProj.project.cover_thumbnail).toBe('data:image/webp;base64,THUMB_PLATE_1');

    // Detaching without a custom name creates a raw project (is_organized = false); renaming it promotes to organized (true)
    const rawDetachRes = await SELF.fetch(`https://example.com/api/jobs/${j3.job_id}/detach`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({}),
    });
    expect(rawDetachRes.status).toBe(200);
    const rawDetachedId = ((await rawDetachRes.json()) as { new_project_id: number }).new_project_id;
    const rawDetachedDetail = (await (
      await SELF.fetch(`https://example.com/api/projects/${rawDetachedId}`, { headers: { cookie } })
    ).json()) as { project: { is_organized: boolean } };
    expect(rawDetachedDetail.project.is_organized).toBe(false);

    const promoteRes = await SELF.fetch(`https://example.com/api/projects/${rawDetachedId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ name: '已整理单盘项目' }),
    });
    expect(promoteRes.status).toBe(200);
    const promotedDetail = (await (
      await SELF.fetch(`https://example.com/api/projects/${rawDetachedId}`, { headers: { cookie } })
    ).json()) as { project: { is_organized: boolean } };
    expect(promotedDetail.project.is_organized).toBe(true);

    // Detaching the only job of a single-job project into a new project is rejected with 400
    const badDetach = await SELF.fetch(`https://example.com/api/jobs/${j1.job_id}/detach`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({}),
    });
    expect(badDetach.status).toBe(400);
  });

  it('soft-deletes projects to recycle bin without refunding filament, supports restore/permanent delete/empty trash, and auto-purges after 7 days', async () => {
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
          remain_pct: 100,
        },
      ],
    });

    const p1 = (await (
      await postIngest('/print-job', {
        printer_serial: PRINTER_SERIAL,
        dedup_key: `${PRINTER_SERIAL}:trash-1`,
        plate_name: 'Project_Alpha',
        status: 'finished',
        progress_pct: 100,
        duration_sec: 600,
        usage_source: '3mf',
        finished_at: '2026-12-03T10:00:00Z',
        usages: [
          { ams_id: 'AMS-0', slot_id: '1', tray_uuid: UUID_BLACK, material: 'PETG', color_hex: '000000FF', planned_g: 50 },
        ],
      })
    ).json()) as { project_id: number; job_id: number };

    const p2 = (await (
      await postIngest('/print-job', {
        printer_serial: PRINTER_SERIAL,
        dedup_key: `${PRINTER_SERIAL}:trash-2`,
        plate_name: 'Project_Beta',
        status: 'finished',
        progress_pct: 100,
        duration_sec: 900,
        usage_source: '3mf',
        finished_at: '2026-12-03T11:00:00Z',
        usages: [
          { ams_id: 'AMS-0', slot_id: '1', tray_uuid: UUID_BLACK, material: 'PETG', color_hex: '000000FF', planned_g: 30 },
        ],
      })
    ).json()) as { project_id: number; job_id: number };

    // Remaining spool weight after 50g + 30g = 920g
    const beforeDeleteSpool = await env.DB.prepare(
      'SELECT remaining_weight_g FROM spools WHERE tray_uuid = ?',
    )
      .bind(UUID_BLACK)
      .first<{ remaining_weight_g: number }>();
    expect(beforeDeleteSpool?.remaining_weight_g).toBe(920);

    // 1. Soft-delete Project_Alpha -> moves to recycle bin, spool stays 920g
    const delRes = await SELF.fetch(`https://example.com/api/projects/${p1.project_id}`, {
      method: 'DELETE',
      headers: { cookie },
    });
    expect(delRes.status).toBe(200);
    const delBody = (await delRes.json()) as { ok: boolean; deleted_at: string; expires_at: string };
    expect(delBody.ok).toBe(true);
    expect(delBody.deleted_at).toBeTruthy();
    expect(delBody.expires_at).toBeTruthy();

    const activeList = (await (
      await SELF.fetch('https://example.com/api/projects', { headers: { cookie } })
    ).json()) as { projects: Array<{ id: number }>; trash_count: number };
    expect(activeList.projects.map((x) => x.id)).toEqual([p2.project_id]);
    expect(activeList.trash_count).toBe(1);

    const trashList = (await (
      await SELF.fetch('https://example.com/api/projects/trash', { headers: { cookie } })
    ).json()) as { projects: Array<{ id: number; deleted_at: string | null }> };
    expect(trashList.projects.map((x) => x.id)).toEqual([p1.project_id]);

    // Spool weight MUST remain 920g (never refunded)
    const afterSoftDeleteSpool = await env.DB.prepare(
      'SELECT remaining_weight_g FROM spools WHERE tray_uuid = ?',
    )
      .bind(UUID_BLACK)
      .first<{ remaining_weight_g: number }>();
    expect(afterSoftDeleteSpool?.remaining_weight_g).toBe(920);

    // 2. Restore Project_Alpha -> back to active list with job intact
    const restoreRes = await SELF.fetch(
      `https://example.com/api/projects/${p1.project_id}/restore`,
      { method: 'POST', headers: { cookie } },
    );
    expect(restoreRes.status).toBe(200);

    const afterRestoreList = (await (
      await SELF.fetch('https://example.com/api/projects', { headers: { cookie } })
    ).json()) as { projects: Array<{ id: number }>; trash_count: number };
    expect(afterRestoreList.projects.length).toBe(2);
    expect(afterRestoreList.trash_count).toBe(0);

    // 3. Soft-delete both, backdate Project_Alpha by 8 days and Project_Beta by 2 days -> auto-purge removes ONLY Alpha
    await SELF.fetch(`https://example.com/api/projects/${p1.project_id}`, {
      method: 'DELETE',
      headers: { cookie },
    });
    await SELF.fetch(`https://example.com/api/projects/${p2.project_id}`, {
      method: 'DELETE',
      headers: { cookie },
    });

    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString();
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
    await env.DB.batch([
      env.DB.prepare('UPDATE print_projects SET deleted_at = ? WHERE id = ?').bind(
        eightDaysAgo,
        p1.project_id,
      ),
      env.DB.prepare('UPDATE print_projects SET deleted_at = ? WHERE id = ?').bind(
        twoDaysAgo,
        p2.project_id,
      ),
    ]);

    const trashAfterExpiry = (await (
      await SELF.fetch('https://example.com/api/projects/trash', { headers: { cookie } })
    ).json()) as { projects: Array<{ id: number }> };
    expect(trashAfterExpiry.projects.map((x) => x.id)).toEqual([p2.project_id]);

    // Verify Alpha's jobs and usages were also purged cleanly
    const alphaJob = await env.DB.prepare('SELECT id FROM print_jobs WHERE id = ?')
      .bind(p1.job_id)
      .first();
    const alphaUsage = await env.DB.prepare('SELECT id FROM print_job_usages WHERE job_id = ?')
      .bind(p1.job_id)
      .first();
    expect(alphaJob).toBeNull();
    expect(alphaUsage).toBeNull();

    // 4. Permanent delete Beta -> recycle bin becomes empty, spool weight STILL 920g
    const permRes = await SELF.fetch(
      `https://example.com/api/projects/${p2.project_id}/permanent`,
      { method: 'DELETE', headers: { cookie } },
    );
    expect(permRes.status).toBe(200);

    const finalTrash = (await (
      await SELF.fetch('https://example.com/api/projects/trash', { headers: { cookie } })
    ).json()) as { projects: Array<{ id: number }> };
    expect(finalTrash.projects).toHaveLength(0);

    const finalSpool = await env.DB.prepare(
      'SELECT remaining_weight_g FROM spools WHERE tray_uuid = ?',
    )
      .bind(UUID_BLACK)
      .first<{ remaining_weight_g: number }>();
    expect(finalSpool?.remaining_weight_g).toBe(920);
  });
});
