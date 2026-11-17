import { Hono } from 'hono';
import { authMiddleware } from '../middleware/auth';
import { enrichWord } from '../services/enricher';
import { normalizeText } from '../../../shared/inflections';
import { getTodayDateStr } from '../../../shared/ebbinghaus';
import type { Env, HonoVariables } from '../types';
import type { WordItem, UserWeakWord } from '../../../shared/types';

export const wordsRouter = new Hono<{ Bindings: Env; Variables: HonoVariables }>();

// 任意登录用户均可访问
wordsRouter.use('*', authMiddleware);

function mapRowToWordItem(r: any): WordItem {
  return {
    id: r.id,
    userId: r.user_id,
    text: r.text,
    normalizedText: r.normalized_text,
    syllables: r.syllables,
    phoneticUs: r.phonetic_us,
    phoneticUk: r.phonetic_uk,
    audioUsUrl: r.audio_us_url,
    audioUkUrl: r.audio_uk_url,
    meanings: JSON.parse(r.meanings_json || '[]'),
    inflections: JSON.parse(r.inflections_json || '{}'),
    homophones: JSON.parse(r.homophones_json || '[]'),
    examples: JSON.parse(r.examples_json || '[]'),
    tags: JSON.parse(r.tags_json || '[]'),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

/**
 * 单词/词组智能补全预览
 */
wordsRouter.post('/enrich', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const { text } = body;
  if (!text || typeof text !== 'string' || !text.trim()) {
    return c.json({ error: 'BAD_REQUEST', message: '请输入要补全的单词或词组' }, 400);
  }

  const enriched = await enrichWord(text, c.env.AI);
  return c.json({ word: enriched });
});

/**
 * 获取当前用户的个人词库列表
 */
wordsRouter.get('/', async (c) => {
  const db = c.env.DB;
  const user = c.get('user')!;
  const query = c.req.query('q')?.trim().toLowerCase();
  const tag = c.req.query('tag')?.trim();

  let sql = 'SELECT * FROM user_words WHERE user_id = ?';
  const params: any[] = [user.id];

  if (query) {
    sql += ' AND (normalized_text LIKE ? OR meanings_json LIKE ?)';
    params.push(`%${query}%`, `%${query}%`);
  }

  if (tag) {
    sql += ' AND tags_json LIKE ?';
    params.push(`%"${tag}"%`);
  }

  sql += ' ORDER BY created_at DESC';

  const rows = await db.prepare(sql).bind(...params).all<any>();
  const words: WordItem[] = rows.results.map(mapRowToWordItem);

  return c.json({ words });
});

/**
 * 添加单词/词组到当前用户的个人词库
 */
wordsRouter.post('/', async (c) => {
  const db = c.env.DB;
  const user = c.get('user')!;
  const body = await c.req.json().catch(() => ({}));

  const trimmedText = typeof body.text === 'string' ? body.text.trim() : '';
  if (!trimmedText) {
    return c.json({ error: 'BAD_REQUEST', message: '单词/词组内容不能为空' }, 400);
  }

  const normalizedText = normalizeText(trimmedText);

  // 检查当前用户是否已存在该词
  const existing = await db
    .prepare('SELECT id, text FROM user_words WHERE user_id = ? AND normalized_text = ?')
    .bind(user.id, normalizedText)
    .first<{ id: string; text: string }>();

  if (existing) {
    return c.json(
      {
        error: 'DUPLICATE_WORD',
        message: `词条 "${existing.text}" 已存在于您的词库中，无需重复录入`,
        existingId: existing.id,
      },
      409
    );
  }

  const wordId = crypto.randomUUID();
  const now = Date.now();
  const audioUsUrl = body.audioUsUrl || `/api/speech/tts?text=${encodeURIComponent(trimmedText)}&accent=us`;
  const audioUkUrl = body.audioUkUrl || `/api/speech/tts?text=${encodeURIComponent(trimmedText)}&accent=uk`;
  const meanings = Array.isArray(body.meanings) ? body.meanings : [];
  const inflections = body.inflections && typeof body.inflections === 'object' ? body.inflections : {};
  const homophones = Array.isArray(body.homophones) ? body.homophones : [];
  const examples = Array.isArray(body.examples) ? body.examples : [];
  const tags = Array.isArray(body.tags) ? body.tags : [];
  const syllables = body.syllables || trimmedText;
  const phoneticUs = body.phoneticUs || '';
  const phoneticUk = body.phoneticUk || '';

  await db
    .prepare(
      `INSERT INTO user_words (
        id, user_id, text, normalized_text, syllables,
        phonetic_us, phonetic_uk, audio_us_url, audio_uk_url,
        meanings_json, inflections_json, homophones_json, examples_json, tags_json,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      wordId,
      user.id,
      trimmedText,
      normalizedText,
      syllables,
      phoneticUs,
      phoneticUk,
      audioUsUrl,
      audioUkUrl,
      JSON.stringify(meanings),
      JSON.stringify(inflections),
      JSON.stringify(homophones),
      JSON.stringify(examples),
      JSON.stringify(tags),
      now,
      now
    )
    .run();

  const word: WordItem = {
    id: wordId,
    userId: user.id,
    text: trimmedText,
    normalizedText,
    syllables,
    phoneticUs,
    phoneticUk,
    audioUsUrl,
    audioUkUrl,
    meanings,
    inflections,
    homophones,
    examples,
    tags,
    createdAt: now,
    updatedAt: now,
  };

  return c.json({ word }, 201);
});

/**
 * 编辑词条（支持拼写修正并同步迁移学习进度键值）
 */
wordsRouter.put('/:wordId', async (c) => {
  const db = c.env.DB;
  const user = c.get('user')!;
  const wordId = c.req.param('wordId');
  const body = await c.req.json().catch(() => ({}));

  const existing = await db
    .prepare('SELECT * FROM user_words WHERE id = ? AND user_id = ?')
    .bind(wordId, user.id)
    .first<any>();

  if (!existing) {
    return c.json({ error: 'NOT_FOUND', message: '词条不存在或无权编辑' }, 404);
  }

  const nextText = typeof body.text === 'string' && body.text.trim() ? body.text.trim() : existing.text;
  const nextNormalized = normalizeText(nextText);

  if (nextNormalized !== existing.normalized_text) {
    const dup = await db
      .prepare('SELECT id, text FROM user_words WHERE user_id = ? AND normalized_text = ?')
      .bind(user.id, nextNormalized)
      .first<{ id: string; text: string }>();
    if (dup && dup.id !== wordId) {
      return c.json(
        {
          error: 'DUPLICATE_WORD',
          message: `词条 "${dup.text}" 已存在于您的词库中`,
          existingId: dup.id,
        },
        409
      );
    }
  }

  const now = Date.now();
  const nextSyllables = body.syllables || nextText;
  const nextPhoneticUs = body.phoneticUs ?? existing.phonetic_us ?? '';
  const nextPhoneticUk = body.phoneticUk ?? existing.phonetic_uk ?? '';
  const nextAudioUsUrl =
    body.audioUsUrl ||
    (nextNormalized !== existing.normalized_text
      ? `/api/speech/tts?text=${encodeURIComponent(nextText)}&accent=us`
      : existing.audio_us_url);
  const nextAudioUkUrl =
    body.audioUkUrl ||
    (nextNormalized !== existing.normalized_text
      ? `/api/speech/tts?text=${encodeURIComponent(nextText)}&accent=uk`
      : existing.audio_uk_url);
  const nextMeanings = Array.isArray(body.meanings) ? body.meanings : JSON.parse(existing.meanings_json || '[]');
  const nextInflections =
    body.inflections && typeof body.inflections === 'object'
      ? body.inflections
      : JSON.parse(existing.inflections_json || '{}');
  const nextHomophones = Array.isArray(body.homophones)
    ? body.homophones
    : JSON.parse(existing.homophones_json || '[]');
  const nextExamples = Array.isArray(body.examples) ? body.examples : JSON.parse(existing.examples_json || '[]');
  const nextTags = Array.isArray(body.tags) ? body.tags : JSON.parse(existing.tags_json || '[]');

  const statements = [
    db
      .prepare(
        `UPDATE user_words SET
          text = ?, normalized_text = ?, syllables = ?, phonetic_us = ?, phonetic_uk = ?,
          audio_us_url = ?, audio_uk_url = ?, meanings_json = ?,
          inflections_json = ?, homophones_json = ?, examples_json = ?,
          tags_json = ?, updated_at = ?
         WHERE id = ? AND user_id = ?`
      )
      .bind(
        nextText,
        nextNormalized,
        nextSyllables,
        nextPhoneticUs,
        nextPhoneticUk,
        nextAudioUsUrl,
        nextAudioUkUrl,
        JSON.stringify(nextMeanings),
        JSON.stringify(nextInflections),
        JSON.stringify(nextHomophones),
        JSON.stringify(nextExamples),
        JSON.stringify(nextTags),
        now,
        wordId,
        user.id
      ),
  ];

  if (nextNormalized !== existing.normalized_text) {
    statements.push(
      db
        .prepare(
          'UPDATE user_word_progress SET normalized_text = ?, updated_at = ? WHERE user_id = ? AND normalized_text = ?'
        )
        .bind(nextNormalized, now, user.id, existing.normalized_text)
    );
  }

  await db.batch(statements);

  const word: WordItem = {
    id: wordId,
    userId: user.id,
    text: nextText,
    normalizedText: nextNormalized,
    syllables: nextSyllables,
    phoneticUs: nextPhoneticUs,
    phoneticUk: nextPhoneticUk,
    audioUsUrl: nextAudioUsUrl,
    audioUkUrl: nextAudioUkUrl,
    meanings: nextMeanings,
    inflections: nextInflections,
    homophones: nextHomophones,
    examples: nextExamples,
    tags: nextTags,
    createdAt: existing.created_at,
    updatedAt: now,
  };

  return c.json({ success: true, message: '词条更新成功', word });
});

/**
 * 删除词条（同时清理对应的学习/复习进度，避免孤立脏数据）
 */
wordsRouter.delete('/:wordId', async (c) => {
  const db = c.env.DB;
  const user = c.get('user')!;
  const wordId = c.req.param('wordId');

  const existing = await db
    .prepare('SELECT id, normalized_text FROM user_words WHERE id = ? AND user_id = ?')
    .bind(wordId, user.id)
    .first<{ id: string; normalized_text: string }>();

  if (!existing) {
    return c.json({ error: 'NOT_FOUND', message: '词条不存在或无权删除' }, 404);
  }

  await db.batch([
    db.prepare('DELETE FROM user_words WHERE id = ? AND user_id = ?').bind(wordId, user.id),
    db
      .prepare('DELETE FROM user_word_progress WHERE user_id = ? AND normalized_text = ?')
      .bind(user.id, existing.normalized_text),
  ]);

  return c.json({
    success: true,
    message: '词条已删除',
    normalizedText: existing.normalized_text,
  });
});

/**
 * 获取当前用户的学情统计与高频薄弱词榜单
 */
wordsRouter.get('/stats', async (c) => {
  const db = c.env.DB;
  const user = c.get('user')!;
  const today = getTodayDateStr();

  const totalWordsRow = await db
    .prepare('SELECT COUNT(*) as count FROM user_words WHERE user_id = ?')
    .bind(user.id)
    .first<{ count: number }>();
  const totalWords = totalWordsRow?.count || 0;

  const progressRows = await db
    .prepare(
      `SELECT p.status, p.next_review_date, p.last_reviewed_date, p.last_studied_at
       FROM user_word_progress p
       INNER JOIN user_words uw ON uw.user_id = p.user_id AND uw.normalized_text = p.normalized_text
       WHERE p.user_id = ?`
    )
    .bind(user.id)
    .all<any>();

  let learningCount = 0;
  let reviewingCount = 0;
  let masteredCount = 0;
  let todayDueReviewCount = 0;
  let todayCompletedReviewCount = 0;
  let lastActiveAt: number | null = null;

  for (const p of progressRows.results) {
    if (p.last_studied_at && (!lastActiveAt || p.last_studied_at > lastActiveAt)) {
      lastActiveAt = p.last_studied_at;
    }

    if (p.status === 'learning') {
      learningCount++;
    } else if (p.status === 'reviewing') {
      reviewingCount++;
      if (p.next_review_date && p.next_review_date <= today) {
        todayDueReviewCount++;
      }
    } else if (p.status === 'mastered') {
      masteredCount++;
    }

    if (p.last_reviewed_date === today) {
      todayCompletedReviewCount++;
    }
  }

  const unlearnedCount = Math.max(0, totalWords - learningCount - reviewingCount - masteredCount);

  // 高频薄弱错词榜单 (error_count > 0, 降序)
  const weakRows = await db
    .prepare(
      `SELECT p.normalized_text, p.error_count, p.stage_reset_count, p.last_error_step,
              p.ebbinghaus_stage, p.next_review_date,
              uw.text, uw.audio_us_url, uw.meanings_json
       FROM user_word_progress p
       INNER JOIN user_words uw ON uw.normalized_text = p.normalized_text AND uw.user_id = p.user_id
       WHERE p.user_id = ? AND p.error_count > 0
       ORDER BY p.error_count DESC, p.stage_reset_count DESC
       LIMIT 20`
    )
    .bind(user.id)
    .all<any>();

  const weakWords: UserWeakWord[] = weakRows.results.map((r) => ({
    normalizedText: r.normalized_text,
    text: r.text,
    audioUsUrl: r.audio_us_url || undefined,
    meanings: JSON.parse(r.meanings_json || '[]'),
    errorCount: r.error_count,
    stageResetCount: r.stage_reset_count,
    lastErrorStep: r.last_error_step,
    currentStage: r.ebbinghaus_stage,
    nextReviewDate: r.next_review_date,
  }));

  return c.json({
    stats: {
      userId: user.id,
      username: user.username,
      displayName: user.displayName,
      totalWords,
      unlearnedCount,
      learningCount,
      reviewingCount,
      masteredCount,
      todayDueReviewCount,
      todayCompletedReviewCount,
      lastActiveAt,
    },
    weakWords,
  });
});
