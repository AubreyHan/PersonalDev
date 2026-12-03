import { getCookie } from 'hono/cookie';
import type { MiddlewareHandler } from 'hono';
import type { AppEnv, Env, SessionPayload } from '../types';

export const SESSION_COOKIE_NAME = 'fm_session';
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days
export const CONFIG_KEY_PASSWORD_HASH = 'admin_password_hash';
export const CONFIG_KEY_PASSWORD_UPDATED_AT = 'admin_password_updated_at';

const PBKDF2_ITERATIONS = 100_000;
const PBKDF2_KEY_BITS = 256;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    return null;
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function base64UrlEncode(data: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < data.length; i++) {
    binary += String.fromCharCode(data[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlDecode(str: string): Uint8Array | null {
  try {
    const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (str.length % 4)) % 4);
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

export function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export function timingSafeEqualStrings(a: string, b: string): boolean {
  return timingSafeEqualBytes(textEncoder.encode(a), textEncoder.encode(b));
}

/**
 * 使用 Workers 原生 Web Crypto PBKDF2-SHA256 派生密码哈希
 * 格式: pbkdf2_sha256$<iterations>$<salt_hex>$<hash_hex>
 */
export async function hashPassword(password: string, iterations = PBKDF2_ITERATIONS): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const derived = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt,
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    PBKDF2_KEY_BITS,
  );
  return `pbkdf2_sha256$${iterations}$${bytesToHex(salt)}$${bytesToHex(new Uint8Array(derived))}`;
}

export async function verifyPasswordHash(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2_sha256') {
    return false;
  }
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 10_000 || iterations > 100_000) {
    return false;
  }
  const salt = hexToBytes(parts[2]);
  const expected = hexToBytes(parts[3]);
  if (!salt || !expected) {
    return false;
  }

  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const derived = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt,
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    expected.length * 8,
  );
  return timingSafeEqualBytes(new Uint8Array(derived), expected);
}

export async function getPasswordVersion(db: D1Database): Promise<string> {
  const row = await db
    .prepare('SELECT value FROM app_config WHERE key = ?')
    .bind(CONFIG_KEY_PASSWORD_UPDATED_AT)
    .first<{ value: string }>();
  return row?.value ?? 'env';
}

/**
 * 校验主密码：优先读取 D1 app_config['admin_password_hash']，未设置时回退比对 env.ADMIN_PASSWORD
 */
export async function verifyAdminPassword(env: Env, password: string): Promise<boolean> {
  const row = await env.DB
    .prepare('SELECT value FROM app_config WHERE key = ?')
    .bind(CONFIG_KEY_PASSWORD_HASH)
    .first<{ value: string }>();

  if (row?.value) {
    return verifyPasswordHash(password, row.value);
  }

  if (!env.ADMIN_PASSWORD) {
    return false;
  }
  return timingSafeEqualStrings(password, env.ADMIN_PASSWORD);
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

export async function signSessionJwt(secret: string, pwdVer: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(textEncoder.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const payloadObj: SessionPayload = {
    sub: 'admin',
    iat: now,
    exp: now + SESSION_TTL_SECONDS,
    pwd_ver: pwdVer,
  };
  const payload = base64UrlEncode(textEncoder.encode(JSON.stringify(payloadObj)));
  const signingInput = `${header}.${payload}`;
  const key = await importHmacKey(secret);
  const signature = await crypto.subtle.sign('HMAC', key, textEncoder.encode(signingInput));
  return `${signingInput}.${base64UrlEncode(new Uint8Array(signature))}`;
}

export async function verifySessionJwt(secret: string, token: string): Promise<SessionPayload | null> {
  const parts = token.split('.');
  if (parts.length !== 3) {
    return null;
  }
  const [headerB64, payloadB64, sigB64] = parts;
  const sigBytes = base64UrlDecode(sigB64);
  const payloadBytes = base64UrlDecode(payloadB64);
  if (!sigBytes || !payloadBytes) {
    return null;
  }

  const key = await importHmacKey(secret);
  const validSig = await crypto.subtle.verify(
    'HMAC',
    key,
    sigBytes,
    textEncoder.encode(`${headerB64}.${payloadB64}`),
  );
  if (!validSig) {
    return null;
  }

  try {
    const parsed = JSON.parse(textDecoder.decode(payloadBytes)) as SessionPayload;
    const now = Math.floor(Date.now() / 1000);
    if (parsed.sub !== 'admin' || typeof parsed.exp !== 'number' || parsed.exp <= now) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export const requireUserAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const token = getCookie(c, SESSION_COOKIE_NAME);
  if (!token || !c.env.JWT_SECRET) {
    return c.json({ error: 'Unauthorized' }, 401);
  }
  const payload = await verifySessionJwt(c.env.JWT_SECRET, token);
  if (!payload) {
    return c.json({ error: 'Unauthorized' }, 401);
  }
  const currentPwdVer = await getPasswordVersion(c.env.DB);
  if (!timingSafeEqualStrings(payload.pwd_ver, currentPwdVer)) {
    return c.json({ error: 'Unauthorized' }, 401);
  }
  c.set('session', payload);
  await next();
};

export const requireIngestAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const authHeader = c.req.header('Authorization') ?? '';
  const prefix = 'Bearer ';
  if (!authHeader.startsWith(prefix) || !c.env.INGEST_API_TOKEN) {
    return c.json({ error: 'Unauthorized' }, 401);
  }
  const provided = authHeader.slice(prefix.length).trim();
  if (!provided || !timingSafeEqualStrings(provided, c.env.INGEST_API_TOKEN)) {
    return c.json({ error: 'Unauthorized' }, 401);
  }
  await next();
};
