import Dexie, { type Table } from 'dexie';
import type { UserWordProgress, WordItem } from '../../shared/types';

export interface OutboxSyncItem {
  id?: number;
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
    this.version(2).stores({
      words: '&normalizedText, id, userId, text, createdAt',
      progress: '&normalizedText, status, ebbinghausStage, nextReviewDate, lastReviewedDate, updatedAt',
      syncOutbox: '++id, type, normalizedText, createdAt',
    });
  }
}

export const localDb = new EnglishWordLocalDB();
