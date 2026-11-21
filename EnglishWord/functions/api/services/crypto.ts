import { SignJWT, jwtVerify } from 'jose';

const PBKDF2_ITERATIONS = 100000;
const KEY_LEN_BYTES = 32;

/**
 * 将 ArrayBuffer 转为十六进制字符串
 */
function bufferToHex(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

/**
 * 将十六进制字符串转为 Uint8Array
 */
function hexToBuffer(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.substring(i, i + 2), 16);
  }
  return bytes;
}

/**
 * 基于 PBKDF2-SHA256 生成密码安全哈希 (格式: salt_hex:hash_hex)
 */
export async function hashPassword(password: string): Promise<string> {
  const enc = new TextEncoder();
  const salt = crypto.getRandomValues(new Uint8Array(16));

  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    enc.encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );

  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    keyMaterial,
    KEY_LEN_BYTES * 8
  );

  const saltHex = bufferToHex(salt.buffer);
  const hashHex = bufferToHex(derivedBits);

  return `${saltHex}:${hashHex}`;
}

/**
 * 常量时间字符串比较，降低时序侧信道风险
 */
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * 校验明文密码是否与存储的 salt:hash 匹配
 */
export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;

  const [saltHex, expectedHashHex] = parts;
  if (!saltHex || saltHex.length % 2 !== 0 || !expectedHashHex) return false;

  const salt = hexToBuffer(saltHex);
  const enc = new TextEncoder();

  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    enc.encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );

  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: salt as any,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    keyMaterial,
    KEY_LEN_BYTES * 8
  );

  const actualHashHex = bufferToHex(derivedBits);
  return timingSafeEqual(actualHashHex, expectedHashHex);
}

const DEFAULT_DEV_JWT_SECRET = 'english-word-dev-secret-key-32chars-min!!';
let hasWarnedMissingJwtSecret = false;

/**
 * 判断请求是否来自本地开发环境
 */
export function isLocalRequestUrl(requestUrl?: string): boolean {
  if (!requestUrl) return true;
  try {
    const { hostname } = new URL(requestUrl);
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
  } catch {
    return false;
  }
}

/**
 * 解析并校验 JWT 密钥：生产环境必须配置 JWT_SECRET，禁止静默回退到开发密钥
 */
export function resolveJwtSecret(
  secret?: string,
  options: { allowDevFallback?: boolean } = {}
): string {
  const trimmed = typeof secret === 'string' ? secret.trim() : '';
  if (trimmed) {
    return trimmed;
  }

  const allowDevFallback = options.allowDevFallback ?? true;
  if (!allowDevFallback) {
    throw new Error('JWT_SECRET environment variable is required in production');
  }

  if (!hasWarnedMissingJwtSecret) {
    hasWarnedMissingJwtSecret = true;
    console.warn('[Security] JWT_SECRET is not set; using development fallback secret for localhost only.');
  }
  return DEFAULT_DEV_JWT_SECRET;
}

/**
 * 签发 JWT
 */
export async function signJwt(
  payload: Record<string, unknown>,
  secret?: string,
  expiresIn: string = '7d',
  options?: { allowDevFallback?: boolean }
): Promise<string> {
  const resolvedSecret = resolveJwtSecret(secret, options);
  const secretKey = new TextEncoder().encode(resolvedSecret);
  return new SignJWT(payload)
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(secretKey);
}

/**
 * 验证并解析 JWT
 */
export async function verifyJwt<T = Record<string, unknown>>(
  token: string,
  secret?: string,
  options?: { allowDevFallback?: boolean }
): Promise<T | null> {
  const resolvedSecret = resolveJwtSecret(secret, options);
  try {
    const secretKey = new TextEncoder().encode(resolvedSecret);
    const { payload } = await jwtVerify(token, secretKey);
    return payload as unknown as T;
  } catch {
    return null;
  }
}
