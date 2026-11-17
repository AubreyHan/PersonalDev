import Dexie, { type Table } from 'dexie';
import type { UserWordProgress, WordItem } from '../../shared/types';

export interface OutboxSyncItem {
  id?: number;
  userId: string;
  type: 'progress_update';
  normalizedText: string;
  payload: Partial<UserWordProgress>;
  createdAt: number;
}

export class EnglishWordLocalDB extends Dexie {
  words!: Table<WordItem, string>; // primary key: normalizedText
  progress!: Table<UserWordProgress, string>; // primary key: normalizedText
  syncOutbox!: Table<OutboxSyncItem, number>; // auto-increment id

  constructor() {
    super('EnglishWordLocalDB');
    this.version(1).stores({
      words: '&normalizedText, id, teacherId, text, createdAt',
      progress: '&normalizedText, status, ebbinghausStage, nextReviewDate, lastReviewedDate, updatedAt',
      syncOutbox: '++id, type, normalizedText, createdAt',
    });
    this.version(2).stores({
      words: '&normalizedText, id, userId, text, createdAt',
      progress: '&normalizedText, status, ebbinghausStage, nextReviewDate, lastReviewedDate, updatedAt',
      syncOutbox: '++id, type, normalizedText, createdAt',
    });
    this.version(3).stores({
      words: '&normalizedText, id, userId, text, createdAt, updatedAt',
      progress: '&normalizedText, status, ebbinghausStage, nextReviewDate, lastReviewedDate, updatedAt',
      syncOutbox: '++id, userId, type, normalizedText, createdAt',
    });
  }
}

export const localDb = new EnglishWordLocalDB();

/**
 * 彻底清空本地 IndexedDB 中的用户词库、学习进度与待同步队列（切换账号/登出必调）
 */
export async function clearAllLocalUserData(): Promise<void> {
  await localDb.transaction('rw', localDb.words, localDb.progress, localDb.syncOutbox, async () => {
    await localDb.words.clear();
    await localDb.progress.clear();
    await localDb.syncOutbox.clear();
  });
}
