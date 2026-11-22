import { create } from 'zustand';
import { localDb } from '../db';
import { triggerSync, saveLocalProgressUpdate, addOrResetWordPlan } from '../db/syncEngine';
import { useReviewStore } from './useReviewStore';
import {
  initializeFirstStudyState,
  isWordDueForReview,
  getTodayDateStr,
} from '@shared/ebbinghaus';
import type { WordItem, StudyCheckpoint } from '@shared/types';

/**
 * 判断当前本地词库是否存在未学或正在初学中的词条
 */
export async function hasPendingStudyWords(): Promise<boolean> {
  const [allWords, allProgress] = await Promise.all([
    localDb.words.toArray(),
    localDb.progress.toArray(),
  ]);
  if (allWords.length === 0) return false;
  const progressMap = new Map(allProgress.map((p) => [p.normalizedText, p]));
  return allWords.some((w) => {
    const p = progressMap.get(w.normalizedText);
    return !p || p.status === 'unlearned' || p.status === 'learning';
  });
}

interface StudyState {
  words: WordItem[];
  allWordsPool: WordItem[];
  totalLibraryCount: number;
  todayDueReviewCount: number;
  currentIndex: number;
  currentSubStep: '1' | '2.1' | '2.2' | '2.3' | '2.4';
  checkpoint: StudyCheckpoint | null;
  isLoading: boolean;
  isCompletedAll: boolean;

  loadWordsAndProgress: (
    preferredNormalizedText?: string,
    options?: { skipSync?: boolean }
  ) => Promise<void>;
  submitWordToStudy: (rawText: string) => Promise<{ word: WordItem; isExistingReset: boolean }>;
  startStudyWord: (index: number) => void;
  moveToSubStep: (step: '1' | '2.1' | '2.2' | '2.3' | '2.4') => void;
  backToCognitiveStep: () => void;
  updateCheckpoint: (partial: Partial<StudyCheckpoint>) => void;
  completeCurrentWord: () => Promise<void>;
  resetStore: () => void;
}

const INITIAL_STATE = {
  words: [] as WordItem[],
  allWordsPool: [] as WordItem[],
  totalLibraryCount: 0,
  todayDueReviewCount: 0,
  currentIndex: 0,
  currentSubStep: '1' as const,
  checkpoint: null as StudyCheckpoint | null,
  isLoading: true,
  isCompletedAll: false,
};

export const useStudyStore = create<StudyState>((set, get) => ({
  ...INITIAL_STATE,

  loadWordsAndProgress: async (preferredNormalizedText?: string, options?: { skipSync?: boolean }) => {
    set({ isLoading: true });

    const isOnline = typeof navigator === 'undefined' || navigator.onLine;
    if (!options?.skipSync && isOnline) {
      await triggerSync().catch(() => {});
    }

    const todayStr = getTodayDateStr();
    const allWords = await localDb.words.toArray();
    const allProgress = await localDb.progress.toArray();
    const progressMap = new Map(allProgress.map((p) => [p.normalizedText, p]));

    let dueReviewCount = 0;
    for (const p of allProgress) {
      if (isWordDueForReview(p, todayStr)) {
        dueReviewCount++;
      }
    }

    // 优先筛选未学或正在初学中的词条 (status === 'unlearned' || 'learning')
    const unlearnedWords = allWords.filter((w) => {
      const p = progressMap.get(w.normalizedText);
      return !p || p.status === 'unlearned' || p.status === 'learning';
    });

    // 若指定刚添加/重置的词条，将其置顶；否则将正在学习的断点词置前，其余按最新录入/更新时间降序
    unlearnedWords.sort((a, b) => {
      if (preferredNormalizedText) {
        if (a.normalizedText === preferredNormalizedText) return -1;
        if (b.normalizedText === preferredNormalizedText) return 1;
      }
      const pa = progressMap.get(a.normalizedText);
      const pb = progressMap.get(b.normalizedText);
      const aLearning = pa?.status === 'learning' ? 1 : 0;
      const bLearning = pb?.status === 'learning' ? 1 : 0;
      if (aLearning !== bLearning) return bLearning - aLearning;
      return (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt);
    });

    if (unlearnedWords.length === 0) {
      set({
        words: [],
        allWordsPool: allWords,
        totalLibraryCount: allWords.length,
        todayDueReviewCount: dueReviewCount,
        isCompletedAll: true,
        isLoading: false,
      });
      return;
    }

    // 检查第一个词是否有保存的断点
    const firstWord = unlearnedWords[0];
    const p = progressMap.get(firstWord.normalizedText);
    const savedCp = p?.studyCheckpoint || null;

    set({
      words: unlearnedWords,
      allWordsPool: allWords,
      totalLibraryCount: allWords.length,
      todayDueReviewCount: dueReviewCount,
      currentIndex: 0,
      currentSubStep: savedCp?.step || '1',
      checkpoint: savedCp,
      isCompletedAll: false,
      isLoading: false,
    });
  },

  submitWordToStudy: async (rawText: string) => {
    const result = await addOrResetWordPlan(rawText);
    useReviewStore.getState().resetStore();
    await get().loadWordsAndProgress(result.word.normalizedText);
    return result;
  },

  startStudyWord: (index) => {
    const word = get().words[index];
    if (!word) return;
    set({
      currentIndex: index,
      currentSubStep: '1',
      checkpoint: null,
    });
  },

  moveToSubStep: (step) => {
    const { words, currentIndex, checkpoint } = get();
    const word = words[currentIndex];
    if (!word) return;

    const newCp: StudyCheckpoint = {
      step,
      dictationTargetIndex: checkpoint?.dictationTargetIndex ?? 0,
      dictationRepCount: checkpoint?.dictationRepCount ?? 0,
      pronunciationPassCount: checkpoint?.pronunciationPassCount ?? 0,
      clozeSentenceIndex: checkpoint?.clozeSentenceIndex ?? 0,
      updatedAt: Date.now(),
    };

    set({ currentSubStep: step, checkpoint: newCp });

    saveLocalProgressUpdate(word.normalizedText, {
      status: 'learning',
      studyCheckpoint: newCp,
    });
  },

  backToCognitiveStep: () => {
    const { words, currentIndex, checkpoint } = get();
    const word = words[currentIndex];
    if (!word) return;

    // FR-3.3: 退回步骤 1 重看后，重置当前项盲打已打遍数
    const resetCp: StudyCheckpoint = {
      step: '1',
      dictationTargetIndex: checkpoint?.dictationTargetIndex ?? 0,
      dictationRepCount: 0,
      pronunciationPassCount: checkpoint?.pronunciationPassCount ?? 0,
      clozeSentenceIndex: checkpoint?.clozeSentenceIndex ?? 0,
      updatedAt: Date.now(),
    };

    set({ currentSubStep: '1', checkpoint: resetCp });

    saveLocalProgressUpdate(word.normalizedText, {
      status: 'learning',
      studyCheckpoint: resetCp,
    });
  },

  updateCheckpoint: (partial) => {
    const { words, currentIndex, checkpoint, currentSubStep } = get();
    const word = words[currentIndex];
    if (!word) return;

    const mergedCp: StudyCheckpoint = {
      step: partial.step ?? checkpoint?.step ?? currentSubStep,
      dictationTargetIndex: partial.dictationTargetIndex ?? checkpoint?.dictationTargetIndex ?? 0,
      dictationRepCount: partial.dictationRepCount ?? checkpoint?.dictationRepCount ?? 0,
      pronunciationPassCount: partial.pronunciationPassCount ?? checkpoint?.pronunciationPassCount ?? 0,
      clozeSentenceIndex: partial.clozeSentenceIndex ?? checkpoint?.clozeSentenceIndex ?? 0,
      updatedAt: Date.now(),
    };

    set({ checkpoint: mergedCp });
    saveLocalProgressUpdate(word.normalizedText, {
      status: 'learning',
      studyCheckpoint: mergedCp,
    });
  },

  completeCurrentWord: async () => {
    const { words, currentIndex } = get();
    const word = words[currentIndex];
    if (!word) return;

    const initState = initializeFirstStudyState(getTodayDateStr());

    // 标记完成初学，推入艾宾浩斯复习池
    await saveLocalProgressUpdate(word.normalizedText, {
      ...initState,
      lastStudiedAt: Date.now(),
    });

    const nextIndex = currentIndex + 1;
    if (nextIndex < words.length) {
      set({
        currentIndex: nextIndex,
        currentSubStep: '1',
        checkpoint: null,
      });
    } else {
      set({ isCompletedAll: true });
    }
  },

  resetStore: () => {
    set({ ...INITIAL_STATE });
  },
}));
