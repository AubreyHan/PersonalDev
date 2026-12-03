import { Hono } from 'hono';
import { deleteCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import {
  CONFIG_KEY_PASSWORD_HASH,
  CONFIG_KEY_PASSWORD_UPDATED_AT,
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECONDS,
  getPasswordVersion,
  hashPassword,
  requireUserAuth,
  signSessionJwt,
  verifyAdminPassword,
} from '../middleware/auth';
import type { AppEnv } from '../types';

const loginSchema = z.object({
  password: z.string().min(1),
});

const changePasswordSchema = z.object({
  current_password: z.string().min(1),
  new_password: z.string().min(6, '新密码长度至少 6 位').max(128),
});

function isHttpsRequest(url: string): boolean {
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return true;
  }
}

export const authRoutes = new Hono<AppEnv>();

authRoutes.post('/login', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = loginSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid request body' }, 400);
  }

  const valid = await verifyAdminPassword(c.env, parsed.data.password);
  if (!valid) {
    return c.json({ error: 'Invalid password' }, 401);
  }

  const pwdVer = await getPasswordVersion(c.env.DB);
  const jwt = await signSessionJwt(c.env.JWT_SECRET, pwdVer);
  setCookie(c, SESSION_COOKIE_NAME, jwt, {
    httpOnly: true,
    secure: isHttpsRequest(c.req.url),
    sameSite: 'Lax',
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
  });

  return c.json({ ok: true, authenticated: true });
});

authRoutes.post('/logout', (c) => {
  deleteCookie(c, SESSION_COOKIE_NAME, {
    httpOnly: true,
    secure: isHttpsRequest(c.req.url),
    sameSite: 'Lax',
    path: '/',
  });
  return c.json({ ok: true });
});

authRoutes.get('/me', requireUserAuth, (c) => {
  return c.json({ authenticated: true });
});

authRoutes.post('/change-password', requireUserAuth, async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = changePasswordSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: parsed.error.issues[0]?.message ?? 'Invalid request body' },
      400,
    );
  }

  const validCurrent = await verifyAdminPassword(c.env, parsed.data.current_password);
  if (!validCurrent) {
    return c.json({ error: 'Current password is incorrect' }, 401);
  }

  const newHash = await hashPassword(parsed.data.new_password);
  const now = new Date().toISOString();
  const pwdVer = `${now}:${crypto.randomUUID()}`;

  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO app_config (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).bind(CONFIG_KEY_PASSWORD_HASH, newHash, now),
    c.env.DB.prepare(
      `INSERT INTO app_config (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).bind(CONFIG_KEY_PASSWORD_UPDATED_AT, pwdVer, now),
  ]);

  const jwt = await signSessionJwt(c.env.JWT_SECRET, pwdVer);
  setCookie(c, SESSION_COOKIE_NAME, jwt, {
    httpOnly: true,
    secure: isHttpsRequest(c.req.url),
    sameSite: 'Lax',
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
  });

  return c.json({ ok: true });
});
