import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import app from '../api/[[route]]';
import { getTodayDateStr } from '../../shared/ebbinghaus';

/**
 * 内存简易 SQLite / Mock D1 实现，用于全链路 API 接口自动化测试
 */
class MockD1Database {
  private users: Map<string, any> = new Map();
  private userWords: Map<string, any> = new Map();
  private userWordProgress: Map<string, any> = new Map();

  private progressKey(userId: string, norm: string) {
    return `${userId}::${norm}`;
  }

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
              if (!u) return { results: [] as T[] };
              return {
                results: [
                  {
                    ...u,
                    displayName: u.display_name,
                  },
                ] as T[],
              };
            }

            if (sql.includes('FROM users u') && sql.includes("u.role != 'admin'")) {
              const list = Array.from(db.users.values())
                .filter((x) => x.role !== 'admin')
                .map((u) => {
                  const prog = Array.from(db.userWordProgress.values()).filter((p) => p.user_id === u.id);
                  return {
                    id: u.id,
                    username: u.username,
                    displayName: u.display_name,
                    role: u.role,
                    createdAt: u.created_at,
                    wordCount: Array.from(db.userWords.values()).filter((w) => w.user_id === u.id).length,
                    reviewingCount: prog.filter((p) => p.status === 'learning' || p.status === 'reviewing').length,
                    masteredCount: prog.filter((p) => p.status === 'mastered').length,
                    lastActiveAt: null,
                  };
                });
              return { results: list as T[] };
            }

            if (sql.includes('SELECT COUNT(*) as count FROM user_words WHERE user_id = ?')) {
              const count = Array.from(db.userWords.values()).filter((w) => w.user_id === params[0]).length;
              return { results: [{ count }] as T[] };
            }

            if (sql.includes('FROM user_words WHERE id = ? AND user_id = ?')) {
              const [wid, uid] = params;
              const w = db.userWords.get(wid);
              return { results: (w && w.user_id === uid ? [w] : []) as T[] };
            }

            if (sql.includes('FROM user_words WHERE user_id = ? AND normalized_text = ?')) {
              const [uid, norm] = params;
              const w = Array.from(db.userWords.values()).find(
                (x) => x.user_id === uid && x.normalized_text === norm
              );
              return { results: (w ? [w] : []) as T[] };
            }

            if (sql.includes('FROM user_words uw LEFT JOIN user_word_progress uwp')) {
              const uid = params[0];
              const qLike = params.length >= 3 ? String(params[1]).replace(/^%|%$/g, '').toLowerCase() : '';
              const rows = Array.from(db.userWords.values())
                .filter((w) => {
                  if (w.user_id !== uid) return false;
                  if (!qLike) return true;
                  return (
                    w.normalized_text.toLowerCase().includes(qLike) ||
                    String(w.meanings_json || '').toLowerCase().includes(qLike)
                  );
                })
                .sort((a, b) => a.normalized_text.localeCompare(b.normalized_text))
                .map((w) => {
                  const p = db.userWordProgress.get(db.progressKey(uid, w.normalized_text));
                  return {
                    ...w,
                    status: p?.status ?? null,
                    ebbinghaus_stage: p?.ebbinghaus_stage ?? null,
                    error_count: p?.error_count ?? null,
                  };
                });
              return { results: rows as T[] };
            }

            if (sql.includes('FROM user_words WHERE user_id = ?')) {
              const words = Array.from(db.userWords.values()).filter((w) => w.user_id === params[0]);
              return { results: words as T[] };
            }

            if (sql.includes('FROM user_word_progress p INNER JOIN user_words uw') && sql.includes('p.error_count > 0')) {
              const uid = params[0];
              const rows = Array.from(db.userWordProgress.values())
                .filter((p) => p.user_id === uid && p.error_count > 0)
                .map((p) => {
                  const uw = Array.from(db.userWords.values()).find(
                    (w) => w.user_id === uid && w.normalized_text === p.normalized_text
                  );
                  return uw ? { ...p, text: uw.text, audio_us_url: uw.audio_us_url, meanings_json: uw.meanings_json } : null;
                })
                .filter(Boolean);
              return { results: rows as T[] };
            }

            if (sql.includes('FROM user_word_progress p INNER JOIN user_words uw')) {
              const uid = params[0];
              const rows = Array.from(db.userWordProgress.values()).filter((p) => {
                if (p.user_id !== uid) return false;
                return Array.from(db.userWords.values()).some(
                  (w) => w.user_id === uid && w.normalized_text === p.normalized_text
                );
              });
              return { results: rows as T[] };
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
                id, user_id, text, normalized_text, syllables,
                phonetic_us, phonetic_uk, audio_us_url, audio_uk_url,
                meanings_json, inflections_json, homophones_json, examples_json, tags_json,
                created_at, updated_at, etymology,
              ] = params;
              db.userWords.set(id, {
                id, user_id, text, normalized_text, syllables,
                phonetic_us, phonetic_uk, audio_us_url, audio_uk_url,
                meanings_json, inflections_json, homophones_json, examples_json, tags_json,
                created_at, updated_at, etymology: etymology || '',
              });
            } else if (sql.startsWith('UPDATE user_words SET')) {
              if (sql.includes('created_at = ?')) {
                const [
                  text, normalized_text, syllables, phonetic_us, phonetic_uk,
                  audio_us_url, audio_uk_url, meanings_json, inflections_json,
                  homophones_json, examples_json, tags_json, created_at, updated_at, etymology, wordId, userId,
                ] = params;
                const w = db.userWords.get(wordId);
                if (w && w.user_id === userId) {
                  Object.assign(w, {
                    text, normalized_text, syllables, phonetic_us, phonetic_uk,
                    audio_us_url, audio_uk_url, meanings_json, inflections_json,
                    homophones_json, examples_json, tags_json, created_at, updated_at,
                    etymology: etymology || '',
                  });
                }
              } else {
                const [
                  text, normalized_text, syllables, phonetic_us, phonetic_uk,
                  audio_us_url, audio_uk_url, meanings_json, inflections_json,
                  homophones_json, examples_json, tags_json, updated_at, etymology, wordId, userId,
                ] = params;
                const w = db.userWords.get(wordId);
                if (w && w.user_id === userId) {
                  Object.assign(w, {
                    text, normalized_text, syllables, phonetic_us, phonetic_uk,
                    audio_us_url, audio_uk_url, meanings_json, inflections_json,
                    homophones_json, examples_json, tags_json, updated_at,
                    etymology: etymology || '',
                  });
                }
              }
            } else if (sql.startsWith('DELETE FROM user_words WHERE id = ?')) {
              const [wordId, userId] = params;
              const w = db.userWords.get(wordId);
              if (w && w.user_id === userId) {
                db.userWords.delete(wordId);
              }
            } else if (sql.startsWith('INSERT INTO user_word_progress')) {
              if (params.length === 3) {
                const [user_id, normalized_text, updated_at] = params;
                const key = db.progressKey(user_id, normalized_text);
                db.userWordProgress.set(key, {
                  user_id,
                  normalized_text,
                  status: 'unlearned',
                  ebbinghaus_stage: 0,
                  next_review_date: null,
                  last_studied_at: null,
                  last_reviewed_date: null,
                  study_checkpoint_json: null,
                  total_review_count: 0,
                  error_count: 0,
                  stage_reset_count: 0,
                  last_error_step: null,
                  updated_at,
                });
              } else {
                const [
                  user_id, normalized_text, status, ebbinghaus_stage, next_review_date,
                  last_studied_at, last_reviewed_date, study_checkpoint_json,
                  total_review_count, error_count, stage_reset_count, last_error_step, updated_at,
                ] = params;
                const key = db.progressKey(user_id, normalized_text);
                const existing = db.userWordProgress.get(key);
                if (!existing || updated_at >= existing.updated_at) {
                  db.userWordProgress.set(key, {
                    user_id,
                    normalized_text,
                    status,
                    ebbinghaus_stage,
                    next_review_date,
                    last_studied_at:
                      status === 'unlearned' ? null : (last_studied_at ?? existing?.last_studied_at ?? null),
                    last_reviewed_date:
                      status === 'unlearned' ? null : (last_reviewed_date ?? existing?.last_reviewed_date ?? null),
                    study_checkpoint_json,
                    total_review_count,
                    error_count,
                    stage_reset_count,
                    last_error_step,
                    updated_at,
                  });
                }
              }
            } else if (sql.startsWith('UPDATE user_word_progress SET normalized_text = ?')) {
              const [newNorm, updatedAt, userId, oldNorm] = params;
              const oldKey = db.progressKey(userId, oldNorm);
              const p = db.userWordProgress.get(oldKey);
              if (p) {
                db.userWordProgress.delete(oldKey);
                db.userWordProgress.set(db.progressKey(userId, newNorm), {
                  ...p,
                  normalized_text: newNorm,
                  updated_at: updatedAt,
                });
              }
            } else if (sql.startsWith('DELETE FROM user_word_progress WHERE user_id = ? AND normalized_text = ?')) {
              const [userId, norm] = params;
              db.userWordProgress.delete(db.progressKey(userId, norm));
            } else if (sql.startsWith('DELETE FROM user_word_progress WHERE user_id = ?')) {
              const userId = params[0];
              for (const [k, v] of db.userWordProgress.entries()) {
                if (v.user_id === userId) db.userWordProgress.delete(k);
              }
            } else if (sql.startsWith('DELETE FROM user_words WHERE user_id = ?')) {
              const userId = params[0];
              for (const [k, v] of db.userWords.entries()) {
                if (v.user_id === userId) db.userWords.delete(k);
              }
            } else if (sql.startsWith('DELETE FROM users WHERE id = ?')) {
              db.users.delete(params[0]);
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
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(typeof input === 'string' ? input : input.toString());
        const q = (url.searchParams.get('q') || '').toLowerCase();
        if (url.pathname.includes('/jsonapi') && q === 'be related to') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ec: {
                word: [
                  {
                    usphone: 'biː rɪˈleɪtɪd tuː',
                    trs: [{ tr: [{ l: { i: ['与……有关：存在某种联系'] } }] }],
                  },
                ],
              },
              blng_sents_part: {
                'sentence-pair': [
                  {
                    sentence: 'This topic is related to our study.',
                    'sentence-translation': '这个主题与我们的研究有关。',
                  },
                ],
              },
            }),
          } as unknown as Response;
        }
        if (url.pathname.includes('/jsonapi') && q === 'predict') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ec: {
                word: [
                  {
                    usphone: 'prɪˈdɪkt',
                    trs: [{ tr: [{ l: { i: ['v. 预测，预言'] } }] }],
                  },
                ],
              },
            }),
          } as unknown as Response;
        }
        return { ok: false, status: 404, json: async () => ({}) } as unknown as Response;
      })
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('AC-1: admin initializes, validates username rules, and creates a regular user', async () => {
    const adminLoginRes = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'P@ss=w0rd' }),
    }, env);

    expect(adminLoginRes.status).toBe(200);
    const adminData: any = await adminLoginRes.json();
    expect(adminData.user.role).toBe('admin');
    const adminToken = adminData.token;

    // Invalid / reserved username rejected
    const badUserRes = await app.request('/api/admin/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ username: 'admin' }),
    }, env);
    expect(badUserRes.status).toBe(400);

    // Valid user created
    const createUserRes = await app.request('/api/admin/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ username: 'learner_li', displayName: '李同学' }),
    }, env);

    expect(createUserRes.status).toBe(201);
    const userData: any = await createUserRes.json();
    expect(userData.user.username).toBe('learner_li');
    expect(userData.user.role).toBe('user');

    const userLoginRes = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'learner_li', password: 'passw0rd' }),
    }, env);
    expect(userLoginRes.status).toBe(200);
    expect(((await userLoginRes.json()) as any).user.role).toBe('user');
  });

  it('AC-2: user CRUD, duplicate check, PUT normalized_text progress migration, DELETE cascade, and private isolation', async () => {
    const adminLogin = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'P@ss=w0rd' }),
    }, env);
    const adminToken = ((await adminLogin.json()) as any).token;

    await app.request('/api/admin/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ username: 'user_a', displayName: '用户A' }),
    }, env);
    await app.request('/api/admin/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ username: 'user_b', displayName: '用户B' }),
    }, env);

    const tokenA = ((await (await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'user_a', password: 'passw0rd' }),
    }, env)).json()) as any).token;

    const tokenB = ((await (await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'user_b', password: 'passw0rd' }),
    }, env)).json()) as any).token;

    // Enrich & Save
    const enrichRes = await app.request('/api/words/enrich', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ text: 'be related to' }),
    }, env);
    expect(enrichRes.status).toBe(200);
    const enriched: any = await enrichRes.json();

    const saveRes = await app.request('/api/words', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify(enriched.word),
    }, env);
    expect(saveRes.status).toBe(201);
    const savedPayload: any = await saveRes.json();
    const savedWord = savedPayload.word;
    expect(savedPayload.isExistingReset).toBe(false);
    expect(savedWord.etymology).toBeTruthy();

    // Quick POST with only { text: 'predict' } auto-enriches meanings and etymology
    const quickRes = await app.request('/api/words', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ text: 'predict' }),
    }, env);
    expect(quickRes.status).toBe(201);
    const quickData: any = await quickRes.json();
    expect(quickData.word.meanings.length).toBeGreaterThan(0);
    expect(quickData.word.etymology).toBeTruthy();
    expect(quickData.progress.status).toBe('unlearned');

    // Push reviewing progress for "be related to"
    const pushRes = await app.request('/api/sync/push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        updates: [{
          normalizedText: 'be related to',
          status: 'reviewing',
          ebbinghausStage: 4,
          totalReviewCount: 3,
          errorCount: 2,
          stageResetCount: 1,
          nextReviewDate: '2026-11-28',
          updatedAt: Date.now(),
        }],
      }),
    }, env);
    expect(pushRes.status).toBe(200);

    // Re-entering existing word/phrase resets it to a brand-new 'unlearned' plan instead of 409
    const resetRes = await app.request('/api/words', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ text: '  Be  Related   To ' }),
    }, env);
    expect(resetRes.status).toBe(200);
    const resetData: any = await resetRes.json();
    expect(resetData.isExistingReset).toBe(true);
    expect(resetData.word.id).toBe(savedWord.id);
    expect(resetData.progress.status).toBe('unlearned');
    expect(resetData.progress.ebbinghausStage).toBe(0);
    expect(resetData.progress.nextReviewDate).toBeNull();
    expect(resetData.progress.errorCount).toBe(0);

    // Re-apply reviewing progress so weakWords & edit tests continue covering PUT migration
    await app.request('/api/sync/push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        updates: [{
          normalizedText: 'be related to',
          status: 'reviewing',
          ebbinghausStage: 1,
          errorCount: 2,
          stageResetCount: 1,
          nextReviewDate: '2026-11-18',
          updatedAt: Date.now() + 50,
        }],
      }),
    }, env);

    // Edit word text -> migrates normalized_text in progress
    const putRes = await app.request(`/api/words/${savedWord.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ ...savedWord, text: 'is related to' }),
    }, env);
    expect(putRes.status).toBe(200);
    const putData: any = await putRes.json();
    expect(putData.word.normalizedText).toBe('is related to');

    const pullAfterPut: any = await (await app.request('/api/sync/pull', {
      method: 'GET',
      headers: { Authorization: `Bearer ${tokenA}` },
    }, env)).json();
    expect(pullAfterPut.words).toHaveLength(2);
    expect(pullAfterPut.progress.some((p: any) => p.normalizedText === 'is related to')).toBe(true);

    // Stats & weakWords check
    const statsRes: any = await (await app.request('/api/words/stats', {
      method: 'GET',
      headers: { Authorization: `Bearer ${tokenA}` },
    }, env)).json();
    expect(statsRes.stats.totalWords).toBe(2);
    expect(statsRes.stats.reviewingCount).toBe(1);
    expect(statsRes.weakWords).toHaveLength(1);

    // Date filter check on GET /api/words?date=YYYY-MM-DD
    const todayStr = getTodayDateStr();
    const todayWords: any = await (await app.request(`/api/words?date=${todayStr}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${tokenA}` },
    }, env)).json();
    expect(todayWords.words).toHaveLength(2);

    const otherDayWords: any = await (await app.request('/api/words?date=2000-01-01', {
      method: 'GET',
      headers: { Authorization: `Bearer ${tokenA}` },
    }, env)).json();
    expect(otherDayWords.words).toHaveLength(0);

    // Delete "be related to" cascades and clears its user_word_progress (leaving "predict")
    const delRes = await app.request(`/api/words/${savedWord.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${tokenA}` },
    }, env);
    expect(delRes.status).toBe(200);

    // Also delete "predict" to test empty pull
    const delQuickRes = await app.request(`/api/words/${quickData.word.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${tokenA}` },
    }, env);
    expect(delQuickRes.status).toBe(200);

    // Private isolation for User B
    const pullB: any = await (await app.request('/api/sync/pull', {
      method: 'GET',
      headers: { Authorization: `Bearer ${tokenB}` },
    }, env)).json();
    expect(pullB.words).toHaveLength(0);

    const pullAfterDelete: any = await (await app.request('/api/sync/pull', {
      method: 'GET',
      headers: { Authorization: `Bearer ${tokenA}` },
    }, env)).json();
    expect(pullAfterDelete.words).toHaveLength(0);
    expect(pullAfterDelete.progress).toHaveLength(0);
  });

  it('speech/evaluate requires authentication, enforces English language lock, and filters non-English interference', async () => {
    const capturedCalls: Array<{ model: string; input: any }> = [];
    const silentB64 = btoa('1234');
    const chineseNoiseB64 = btoa('cjk-noise');

    const aiEnv = {
      ...env,
      AI: {
        async run(model: string, input: any) {
          capturedCalls.push({ model, input });
          if (input.audio === silentB64) return { text: '' };
          if (input.audio === chineseNoiseB64) return { text: '谢谢观看' };
          return { text: 'hello' };
        },
      },
    };

    // Unauthenticated call must be rejected with 401
    const unauthRes = await app.request('/api/speech/evaluate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targetText: 'hello',
        audioBase64: btoa('hello-audio-bytes'),
      }),
    }, aiEnv);
    expect(unauthRes.status).toBe(401);

    // Login to acquire valid Bearer token
    const loginRes = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'P@ss=w0rd' }),
    }, aiEnv);
    const { token } = (await loginRes.json()) as any;

    const silenceRes = await app.request('/api/speech/evaluate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        targetText: 'hello',
        audioBase64: silentB64,
        recognizedTextFallback: 'hello', // Should NOT be used when Whisper ran and returned empty!
      }),
    }, aiEnv);
    expect(silenceRes.status).toBe(200);
    const silenceData: any = await silenceRes.json();
    expect(silenceData.score).toBe(0);
    expect(silenceData.isAccurate).toBe(false);

    // Verify Whisper call explicitly forced English transcription without aggressive VAD clipping
    expect(capturedCalls[0].model).toBe('@cf/openai/whisper-large-v3-turbo');
    expect(capturedCalls[0].input.language).toBe('en');
    expect(capturedCalls[0].input.task).toBe('transcribe');
    expect(capturedCalls[0].input.vad_filter).toBe(false);

    // Non-English interference is filtered out cleanly
    const cjkRes = await app.request('/api/speech/evaluate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        targetText: 'hello',
        audioBase64: chineseNoiseB64,
      }),
    }, aiEnv);
    const cjkData: any = await cjkRes.json();
    expect(cjkData.score).toBe(0);
    expect(cjkData.recognizedText).toBe('');
    expect(cjkData.feedback).toContain('英文');

    const speechRes = await app.request('/api/speech/evaluate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        targetText: 'hello',
        audioBase64: btoa('hello-audio-bytes'),
      }),
    }, aiEnv);
    expect(speechRes.status).toBe(200);
    const speechData: any = await speechRes.json();
    expect(speechData.score).toBe(100);
    expect(speechData.isAccurate).toBe(true);

    // When AI binding is absent, recognizedTextFallback from browser SpeechRecognition is evaluated
    const fallbackRes = await app.request('/api/speech/evaluate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        targetText: 'hello',
        recognizedTextFallback: 'hello',
      }),
    }, env);
    expect(fallbackRes.status).toBe(200);
    const fallbackData: any = await fallbackRes.json();
    expect(fallbackData.score).toBe(100);
    expect(fallbackData.isAccurate).toBe(true);
  });

  it('rejects non-localhost login/auth requests when JWT_SECRET is missing in production', async () => {
    const prodEnvWithoutSecret = { DB: mockDb };
    const res = await app.request('https://english-word.aubreyhan.workers.dev/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'P@ss=w0rd' }),
    }, prodEnvWithoutSecret);

    expect(res.status).toBe(500);
    const data: any = await res.json();
    expect(data.error).toBe('SERVER_CONFIG_ERROR');
  });

  it('admin can add (single & batch), list A-Z, and batch-delete a regular user words, while non-admin is forbidden', async () => {
    const adminToken = ((await (await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'P@ss=w0rd' }),
    }, env)).json()) as any).token;

    const createUserRes = await app.request('/api/admin/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ username: 'alice', displayName: 'Alice' }),
    }, env);
    const createdUser = ((await createUserRes.json()) as any).user;

    const aliceToken = ((await (await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alice', password: 'passw0rd' }),
    }, env)).json()) as any).token;

    // Non-admin cannot add/list/delete via admin user words endpoints
    const forbiddenAdd = await app.request(`/api/admin/users/${createdUser.id}/words`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({ text: 'predict' }),
    }, env);
    expect(forbiddenAdd.status).toBe(403);

    // Admin adds a single word for Alice (auto-enriched)
    const addWord1 = await app.request(`/api/admin/users/${createdUser.id}/words`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ text: 'predict' }),
    }, env);
    expect(addWord1.status).toBe(201);
    const addWord1Data: any = await addWord1.json();
    expect(addWord1Data.word.userId).toBe(createdUser.id);
    expect(addWord1Data.word.meanings.length).toBeGreaterThan(0);
    const wordPredict = addWord1Data.word;

    // Give 'predict' existing reviewing progress to verify batch import NEVER overwrites existing words or resets progress
    await app.request('/api/sync/push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({
        updates: [{
          normalizedText: 'predict',
          status: 'reviewing',
          ebbinghausStage: 3,
          totalReviewCount: 2,
          errorCount: 1,
          stageResetCount: 0,
          nextReviewDate: '2026-11-28',
          updatedAt: Date.now() + 100,
        }],
      }),
    }, env);

    // Admin batch-adds multiple words/phrases via { items } including existing 'predict' -> 'predict' MUST be skipped without overwriting!
    const batchAddRes = await app.request(`/api/admin/users/${createdUser.id}/words`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        items: [
          { text: 'predict', meanings: [{ pos: 'v.', zh: '不应覆盖的释义' }] },
          { text: 'be related to' },
          { text: 'zebra', meanings: [{ pos: 'n.', zh: '斑马' }] },
          { text: 'Be  Related To' },
        ],
      }),
    }, env);
    expect(batchAddRes.status).toBe(201);
    const batchAddData: any = await batchAddRes.json();
    expect(batchAddData.addedCount).toBe(2);
    expect(batchAddData.skippedCount).toBe(1);
    expect(batchAddData.skippedTexts).toEqual(['predict']);
    const wordBeRelated = batchAddData.words.find((w: any) => w.normalizedText === 'be related to');
    const wordZebra = batchAddData.words.find((w: any) => w.normalizedText === 'zebra');
    expect(wordBeRelated).toBeDefined();
    expect(wordZebra).toBeDefined();
    expect(wordZebra.meanings).toEqual([{ pos: 'n.', zh: '斑马' }]);
    expect(wordZebra.inflections.pastTense).toBeUndefined();

    // User batch import also skips existing words without overwriting
    const userBatchRes = await app.request('/api/words/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({
        items: [{ text: 'predict', meanings: [{ pos: 'v.', zh: '不应覆盖' }] }],
      }),
    }, env);
    expect(userBatchRes.status).toBe(201);
    const userBatchData: any = await userBatchRes.json();
    expect(userBatchData.addedCount).toBe(0);
    expect(userBatchData.skippedCount).toBe(1);

    // Verify 'predict' kept its original meaning and Stage 3 reviewing progress untouched
    const pullCheck: any = await (await app.request('/api/sync/pull', {
      method: 'GET',
      headers: { Authorization: `Bearer ${aliceToken}` },
    }, env)).json();
    const predictWord = pullCheck.words.find((w: any) => w.normalizedText === 'predict');
    const predictProg = pullCheck.progress.find((p: any) => p.normalizedText === 'predict');
    expect(predictWord.meanings[0].zh).not.toContain('不应覆盖');
    expect(predictProg.status).toBe('reviewing');
    expect(predictProg.ebbinghausStage).toBe(3);

    // Non-admin cannot list/delete via admin user words endpoints
    const forbiddenList = await app.request(`/api/admin/users/${createdUser.id}/words`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${aliceToken}` },
    }, env);
    expect(forbiddenList.status).toBe(403);

    const forbiddenBatchDelete = await app.request(`/api/admin/users/${createdUser.id}/words/batch-delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({ wordIds: [wordPredict.id] }),
    }, env);
    expect(forbiddenBatchDelete.status).toBe(403);

    // Admin lists user words sorted alphabetically A-Z
    const listRes = await app.request(`/api/admin/users/${createdUser.id}/words`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${adminToken}` },
    }, env);
    expect(listRes.status).toBe(200);
    const listData: any = await listRes.json();
    expect(listData.user.username).toBe('alice');
    expect(listData.words.map((w: any) => w.normalizedText)).toEqual([
      'be related to',
      'predict',
      'zebra',
    ]);

    // Member's sync pull receives all admin-added words immediately
    const pullBeforeDelete: any = await (await app.request('/api/sync/pull', {
      method: 'GET',
      headers: { Authorization: `Bearer ${aliceToken}` },
    }, env)).json();
    expect(pullBeforeDelete.words).toHaveLength(3);

    // Admin batch-deletes two words at once
    const batchDelRes = await app.request(`/api/admin/users/${createdUser.id}/words/batch-delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ wordIds: [wordBeRelated.id, wordZebra.id] }),
    }, env);
    expect(batchDelRes.status).toBe(200);
    const batchDelData: any = await batchDelRes.json();
    expect(batchDelData.success).toBe(true);
    expect(batchDelData.deletedCount).toBe(2);

    // Verify only unselected word remains in user's sync pull
    const pullAfterBatch: any = await (await app.request('/api/sync/pull', {
      method: 'GET',
      headers: { Authorization: `Bearer ${aliceToken}` },
    }, env)).json();
    expect(pullAfterBatch.words.map((w: any) => w.normalizedText)).toEqual(['predict']);
    expect(pullAfterBatch.progress.map((p: any) => p.normalizedText)).toEqual(['predict']);

    // Single delete still works and cleans remaining word
    const delRes = await app.request(`/api/admin/users/${createdUser.id}/words/${wordPredict.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    }, env);
    expect(delRes.status).toBe(200);

    // Deleting again returns 404
    const notFoundDel = await app.request(`/api/admin/users/${createdUser.id}/words/${wordPredict.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    }, env);
    expect(notFoundDel.status).toBe(404);

    // Verify user's sync pull is now completely empty
    const pullRes: any = await (await app.request('/api/sync/pull', {
      method: 'GET',
      headers: { Authorization: `Bearer ${aliceToken}` },
    }, env)).json();
    expect(pullRes.words).toHaveLength(0);
    expect(pullRes.progress).toHaveLength(0);
  });
});
