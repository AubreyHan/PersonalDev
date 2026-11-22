import { Hono } from 'hono';
import { authMiddleware } from '../middleware/auth';
import { enrichWord } from '../services/enricher';
import { normalizeText, filterInflectionsByPos } from '../../../shared/inflections';
import { analyzeWordMorphology } from '../../../shared/etymology';
import { getTodayDateStr } from '../../../shared/ebbinghaus';
import type { Env, HonoVariables } from '../types';
import type { UserWordProgress, WordItem, UserWeakWord } from '../../../shared/types';

export const wordsRouter = new Hono<{ Bindings: Env; Variables: HonoVariables }>();

// 任意登录用户均可访问
wordsRouter.use('*', authMiddleware);

function buildFreshProgress(userId: string, normalizedText: string, now: number): UserWordProgress {
  return {
    userId,
    normalizedText,
    status: 'unlearned',
    ebbinghausStage: 0,
    nextReviewDate: null,
    lastStudiedAt: null,
    lastReviewedDate: null,
    studyCheckpoint: null,
    totalReviewCount: 0,
    errorCount: 0,
    stageResetCount: 0,
    lastErrorStep: null,
    updatedAt: now,
  };
}

function buildResetProgressStmt(db: any, userId: string, normalizedText: string, now: number) {
  return db
    .prepare(
      `INSERT INTO user_word_progress (
        user_id, normalized_text, status, ebbinghaus_stage, next_review_date,
        last_studied_at, last_reviewed_date, study_checkpoint_json,
        total_review_count, error_count, stage_reset_count, last_error_step,
        updated_at
      ) VALUES (?, ?, 'unlearned', 0, NULL, NULL, NULL, NULL, 0, 0, 0, NULL, ?)
      ON CONFLICT(user_id, normalized_text) DO UPDATE SET
        status = 'unlearned',
        ebbinghaus_stage = 0,
        next_review_date = NULL,
        last_studied_at = NULL,
        last_reviewed_date = NULL,
        study_checkpoint_json = NULL,
        total_review_count = 0,
        error_count = 0,
        stage_reset_count = 0,
        last_error_step = NULL,
        updated_at = excluded.updated_at`
    )
    .bind(userId, normalizedText, now);
}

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
    etymology: r.etymology || '',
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
 * 获取当前用户的个人词库列表（支持关键词、标签及添加日期 YYYY-MM-DD 筛选）
 */
wordsRouter.get('/', async (c) => {
  const db = c.env.DB;
  const user = c.get('user')!;
  const query = c.req.query('q')?.trim().toLowerCase();
  const tag = c.req.query('tag')?.trim();
  const dateFilter = c.req.query('date')?.trim();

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
  let words: WordItem[] = rows.results.map(mapRowToWordItem);

  if (dateFilter && /^\d{4}-\d{2}-\d{2}$/.test(dateFilter)) {
    words = words.filter((w) => getTodayDateStr(new Date(w.createdAt)) === dateFilter);
  }

  return c.json({ words });
});

/**
 * 为指定用户添加或重置单个单词/词组（支持仅传 `{ text }` 自动智能补全；
 * 默认单条重录重置进度为 unlearned；当 `options.skipIfExists === true` 时，已存在词条直接跳过不覆盖）
 */
export async function upsertUserWord(
  db: Env['DB'],
  ai: Env['AI'],
  userId: string,
  body: any,
  options?: { skipIfExists?: boolean }
): Promise<{
  word: WordItem;
  progress: UserWordProgress | null;
  isExistingReset: boolean;
  skipped: boolean;
}> {
  const trimmedText =
    typeof body.text === 'string' ? body.text.trim().replace(/\s+/g, ' ') : '';
  if (!trimmedText) {
    throw new Error('EMPTY_WORD_TEXT');
  }

  const normalizedText = normalizeText(trimmedText);
  const now = Date.now();
  const freshProgress = buildFreshProgress(userId, normalizedText, now);

  const hasBodyMeanings =
    Array.isArray(body.meanings) &&
    body.meanings.some((m: any) => typeof m?.zh === 'string' && m.zh.trim().length > 0);
  const hasBodyExamples =
    Array.isArray(body.examples) &&
    body.examples.some((ex: any) => typeof ex?.en === 'string' && ex.en.trim().length > 0);
  const hasBodyPhonetic = typeof body.phoneticUs === 'string' && body.phoneticUs.trim().length > 0;
  const needsEnrichForNew = !hasBodyMeanings || (!hasBodyExamples && !hasBodyPhonetic);

  const existing = await db
    .prepare('SELECT * FROM user_words WHERE user_id = ? AND normalized_text = ?')
    .bind(userId, normalizedText)
    .first<any>();

  if (existing) {
    if (options?.skipIfExists) {
      return {
        word: mapRowToWordItem(existing),
        progress: null,
        isExistingReset: false,
        skipped: true,
      };
    }

    const existingMeanings = JSON.parse(existing.meanings_json || '[]');
    const existingTags = JSON.parse(existing.tags_json || '[]');
    const shouldEnrich =
      (!hasBodyMeanings && (!existing.etymology || existingMeanings.length === 0)) ||
      (hasBodyMeanings && !hasBodyExamples && !existing.phonetic_us);
    const enriched = shouldEnrich ? await enrichWord(trimmedText, ai) : null;

    const nextText = trimmedText;
    const nextSyllables =
      (typeof body.syllables === 'string' && body.syllables.trim()) ||
      enriched?.syllables ||
      existing.syllables ||
      trimmedText;
    const nextPhoneticUs =
      (typeof body.phoneticUs === 'string' && body.phoneticUs.trim()) ||
      enriched?.phoneticUs ||
      existing.phonetic_us ||
      '';
    const nextPhoneticUk =
      (typeof body.phoneticUk === 'string' && body.phoneticUk.trim()) ||
      enriched?.phoneticUk ||
      existing.phonetic_uk ||
      nextPhoneticUs;
    const nextAudioUsUrl =
      body.audioUsUrl ||
      enriched?.audioUsUrl ||
      existing.audio_us_url ||
      `/api/speech/tts?text=${encodeURIComponent(trimmedText)}&accent=us`;
    const nextAudioUkUrl =
      body.audioUkUrl ||
      enriched?.audioUkUrl ||
      existing.audio_uk_url ||
      `/api/speech/tts?text=${encodeURIComponent(trimmedText)}&accent=uk`;
    const nextMeanings = hasBodyMeanings
      ? body.meanings
      : enriched?.meanings && enriched.meanings.length > 0
      ? enriched.meanings
      : existingMeanings;
    const nextInflections =
      body.inflections && typeof body.inflections === 'object' && hasBodyMeanings
        ? body.inflections
        : enriched?.inflections || JSON.parse(existing.inflections_json || '{}');
    const nextHomophones = Array.isArray(body.homophones) && body.homophones.length > 0
      ? body.homophones
      : enriched?.homophones || JSON.parse(existing.homophones_json || '[]');
    const nextExamples =
      Array.isArray(body.examples) && body.examples.some((ex: any) => typeof ex?.en === 'string' && ex.en.trim())
        ? body.examples
        : enriched?.examples || JSON.parse(existing.examples_json || '[]');
    const nextTags =
      Array.isArray(body.tags) && body.tags.length > 0
        ? body.tags
        : existingTags.length > 0
        ? existingTags
        : enriched?.tags || [];
    const nextEtymology =
      (typeof body.etymology === 'string' && body.etymology.trim()) ||
      enriched?.etymology ||
      (typeof existing.etymology === 'string' && existing.etymology.trim()) ||
      analyzeWordMorphology(trimmedText);

    await db.batch([
      db
        .prepare(
          `UPDATE user_words SET
            text = ?, normalized_text = ?, syllables = ?, phonetic_us = ?, phonetic_uk = ?,
            audio_us_url = ?, audio_uk_url = ?, meanings_json = ?,
            inflections_json = ?, homophones_json = ?, examples_json = ?,
            tags_json = ?, created_at = ?, updated_at = ?, etymology = ?
           WHERE id = ? AND user_id = ?`
        )
        .bind(
          nextText,
          normalizedText,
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
          now,
          nextEtymology,
          existing.id,
          userId
        ),
      buildResetProgressStmt(db, userId, normalizedText, now),
    ]);

    const word: WordItem = {
      id: existing.id,
      userId,
      text: nextText,
      normalizedText,
      syllables: nextSyllables,
      phoneticUs: nextPhoneticUs,
      phoneticUk: nextPhoneticUk,
      audioUsUrl: nextAudioUsUrl,
      audioUkUrl: nextAudioUkUrl,
      meanings: nextMeanings,
      etymology: nextEtymology,
      inflections: nextInflections,
      homophones: nextHomophones,
      examples: nextExamples,
      tags: nextTags,
      createdAt: now,
      updatedAt: now,
    };

    return { word, progress: freshProgress, isExistingReset: true, skipped: false };
  }

  // 新词条：若仅传入文本，或仅携带粘贴的简略中文释义但缺少音标/例句，自动调用智能补全
  const enriched = needsEnrichForNew ? await enrichWord(trimmedText, ai) : null;

  const wordId = crypto.randomUUID();
  const audioUsUrl =
    body.audioUsUrl ||
    enriched?.audioUsUrl ||
    `/api/speech/tts?text=${encodeURIComponent(trimmedText)}&accent=us`;
  const audioUkUrl =
    body.audioUkUrl ||
    enriched?.audioUkUrl ||
    `/api/speech/tts?text=${encodeURIComponent(trimmedText)}&accent=uk`;
  const meanings = hasBodyMeanings ? body.meanings : enriched?.meanings || [];
  const rawInflections =
    body.inflections && typeof body.inflections === 'object' && Object.keys(body.inflections).length > 0
      ? body.inflections
      : enriched?.inflections || {};
  const inflections = filterInflectionsByPos(trimmedText, rawInflections, meanings);
  const homophones =
    Array.isArray(body.homophones) && body.homophones.length > 0
      ? body.homophones
      : enriched?.homophones || [];
  const examples =
    Array.isArray(body.examples) && body.examples.some((ex: any) => typeof ex?.en === 'string' && ex.en.trim())
      ? body.examples
      : enriched?.examples || [];
  const tags =
    Array.isArray(body.tags) && body.tags.length > 0 ? body.tags : enriched?.tags || [];
  const syllables =
    (typeof body.syllables === 'string' && body.syllables.trim()) ||
    enriched?.syllables ||
    trimmedText;
  const phoneticUs =
    (typeof body.phoneticUs === 'string' && body.phoneticUs.trim()) ||
    enriched?.phoneticUs ||
    '';
  const phoneticUk =
    (typeof body.phoneticUk === 'string' && body.phoneticUk.trim()) ||
    enriched?.phoneticUk ||
    phoneticUs;
  const etymology =
    (typeof body.etymology === 'string' && body.etymology.trim()) ||
    enriched?.etymology ||
    analyzeWordMorphology(trimmedText);

  await db.batch([
    db
      .prepare(
        `INSERT INTO user_words (
          id, user_id, text, normalized_text, syllables,
          phonetic_us, phonetic_uk, audio_us_url, audio_uk_url,
          meanings_json, inflections_json, homophones_json, examples_json, tags_json,
          created_at, updated_at, etymology
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        wordId,
        userId,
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
        now,
        etymology
      ),
    buildResetProgressStmt(db, userId, normalizedText, now),
  ]);

  const word: WordItem = {
    id: wordId,
    userId,
    text: trimmedText,
    normalizedText,
    syllables,
    phoneticUs,
    phoneticUk,
    audioUsUrl,
    audioUkUrl,
    meanings,
    etymology,
    inflections,
    homophones,
    examples,
    tags,
    createdAt: now,
    updatedAt: now,
  };

  return { word, progress: freshProgress, isExistingReset: false, skipped: false };
}

/**
 * 添加单词/词组到当前用户的个人词库；
 * 支持仅传 `{ text }` 自动智能补全；若录入已有词条，重置其学习计划从头按新词开始。
 */
wordsRouter.post('/', async (c) => {
  const db = c.env.DB;
  const user = c.get('user')!;
  const body = await c.req.json().catch(() => ({}));

  if (typeof body.text !== 'string' || !body.text.trim()) {
    return c.json({ error: 'BAD_REQUEST', message: '单词/词组内容不能为空' }, 400);
  }

  const result = await upsertUserWord(db, c.env.AI, user.id, body);
  return c.json(result, result.isExistingReset ? 200 : 201);
});

/**
 * 批量导入个人单词/词组（支持携带解析后的词性与释义，单次最多 30 条）
 */
wordsRouter.post('/batch', async (c) => {
  const db = c.env.DB;
  const user = c.get('user')!;
  const body = await c.req.json().catch(() => ({}));

  const rawItems: Array<{ text: string; meanings?: any[] }> = Array.isArray(body.items)
    ? body.items
    : Array.isArray(body.texts)
    ? body.texts.map((t: any) => ({ text: t }))
    : [];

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
    return c.json({ error: 'BAD_REQUEST', message: '单次批量导入最多 30 个词条' }, 400);
  }

  const savedWords: WordItem[] = [];
  const savedProgress: UserWordProgress[] = [];
  const skippedTexts: string[] = [];
  let addedCount = 0;

  for (const item of uniqueItems) {
    const res = await upsertUserWord(db, c.env.AI, user.id, item, { skipIfExists: true });
    if (res.skipped) {
      skippedTexts.push(res.word.text);
    } else {
      savedWords.push(res.word);
      if (res.progress) savedProgress.push(res.progress);
      addedCount++;
    }
  }

  return c.json(
    {
      success: true,
      words: savedWords,
      progressList: savedProgress,
      addedCount,
      skippedCount: skippedTexts.length,
      skippedTexts,
    },
    201
  );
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

  const nextText =
    typeof body.text === 'string' && body.text.trim()
      ? body.text.trim().replace(/\s+/g, ' ')
      : existing.text;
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
  const nextEtymology =
    typeof body.etymology === 'string' ? body.etymology.trim() : existing.etymology || '';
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
          tags_json = ?, updated_at = ?, etymology = ?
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
        nextEtymology,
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
    etymology: nextEtymology,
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
