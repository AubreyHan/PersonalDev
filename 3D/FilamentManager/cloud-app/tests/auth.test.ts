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

function extractSessionCookie(res: Response): string {
  const setCookie = res.headers.get('set-cookie') ?? '';
  const match = setCookie.match(/fm_session=([^;]+)/);
  if (!match) {
    throw new Error(`Expected fm_session cookie in: ${setCookie}`);
  }
  return `fm_session=${match[1]}`;
}

describe('Phase 1: D1 Schema & Dual-Channel Auth', () => {
  beforeAll(async () => {
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  });

  beforeEach(async () => {
    await env.DB.prepare('DELETE FROM app_config').run();
  });

  it('creates all 9 required tables from 0001_initial_schema.sql', async () => {
    const res = await env.DB
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name != 'd1_migrations'")
      .all<{ name: string }>();
    const names = res.results.map((r) => r.name).sort();
    expect(names).toEqual([
      'ams_slots',
      'ams_units',
      'app_config',
      'print_job_usages',
      'print_jobs',
      'print_projects',
      'printers',
      'spool_weight_logs',
      'spools',
    ]);
  });

  it('rejects unauthenticated access to /api/spools and /api/auth/me with 401', async () => {
    const spoolsRes = await SELF.fetch('https://example.com/api/spools');
    expect(spoolsRes.status).toBe(401);

    const meRes = await SELF.fetch('https://example.com/api/auth/me');
    expect(meRes.status).toBe(401);
  });

  it('rejects wrong password with 401 and sets HttpOnly Cookie on correct password', async () => {
    const badRes = await SELF.fetch('https://example.com/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'wrong-password' }),
    });
    expect(badRes.status).toBe(401);

    const okRes = await SELF.fetch('https://example.com/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: env.ADMIN_PASSWORD }),
    });
    expect(okRes.status).toBe(200);

    const rawSetCookie = okRes.headers.get('set-cookie') ?? '';
    expect(rawSetCookie).toContain('fm_session=');
    expect(rawSetCookie).toContain('HttpOnly');
    expect(rawSetCookie).toContain('Secure');
    expect(rawSetCookie).toContain('SameSite=Lax');

    const cookieHeader = extractSessionCookie(okRes);
    const meRes = await SELF.fetch('https://example.com/api/auth/me', {
      headers: { cookie: cookieHeader },
    });
    expect(meRes.status).toBe(200);
    expect(await meRes.json()).toEqual({ authenticated: true });

    // Authenticated request reaches protected route successfully
    const spoolsRes = await SELF.fetch('https://example.com/api/spools', {
      headers: { cookie: cookieHeader },
    });
    expect(spoolsRes.status).toBe(200);
  });

  it('persists PBKDF2-SHA256 hash in D1 on change-password and invalidates old password & old cookie', async () => {
    const login1 = await SELF.fetch('https://example.com/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: env.ADMIN_PASSWORD }),
    });
    const oldCookie = extractSessionCookie(login1);

    // Wrong current password should be rejected
    const badChange = await SELF.fetch('https://example.com/api/auth/change-password', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: oldCookie },
      body: JSON.stringify({ current_password: 'wrong', new_password: 'new-strong-password-456' }),
    });
    expect(badChange.status).toBe(401);

    // Valid password change
    const changeRes = await SELF.fetch('https://example.com/api/auth/change-password', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: oldCookie },
      body: JSON.stringify({
        current_password: env.ADMIN_PASSWORD,
        new_password: 'new-strong-password-456',
      }),
    });
    expect(changeRes.status).toBe(200);
    const newCookie = extractSessionCookie(changeRes);

    // Verify stored hash format in D1 app_config
    const stored = await env.DB
      .prepare('SELECT value FROM app_config WHERE key = ?')
      .bind('admin_password_hash')
      .first<{ value: string }>();
    expect(stored?.value).toMatch(/^pbkdf2_sha256\$100000\$[0-9a-f]{32}\$[0-9a-f]{64}$/);

    // Old session cookie should now be rejected due to pwd_ver rotation
    const oldMe = await SELF.fetch('https://example.com/api/auth/me', {
      headers: { cookie: oldCookie },
    });
    expect(oldMe.status).toBe(401);

    // New session cookie works immediately
    const newMe = await SELF.fetch('https://example.com/api/auth/me', {
      headers: { cookie: newCookie },
    });
    expect(newMe.status).toBe(200);

    // Old password can no longer log in
    const oldPwdLogin = await SELF.fetch('https://example.com/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: env.ADMIN_PASSWORD }),
    });
    expect(oldPwdLogin.status).toBe(401);

    // New password logs in successfully
    const newPwdLogin = await SELF.fetch('https://example.com/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'new-strong-password-456' }),
    });
    expect(newPwdLogin.status).toBe(200);
  });

  it('enforces Bearer Token on /api/ingest/* independently from user cookie', async () => {
    const noAuth = await SELF.fetch('https://example.com/api/ingest/ams-snapshot', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(noAuth.status).toBe(401);

    const wrongToken = await SELF.fetch('https://example.com/api/ingest/ams-snapshot', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer wrong-token',
      },
      body: JSON.stringify({}),
    });
    expect(wrongToken.status).toBe(401);

    // Valid Bearer Token passes auth middleware (reaches payload validation -> 400, not 401)
    const okToken = await SELF.fetch('https://example.com/api/ingest/ams-snapshot', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${env.INGEST_API_TOKEN}`,
      },
      body: JSON.stringify({}),
    });
    expect(okToken.status).toBe(400);
  });

  it('serves built PWA index.html and manifest.webmanifest alongside /api/health', async () => {
    const health = await SELF.fetch('https://example.com/api/health');
    expect(health.status).toBe(200);

    const htmlRes = await SELF.fetch('https://example.com/');
    expect(htmlRes.status).toBe(200);
    expect(await htmlRes.text()).toContain('FilamentManager');

    const manifestRes = await SELF.fetch('https://example.com/manifest.webmanifest');
    expect(manifestRes.status).toBe(200);
    const manifest = (await manifestRes.json()) as { display: string; short_name: string };
    expect(manifest.display).toBe('standalone');
    expect(manifest.short_name).toBe('耗材管理');
  });
});
