import { localDb, clearAllLocalUserData } from './index';
import {
  apiRequest,
  getStoredToken,
  getStoredUser,
  getStoredDbOwner,
  setStoredDbOwner,
} from '../services/apiClient';
import { prefetchWordAudio } from './audioCache';
import { normalizeText } from '../../shared/inflections';
import type { UserWordProgress, WordItem } from '../../shared/types';

let activeSyncPromise: Promise<boolean> | null = null;
const newUnlearnedWordListeners = new Set<(newNormalizedTexts: string[]) => void>();

/**
 * 订阅云端同步到达的新增/重置待学词条事件（用于自动引导成员进入学习阶段）
 */
export function subscribeNewUnlearnedWords(
  listener: (newNormalizedTexts: string[]) => void
): () => void {
  newUnlearnedWordListeners.add(listener);
  return () => {
    newUnlearnedWordListeners.delete(listener);
  };
}

/**
 * 确保本地 IndexedDB 与当前登录用户一一对应：若发现换号或历史无主数据，先清空再绑定归属
 */
export async function ensureLocalDbIsolation(userId: string): Promise<void> {
  const currentOwner = getStoredDbOwner();
  if (currentOwner !== userId) {
    await clearAllLocalUserData();
    setStoredDbOwner(userId);
  }
}

/**
 * 执行一次全量/增量双向同步 (Push + Pull)，并发调用复用同一 in-flight Promise
 */
export function triggerSync(): Promise<boolean> {
  if (activeSyncPromise) {
    return activeSyncPromise;
  }

  activeSyncPromise = (async () => {
    const token = getStoredToken();
    const user = getStoredUser();

    if (
      !token ||
      !user ||
      user.role === 'admin' ||
      (typeof navigator !== 'undefined' && !navigator.onLine)
    ) {
      return false;
    }

    try {
      await ensureLocalDbIsolation(user.id);

      // 1. 先 Push 属于当前用户的本地 Outbox 变更
      const allOutbox = await localDb.syncOutbox.toArray();
      const ownOutbox = allOutbox.filter((item) => !item.userId || item.userId === user.id);
      if (ownOutbox.length > 0) {
        const updates = ownOutbox.map((item) => item.payload);
        await apiRequest('/api/sync/push', {
          method: 'POST',
          body: JSON.stringify({ updates }),
        });
        const ids = ownOutbox.map((item) => item.id!).filter(Boolean);
        await localDb.syncOutbox.bulkDelete(ids);
      }

      // 2. 从服务端 Pull 最新个人词库和云端进度
      const pullData = await apiRequest('/api/sync/pull');
      const { words, progress } = pullData as {
        words?: WordItem[];
        progress?: UserWordProgress[];
      };

      const pulledWords = Array.isArray(words) ? words : [];
      const pulledProgress = Array.isArray(progress) ? progress : [];

      // 3. 在单次 RW 事务中原子更新词库并智能合并进度，同时识别云端新下发的待学词条
      const newlyArrivedUnlearned: string[] = [];

      await localDb.transaction(
        'rw',
        localDb.words,
        localDb.progress,
        localDb.syncOutbox,
        async () => {
          const prevWords = await localDb.words.toArray();
          const prevWordSet = new Set(prevWords.map((w) => w.normalizedText));

          await localDb.words.clear();
          if (pulledWords.length > 0) {
            await localDb.words.bulkPut(pulledWords);
          }

          const validNorms = new Set(pulledWords.map((w) => w.normalizedText));
          const existingProgress = await localDb.progress.toArray();
          const localMap = new Map(existingProgress.map((p) => [p.normalizedText, p]));

          const remainingOutbox = await localDb.syncOutbox.toArray();
          const pendingNorms = new Set(remainingOutbox.map((item) => item.normalizedText));

          const mergedProgress: UserWordProgress[] = [];
          const handledNorms = new Set<string>();

          for (const remote of pulledProgress) {
            if (!validNorms.has(remote.normalizedText)) continue;
            handledNorms.add(remote.normalizedText);
            const local = localMap.get(remote.normalizedText);
            if (local && (pendingNorms.has(remote.normalizedText) || local.updatedAt > remote.updatedAt)) {
              mergedProgress.push(local);
            } else {
              mergedProgress.push(remote);
            }
          }

          for (const local of existingProgress) {
            if (!validNorms.has(local.normalizedText)) continue;
            if (!handledNorms.has(local.normalizedText)) {
              mergedProgress.push(local);
            }
          }

          const mergedProgressMap = new Map(mergedProgress.map((p) => [p.normalizedText, p]));
          for (const w of pulledWords) {
            const norm = w.normalizedText;
            const prevProg = localMap.get(norm);
            const nextProg = mergedProgressMap.get(norm);
            const isNowUnlearned = !nextProg || nextProg.status === 'unlearned';
            const wasPreviouslyPresent = prevWordSet.has(norm);
            const wasResetFromCompleted =
              wasPreviouslyPresent &&
              prevProg &&
              (prevProg.status === 'reviewing' || prevProg.status === 'mastered') &&
              isNowUnlearned;

            if ((!wasPreviouslyPresent && isNowUnlearned) || wasResetFromCompleted) {
              newlyArrivedUnlearned.push(norm);
            }
          }

          await localDb.progress.clear();
          if (mergedProgress.length > 0) {
            await localDb.progress.bulkPut(mergedProgress);
          }
        }
      );

      if (pulledWords.length > 0) {
        const audioUrls = pulledWords.map((w) => w.audioUsUrl).filter(Boolean);
        prefetchWordAudio(audioUrls);
      }

      if (newlyArrivedUnlearned.length > 0) {
        for (const listener of newUnlearnedWordListeners) {
          try {
            listener(newlyArrivedUnlearned);
          } catch {
            // 忽略监听回调异常
          }
        }
      }

      return true;
    } catch (err) {
      console.warn('[SyncEngine] 同步发生波动，将在网络稳定后重试', err);
      return false;
    } finally {
      activeSyncPromise = null;
    }
  })();

  return activeSyncPromise;
}

/**
 * 词库增改后立即透写本地 IndexedDB，确保切到“今日学习/复习”立即可见
 */
export async function upsertLocalWord(word: WordItem): Promise<void> {
  await localDb.words.put(word);
  if (word.audioUsUrl) {
    prefetchWordAudio([word.audioUsUrl]);
  }
}

/**
 * 写入词条并在本地 IndexedDB 中清空旧 Outbox、将学习进度重置为全新 'unlearned' 状态
 */
export async function saveWordAndResetProgressLocally(
  word: WordItem,
  serverProgress?: UserWordProgress
): Promise<void> {
  const now = Date.now();
  const userId = word.userId || getStoredUser()?.id || '';
  const freshProgress: UserWordProgress = serverProgress || {
    userId,
    normalizedText: word.normalizedText,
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

  await localDb.transaction('rw', localDb.words, localDb.progress, localDb.syncOutbox, async () => {
    await localDb.words.put(word);
    await localDb.syncOutbox.where('normalizedText').equals(word.normalizedText).delete();
    await localDb.progress.put(freshProgress);
  });

  if (word.audioUsUrl) {
    prefetchWordAudio([word.audioUsUrl]);
  }
}

/**
 * 快速录入单词或词组（联网自动智能补全；若词库中已存在该词，则重置进度并按新单词开始学习计划）
 */
export async function addOrResetWordPlan(
  rawText: string
): Promise<{ word: WordItem; isExistingReset: boolean }> {
  const cleaned = rawText.trim().replace(/\s+/g, ' ');
  if (!cleaned) {
    throw new Error('请输入要学习的单词或词组');
  }

  const isOnline = typeof navigator === 'undefined' || navigator.onLine;
  if (isOnline) {
    const res = await apiRequest('/api/words', {
      method: 'POST',
      body: JSON.stringify({ text: cleaned }),
    });
    await saveWordAndResetProgressLocally(res.word, res.progress);
    return {
      word: res.word as WordItem,
      isExistingReset: Boolean(res.isExistingReset),
    };
  }

  const norm = normalizeText(cleaned);
  const existingLocal = await localDb.words.get(norm);
  if (!existingLocal) {
    throw new Error('当前处于离线模式，首次录入新词需联网智能补全；已有词可直接离线重学');
  }

  const now = Date.now();
  const updatedWord: WordItem = {
    ...existingLocal,
    text: cleaned,
    createdAt: now,
    updatedAt: now,
  };
  await saveWordAndResetProgressLocally(updatedWord);
  const freshProg = await localDb.progress.get(norm);
  if (freshProg) {
    await localDb.syncOutbox.add({
      userId: freshProg.userId,
      type: 'progress_update',
      normalizedText: norm,
      payload: freshProg,
      createdAt: now,
    });
  }

  return {
    word: updatedWord,
    isExistingReset: true,
  };
}

/**
 * 词条改名或删词后同步更新/清理本地 IndexedDB（含进度清理）
 */
export async function updateLocalWordAndMigrateProgress(
  oldNormalizedText: string,
  updatedWord: WordItem
): Promise<void> {
  await localDb.transaction('rw', localDb.words, localDb.progress, localDb.syncOutbox, async () => {
    if (oldNormalizedText !== updatedWord.normalizedText) {
      await localDb.words.delete(oldNormalizedText);
      const oldProg = await localDb.progress.get(oldNormalizedText);
      if (oldProg) {
        await localDb.progress.delete(oldNormalizedText);
        await localDb.progress.put({
          ...oldProg,
          normalizedText: updatedWord.normalizedText,
          updatedAt: Date.now(),
        });
      }
      await localDb.syncOutbox.where('normalizedText').equals(oldNormalizedText).delete();
    }
    await localDb.words.put(updatedWord);
  });
}

export async function deleteLocalWord(normalizedText: string): Promise<void> {
  await localDb.transaction('rw', localDb.words, localDb.progress, localDb.syncOutbox, async () => {
    await localDb.words.delete(normalizedText);
    await localDb.progress.delete(normalizedText);
    await localDb.syncOutbox.where('normalizedText').equals(normalizedText).delete();
  });
}

/**
 * 记录一条本地进度变更：写入 IndexedDB progress，并追加到 syncOutbox
 */
export async function saveLocalProgressUpdate(
  normalizedText: string,
  update: Partial<UserWordProgress>
): Promise<void> {
  const existing = await localDb.progress.get(normalizedText);
  const now = Date.now();
  const userId = existing?.userId || update.userId || getStoredUser()?.id || '';

  const merged: UserWordProgress = {
    userId,
    normalizedText,
    status: update.status ?? existing?.status ?? 'unlearned',
    ebbinghausStage: update.ebbinghausStage ?? existing?.ebbinghausStage ?? 0,
    nextReviewDate:
      update.nextReviewDate !== undefined ? update.nextReviewDate : (existing?.nextReviewDate ?? null),
    lastStudiedAt:
      update.lastStudiedAt !== undefined ? update.lastStudiedAt : (existing?.lastStudiedAt ?? now),
    lastReviewedDate:
      update.lastReviewedDate !== undefined ? update.lastReviewedDate : (existing?.lastReviewedDate ?? null),
    studyCheckpoint:
      update.studyCheckpoint !== undefined ? update.studyCheckpoint : (existing?.studyCheckpoint ?? null),
    totalReviewCount: update.totalReviewCount ?? existing?.totalReviewCount ?? 0,
    errorCount: update.errorCount ?? existing?.errorCount ?? 0,
    stageResetCount: update.stageResetCount ?? existing?.stageResetCount ?? 0,
    lastErrorStep:
      update.lastErrorStep !== undefined ? update.lastErrorStep : (existing?.lastErrorStep ?? null),
    updatedAt: now,
  };

  await localDb.progress.put(merged);

  await localDb.syncOutbox.add({
    userId,
    type: 'progress_update',
    normalizedText,
    payload: merged,
    createdAt: now,
  });

  // 尝试后台触发网络推送
  if (typeof navigator === 'undefined' || navigator.onLine) {
    triggerSync().catch(() => {});
  }
}

// 监听网络恢复，自动触发同步
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    triggerSync().catch(() => {});
  });
}
