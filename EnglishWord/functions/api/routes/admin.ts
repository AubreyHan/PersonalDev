import { Hono } from 'hono';
import { hashPassword } from '../services/crypto';
import { authMiddleware, requireRole } from '../middleware/auth';
import { upsertUserWord } from './words';
import { normalizeText } from '../../../shared/inflections';
import type { Env, HonoVariables } from '../types';

export const adminRouter = new Hono<{ Bindings: Env; Variables: HonoVariables }>();

// 所有 admin 路由都需要 admin 角色
adminRouter.use('*', authMiddleware, requireRole('admin'));

const DEFAULT_NEW_USER_PASSWORD = 'passw0rd';

/**
 * 获取所有普通用户列表及其词条数、复习中数、已掌握数、最近活跃时间
 */
adminRouter.get('/users', async (c) => {
  const db = c.env.DB;
  const users = await db
    .prepare(
      `SELECT u.id, u.username, u.display_name as displayName, u.role, u.created_at as createdAt,
              (SELECT COUNT(*) FROM user_words uw WHERE uw.user_id = u.id) as wordCount,
              (SELECT COUNT(*) FROM user_word_progress uwp WHERE uwp.user_id = u.id AND uwp.status IN ('learning', 'reviewing')) as reviewingCount,
              (SELECT COUNT(*) FROM user_word_progress uwp WHERE uwp.user_id = u.id AND uwp.status = 'mastered') as masteredCount,
              (SELECT MAX(last_studied_at) FROM user_word_progress uwp WHERE uwp.user_id = u.id) as lastActiveAt
       FROM users u
       WHERE u.role != 'admin'
       ORDER BY u.created_at DESC`
    )
    .all<{
      id: string;
      username: string;
      displayName: string;
      role: string;
      createdAt: number;
      wordCount: number;
      reviewingCount: number;
      masteredCount: number;
      lastActiveAt: number | null;
    }>();

  return c.json({ users: users.results });
});

/**
 * 创建新用户账号 (默认密码 passw0rd)
 */
adminRouter.post('/users', async (c) => {
  const db = c.env.DB;
  const body = await c.req.json().catch(() => ({}));
  const { username, displayName } = body;

  if (!username || typeof username !== 'string') {
    return c.json({ error: 'BAD_REQUEST', message: '用户名不能为空' }, 400);
  }

  const trimmedUsername = username.trim();
  if (!/^[a-zA-Z0-9_.-]{2,32}$/.test(trimmedUsername)) {
    return c.json(
      { error: 'BAD_REQUEST', message: '用户名需为 2~32 位字母、数字、下划线、点或短横线' },
      400
    );
  }

  if (trimmedUsername.toLowerCase() === 'admin') {
    return c.json({ error: 'BAD_REQUEST', message: '该用户名已被系统保留' }, 400);
  }

  const existing = await db
    .prepare('SELECT id FROM users WHERE username = ?')
    .bind(trimmedUsername)
    .first();

  if (existing) {
    return c.json({ error: 'USERNAME_EXISTS', message: '该用户名已存在' }, 409);
  }

  const id = crypto.randomUUID();
  const passwordHash = await hashPassword(DEFAULT_NEW_USER_PASSWORD);
  const now = Date.now();

  await db
    .prepare(
      'INSERT INTO users (id, username, display_name, password_hash, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    )
    .bind(id, trimmedUsername, (displayName || trimmedUsername).trim(), passwordHash, 'user', now, now)
    .run();

  return c.json({
    user: {
      id,
      username: trimmedUsername,
      displayName: (displayName || trimmedUsername).trim(),
      role: 'user',
      createdAt: now,
      updatedAt: now,
    },
  }, 201);
});

/**
 * 重置指定用户密码为默认密码 passw0rd
 */
adminRouter.post('/users/:userId/reset-password', async (c) => {
  const db = c.env.DB;
  const userId = c.req.param('userId');

  const user = await db
    .prepare('SELECT id, role FROM users WHERE id = ?')
    .bind(userId)
    .first<{ id: string; role: string }>();

  if (!user) {
    return c.json({ error: 'NOT_FOUND', message: '用户不存在' }, 404);
  }

  if (user.role === 'admin') {
    return c.json({ error: 'FORBIDDEN', message: '不能在此重置管理员密码' }, 403);
  }

  const newHash = await hashPassword(DEFAULT_NEW_USER_PASSWORD);
  const now = Date.now();

  await db
    .prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?')
    .bind(newHash, now, userId)
    .run();

  return c.json({ success: true, message: `密码已重置为 ${DEFAULT_NEW_USER_PASSWORD}` });
});

/**
 * 彻底删除用户账号（级联清理个人词库与进度）
 */
adminRouter.delete('/users/:userId', async (c) => {
  const db = c.env.DB;
  const userId = c.req.param('userId');

  const user = await db
    .prepare('SELECT id, role FROM users WHERE id = ?')
    .bind(userId)
    .first<{ id: string; role: string }>();

  if (!user) {
    return c.json({ error: 'NOT_FOUND', message: '用户不存在' }, 404);
  }

  if (user.role === 'admin') {
    return c.json({ error: 'FORBIDDEN', message: '不能删除系统管理员账号' }, 403);
  }

  // 级联清理 user_words 与 user_word_progress
  await db.batch([
    db.prepare('DELETE FROM user_words WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM user_word_progress WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM users WHERE id = ?').bind(userId),
  ]);

  return c.json({ success: true, message: '用户账号及相关数据已成功删除' });
});

/**
 * 查看指定用户的个人词库列表（含当前学习/复习状态，支持关键词过滤）
 */
adminRouter.get('/users/:userId/words', async (c) => {
  const db = c.env.DB;
  const userId = c.req.param('userId');
  const query = c.req.query('q')?.trim().toLowerCase();

  const user = await db
    .prepare('SELECT id, username, display_name as displayName, role FROM users WHERE id = ?')
    .bind(userId)
    .first<{ id: string; username: string; displayName: string; role: string }>();

  if (!user || user.role === 'admin') {
    return c.json({ error: 'NOT_FOUND', message: '用户不存在' }, 404);
  }

  let sql = `SELECT uw.id, uw.user_id, uw.text, uw.normalized_text, uw.phonetic_us,
                    uw.meanings_json, uw.tags_json, uw.created_at, uw.updated_at,
                    uwp.status, uwp.ebbinghaus_stage, uwp.error_count
             FROM user_words uw
             LEFT JOIN user_word_progress uwp
               ON uwp.user_id = uw.user_id AND uwp.normalized_text = uw.normalized_text
             WHERE uw.user_id = ?`;
  const params: any[] = [userId];

  if (query) {
    sql += ' AND (uw.normalized_text LIKE ? OR uw.meanings_json LIKE ?)';
    params.push(`%${query}%`, `%${query}%`);
  }

  sql += ' ORDER BY uw.normalized_text ASC';

  const rows = await db.prepare(sql).bind(...params).all<any>();
  const words = rows.results.map((r) => ({
    id: r.id,
    userId: r.user_id,
    text: r.text,
    normalizedText: r.normalized_text,
    phoneticUs: r.phonetic_us || '',
    meanings: JSON.parse(r.meanings_json || '[]'),
    tags: JSON.parse(r.tags_json || '[]'),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    status: r.status || 'unlearned',
    ebbinghausStage: r.ebbinghaus_stage ?? 0,
    errorCount: r.error_count ?? 0,
  }));

  return c.json({
    user: {
      id: user.id,
      username: user.username,
      displayName: user.displayName,
    },
    words,
  });
});

/**
 * 管理员为指定普通成员添加单个或批量单词/词组（自动智能补全释义、音标、词根、变形与例句）
 */
adminRouter.post('/users/:userId/words', async (c) => {
  const db = c.env.DB;
  const userId = c.req.param('userId');
  const body = await c.req.json().catch(() => ({}));

  const user = await db
    .prepare('SELECT id, username, display_name as displayName, role FROM users WHERE id = ?')
    .bind(userId)
    .first<{ id: string; username: string; displayName: string; role: string }>();

  if (!user || user.role === 'admin') {
    return c.json({ error: 'NOT_FOUND', message: '用户不存在' }, 404);
  }

  // 支持批量添加：{ items: [{ text, meanings? }] } 或 { texts: ["predict", "be related to"] }
  if (Array.isArray(body.items) || Array.isArray(body.texts)) {
    const rawItems: Array<{ text: string; meanings?: any[] }> = Array.isArray(body.items)
      ? body.items
      : body.texts.map((t: any) => ({ text: t }));

    const seen = new Set<string>();
    const uniqueItems: Array<{ text: string; meanings?: any[] }> = [];
    for (const item of rawItems) {
      if (!item || typeof item.text !== 'string') continue;
      const cleaned = item.text.trim().replace(/\s+/g, ' ');
      if (!cleaned) continue;
      const norm = normalizeText(cleaned);
      if (!seen.has(norm)) {
        seen.add(norm);
        uniqueItems.push({ text: cleaned, meanings: item.meanings });
      }
    }

    if (uniqueItems.length === 0) {
      return c.json({ error: 'BAD_REQUEST', message: '请输入至少一个有效的单词或词组' }, 400);
    }

    if (uniqueItems.length > 30) {
      return c.json({ error: 'BAD_REQUEST', message: '单次最多批量添加 30 个词条' }, 400);
    }

    const savedWords: any[] = [];
    const skippedTexts: string[] = [];
    let addedCount = 0;

    for (const item of uniqueItems) {
      const res = await upsertUserWord(db, c.env.AI, userId, item, { skipIfExists: true });
      if (res.skipped) {
        skippedTexts.push(res.word.text);
      } else {
        savedWords.push(res.word);
        addedCount++;
      }
    }

    const skippedCount = skippedTexts.length;
    return c.json(
      {
        success: true,
        words: savedWords,
        addedCount,
        skippedCount,
        skippedTexts,
        message:
          addedCount === 0 && skippedCount > 0
            ? `粘贴的 ${skippedCount} 个词条均已存在，已跳过（未覆盖）`
            : skippedCount > 0
            ? `已为 ${user.displayName} 新增 ${addedCount} 个词条，跳过 ${skippedCount} 个已有词条（未覆盖）`
            : `已成功为 ${user.displayName} 添加 ${addedCount} 个词条`,
      },
      201
    );
  }

  // 单条添加：{ text: "predict" } 或完整词条对象
  if (typeof body.text !== 'string' || !body.text.trim()) {
    return c.json({ error: 'BAD_REQUEST', message: '单词/词组内容不能为空' }, 400);
  }

  const result = await upsertUserWord(db, c.env.AI, userId, body);
  return c.json(
    {
      success: true,
      ...result,
      message: result.isExistingReset
        ? `词条 "${result.word.text}" 已存在，已重置为待学`
        : `已成功为 ${user.displayName} 添加词条 "${result.word.text}"`,
    },
    result.isExistingReset ? 200 : 201
  );
});

/**
 * 删除指定用户的单个词条（级联清理对应的学习/复习进度）
 */
adminRouter.delete('/users/:userId/words/:wordId', async (c) => {
  const db = c.env.DB;
  const userId = c.req.param('userId');
  const wordId = c.req.param('wordId');

  const existing = await db
    .prepare('SELECT id, text, normalized_text FROM user_words WHERE id = ? AND user_id = ?')
    .bind(wordId, userId)
    .first<{ id: string; text: string; normalized_text: string }>();

  if (!existing) {
    return c.json({ error: 'NOT_FOUND', message: '该用户的词条不存在' }, 404);
  }

  await db.batch([
    db.prepare('DELETE FROM user_words WHERE id = ? AND user_id = ?').bind(wordId, userId),
    db
      .prepare('DELETE FROM user_word_progress WHERE user_id = ? AND normalized_text = ?')
      .bind(userId, existing.normalized_text),
  ]);

  return c.json({
    success: true,
    message: `已删除词条 "${existing.text}"`,
    wordId: existing.id,
    normalizedText: existing.normalized_text,
  });
});

/**
 * 批量删除指定用户的多个词条（级联清理对应的学习/复习进度）
 */
adminRouter.post('/users/:userId/words/batch-delete', async (c) => {
  const db = c.env.DB;
  const userId = c.req.param('userId');
  const body = await c.req.json().catch(() => ({}));
  const rawIds: unknown = body.wordIds;

  if (!Array.isArray(rawIds)) {
    return c.json({ error: 'BAD_REQUEST', message: '请选择要删除的词条' }, 400);
  }

  const targetIds = new Set(
    rawIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
  );
  if (targetIds.size === 0) {
    return c.json({ error: 'BAD_REQUEST', message: '请选择至少一个词条' }, 400);
  }

  const user = await db
    .prepare('SELECT id, role FROM users WHERE id = ?')
    .bind(userId)
    .first<{ id: string; role: string }>();

  if (!user || user.role === 'admin') {
    return c.json({ error: 'NOT_FOUND', message: '用户不存在' }, 404);
  }

  const allUserWords = await db
    .prepare('SELECT id, normalized_text FROM user_words WHERE user_id = ?')
    .bind(userId)
    .all<{ id: string; normalized_text: string }>();

  const matched = allUserWords.results.filter((w) => targetIds.has(w.id));
  if (matched.length === 0) {
    return c.json({ error: 'NOT_FOUND', message: '未找到可删除的词条' }, 404);
  }

  const statements: any[] = [];
  for (const w of matched) {
    statements.push(
      db.prepare('DELETE FROM user_words WHERE id = ? AND user_id = ?').bind(w.id, userId),
      db
        .prepare('DELETE FROM user_word_progress WHERE user_id = ? AND normalized_text = ?')
        .bind(userId, w.normalized_text)
    );
  }

  await db.batch(statements);

  return c.json({
    success: true,
    message: `已成功删除 ${matched.length} 个词条`,
    deletedCount: matched.length,
    deletedIds: matched.map((w) => w.id),
  });
});
