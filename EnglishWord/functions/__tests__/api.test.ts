import { describe, it, expect, beforeEach } from 'vitest';
import app from '../api/[[route]]';

/**
 * 内存简易 SQLite / Mock D1 实现，用于全链路 API 接口自动化测试
 */
class MockD1Database {
  private users: Map<string, any> = new Map();
  private userWords: Map<string, any> = new Map();
  private userWordProgress: Map<string, any> = new Map();

  prepare(query: string) {
    const db = this;
    return {
      bind(...params: any[]) {
        return {
          async first<T = any>(): Promise<T | null> {
            const res = await this.all<T>();
            return res.results[0] || null;
          },
          async all<T = any>(): Promise<{ results: T[] }> {
            const sql = query.replace(/\s+/g, ' ').trim();

            if (sql.includes('FROM users WHERE username = ?')) {
              const u = Array.from(db.users.values()).find((x) => x.username === params[0]);
              return { results: (u ? [u] : []) as T[] };
            }

            if (sql.includes('FROM users WHERE id = ?')) {
              const u = db.users.get(params[0]);
              return { results: (u ? [u] : []) as T[] };
            }

            if (sql.includes('FROM users u') && sql.includes("u.role != 'admin'")) {
              const list = Array.from(db.users.values())
                .filter((x) => x.role !== 'admin')
                .map((u) => ({
                  id: u.id,
                  username: u.username,
                  displayName: u.display_name,
                  role: u.role,
                  createdAt: u.created_at,
                  wordCount: Array.from(db.userWords.values()).filter((w) => w.user_id === u.id).length,
                  masteredCount: 0,
                  lastActiveAt: null,
                }));
              return { results: list as T[] };
            }

            if (sql.includes('FROM user_words WHERE user_id = ? AND normalized_text = ?')) {
              const [uid, norm] = params;
              const w = Array.from(db.userWords.values()).find(
                (x) => x.user_id === uid && x.normalized_text === norm
              );
              return { results: (w ? [w] : []) as T[] };
            }

            if (sql.includes('FROM user_words WHERE user_id = ?')) {
              const words = Array.from(db.userWords.values()).filter((w) => w.user_id === params[0]);
              return { results: words as T[] };
            }

            if (sql.includes('FROM user_word_progress WHERE user_id = ?')) {
              const progress = Array.from(db.userWordProgress.values()).filter((p) => p.user_id === params[0]);
              return { results: progress as T[] };
            }

            return { results: [] };
          },
          async run(): Promise<{ success: boolean }> {
            const sql = query.replace(/\s+/g, ' ').trim();

            if (sql.startsWith('INSERT INTO users')) {
              const [id, username, display_name, password_hash, role, created_at, updated_at] = params;
              db.users.set(id, { id, username, display_name, password_hash, role, created_at, updated_at });
            } else if (sql.startsWith('UPDATE users SET password_hash = ?')) {
              const [newHash, now, id] = params;
              const u = db.users.get(id);
              if (u) {
                u.password_hash = newHash;
                u.updated_at = now;
              }
            } else if (sql.startsWith('INSERT INTO user_words')) {
              const [
                id,
                user_id,
                text,
                normalized_text,
                syllables,
                phonetic_us,
                phonetic_uk,
                audio_us_url,
                audio_uk_url,
                meanings_json,
                inflections_json,
                homophones_json,
                examples_json,
                tags_json,
                created_at,
                updated_at,
              ] = params;
              db.userWords.set(id, {
                id,
                user_id,
                text,
                normalized_text,
                syllables,
                phonetic_us,
                phonetic_uk,
                audio_us_url,
                audio_uk_url,
                meanings_json,
                inflections_json,
                homophones_json,
                examples_json,
                tags_json,
                created_at,
                updated_at,
              });
            } else if (sql.startsWith('DELETE FROM user_words WHERE id = ?')) {
              const [wordId, userId] = params;
              const w = db.userWords.get(wordId);
              if (w && w.user_id === userId) {
                db.userWords.delete(wordId);
              }
            }

            return { success: true };
          },
        };
      },
    };
  }

  async batch(statements: any[]) {
    for (const stmt of statements) {
      await stmt.run();
    }
    return [];
  }
}

describe('Full Backend API Integration Tests', () => {
  let mockDb: MockD1Database;
  let env: any;

  beforeEach(() => {
    mockDb = new MockD1Database();
    env = {
      DB: mockDb,
      JWT_SECRET: 'test_super_secret_jwt_key_32_bytes_long!!',
    };
  });

  it('AC-1: admin initializes and creates a regular user who logs in with passw0rd', async () => {
    // 1. 系统管理员首次登录 (自举创建 admin 账号)
    const adminLoginRes = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'P@ss=w0rd' }),
    }, env);

    expect(adminLoginRes.status).toBe(200);
    const adminData: any = await adminLoginRes.json();
    expect(adminData.user.username).toBe('admin');
    expect(adminData.user.role).toBe('admin');
    const adminToken = adminData.token;

    // 2. 管理员创建新用户
    const createUserRes = await app.request('/api/admin/users', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ username: 'learner_li', displayName: '李同学' }),
    }, env);

    expect(createUserRes.status).toBe(201);
    const userData: any = await createUserRes.json();
    expect(userData.user.username).toBe('learner_li');
    expect(userData.user.role).toBe('user');

    // 3. 新用户使用默认密码 passw0rd 登录
    const userLoginRes = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'learner_li', password: 'passw0rd' }),
    }, env);

    expect(userLoginRes.status).toBe(200);
    const userLoginData: any = await userLoginRes.json();
    expect(userLoginData.user.role).toBe('user');
  });

  it('AC-2: user can enrich and save word, and duplicate check works', async () => {
    // 准备管理员并创建普通用户
    const loginRes = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'P@ss=w0rd' }),
    }, env);
    const adminToken = (await loginRes.json() as any).token;

    await app.request('/api/admin/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ username: 'user_wang', displayName: '小王' }),
    }, env);

    const uLogin = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'user_wang', password: 'passw0rd' }),
    }, env);
    const userToken = (await uLogin.json() as any).token;

    // 智能补全 be related to
    const enrichRes = await app.request('/api/words/enrich', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userToken}` },
      body: JSON.stringify({ text: 'be related to' }),
    }, env);

    expect(enrichRes.status).toBe(200);
    const enrichData: any = await enrichRes.json();
    expect(enrichData.word.normalizedText).toBe('be related to');
    expect(enrichData.word.meanings.length).toBeGreaterThan(0);

    // 保存生词到个人词库
    const saveRes = await app.request('/api/words', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userToken}` },
      body: JSON.stringify(enrichData.word),
    }, env);
    expect(saveRes.status).toBe(201);

    // 再次保存相同词条，触发 409 DUPLICATE_WORD 拦截
    const dupRes = await app.request('/api/words', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userToken}` },
      body: JSON.stringify(enrichData.word),
    }, env);
    expect(dupRes.status).toBe(409);
    const dupData: any = await dupRes.json();
    expect(dupData.error).toBe('DUPLICATE_WORD');

    // 用户拉取个人词库
    const pullRes = await app.request('/api/sync/pull', {
      method: 'GET',
      headers: { Authorization: `Bearer ${userToken}` },
    }, env);
    expect(pullRes.status).toBe(200);
    const pullData: any = await pullRes.json();
    expect(pullData.words.length).toBe(1);
    expect(pullData.words[0].normalizedText).toBe('be related to');
  });
});
