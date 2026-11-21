import { describe, it, expect } from 'vitest';
import {
  hashPassword,
  verifyPassword,
  signJwt,
  verifyJwt,
  resolveJwtSecret,
  isLocalRequestUrl,
} from '../api/services/crypto';

describe('functions/api/services/crypto', () => {
  it('should hash and verify passwords correctly (including malformed hashes)', async () => {
    const rawPass = 'P@ss=w0rd';
    const hash = await hashPassword(rawPass);
    expect(hash).toContain(':');

    expect(await verifyPassword(rawPass, hash)).toBe(true);
    expect(await verifyPassword('wrongpassword', hash)).toBe(false);
    expect(await verifyPassword(rawPass, 'malformed-hash')).toBe(false);
    expect(await verifyPassword(rawPass, 'abc:def')).toBe(false);
  });

  it('should sign and verify JWT tokens', async () => {
    const payload = { userId: '123', role: 'admin' };
    const token = await signJwt(payload, 'test-secret');
    expect(typeof token).toBe('string');

    const decoded = await verifyJwt<{ userId: string; role: string }>(token, 'test-secret');
    expect(decoded?.userId).toBe('123');
    expect(decoded?.role).toBe('admin');

    const invalid = await verifyJwt(token, 'different-secret');
    expect(invalid).toBeNull();
  });

  it('should require JWT_SECRET in production while allowing localhost dev fallback', () => {
    expect(isLocalRequestUrl('http://localhost:3000/api/auth/login')).toBe(true);
    expect(isLocalRequestUrl('http://127.0.0.1:8788/api/auth/login')).toBe(true);
    expect(isLocalRequestUrl('https://english-word.aubreyhan.workers.dev/api/auth/login')).toBe(false);

    expect(resolveJwtSecret('custom-secret', { allowDevFallback: false })).toBe('custom-secret');
    expect(() => resolveJwtSecret('', { allowDevFallback: false })).toThrow(/JWT_SECRET/);
    expect(() => resolveJwtSecret(undefined, { allowDevFallback: false })).toThrow(/JWT_SECRET/);
    expect(resolveJwtSecret(undefined, { allowDevFallback: true })).toBeTruthy();
  });
});
