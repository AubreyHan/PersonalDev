import { create } from 'zustand';
import { localDb } from '../db';
import { triggerSync, saveLocalProgressUpdate } from '../db/syncEngine';
import {
  isWordDueForReview,
  calculateNextReviewState,
  applyReviewPenaltyState,
  completeRequeuedReviewState,
  completeSpotCheckPassState,
  getTodayDateStr,
} from '@shared/ebbinghaus';
import type { WordItem, UserWordProgress } from '@shared/types';

export type ReviewSubStep = '2.1' | '2.2' | '2.3' | '2.4';

export interface ReviewQueueItem {
  word: WordItem;
  progress: UserWordProgress;
  hasErroredInCurrentSession: boolean; // 本轮卡片尝试中是否出过错/看提示
  isRequeued: boolean;                 // 是否属于当日队尾回炉重考项
}

const createEmptyErroredSubSteps = (): Record<ReviewSubStep, boolean> => ({
  '2.1': false,
  '2.2': false,
  '2.3': false,
  '2.4': false,
});

interface ReviewState {
  reviewQueue: ReviewQueueItem[];
  allWordsPool: WordItem[];
  currentIndex: number;
  currentSubStep: ReviewSubStep;
  erroredSubSteps: Record<ReviewSubStep, boolean>; // 当前词各阶段是否出过错（出错阶段需连续答对 2 次）
  dictationTargetIndex: number;
  clozeExampleIndex: number;
  isReviewing: boolean;
  isSpotCheck: boolean; // 是否处于已掌握词抽查模式
  todayDueCount: number;
  todayCompletedCount: number;
  masteredCount: number;
  stageDistribution: Record<number, number>; // stage 1..6 counts
  isLoading: boolean;
  penaltyActive: boolean;
  showPenaltyReviewCard: boolean;

  loadReviewDashboard: () => Promise<void>;
  startTodayReview: () => Promise<void>;
  startMasteredSpotCheck: () => Promise<void>;
  moveToSubStep: (step: ReviewSubStep) => void;
  setDictationTargetIndex: (index: number) => void;
  setClozeExampleIndex: (index: number) => void;
  triggerPenalty: (step: ReviewSubStep) => Promise<void>;
  dismissPenaltyReviewCard: () => void;
  completeCurrentWord: () => Promise<void>;
  exitReview: () => void;
  resetStore: () => void;
}

const INITIAL_STATE = {
  reviewQueue: [] as ReviewQueueItem[],
  allWordsPool: [] as WordItem[],
  currentIndex: 0,
  currentSubStep: '2.1' as ReviewSubStep,
  erroredSubSteps: createEmptyErroredSubSteps(),
  dictationTargetIndex: 0,
  clozeExampleIndex: 0,
  isReviewing: false,
  isSpotCheck: false,
  todayDueCount: 0,
  todayCompletedCount: 0,
  masteredCount: 0,
  stageDistribution: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 } as Record<number, number>,
  isLoading: true,
  penaltyActive: false,
  showPenaltyReviewCard: false,
};

export const useReviewStore = create<ReviewState>((set, get) => ({
  ...INITIAL_STATE,

  loadReviewDashboard: async () => {
    set({ isLoading: true });

    const localWordCount = await localDb.words.count();
    const isOnline = typeof navigator === 'undefined' || navigator.onLine;
    if (localWordCount === 0 && isOnline) {
      await triggerSync().catch(() => {});
    } else {
      triggerSync().catch(() => {});
    }

    const todayStr = getTodayDateStr();
    const allWords = await localDb.words.toArray();
    const allProgress = await localDb.progress.toArray();
    const progressMap = new Map(allProgress.map((p) => [p.normalizedText, p]));

    let dueCount = 0;
    let completedToday = 0;
    let mastered = 0;
    const stages: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };

    for (const w of allWords) {
      const p = progressMap.get(w.normalizedText);
      if (!p) continue;

      if (p.status === 'mastered') {
        mastered++;
      } else if (p.status === 'reviewing') {
        if (p.ebbinghausStage >= 1 && p.ebbinghausStage <= 6) {
          stages[p.ebbinghausStage] = (stages[p.ebbinghausStage] || 0) + 1;
        }

        if (isWordDueForReview(p, todayStr)) {
          dueCount++;
        }
      }

      if (p.lastReviewedDate === todayStr) {
        completedToday++;
      }
    }

    set({
      allWordsPool: allWords,
      todayDueCount: dueCount,
      todayCompletedCount: completedToday,
      masteredCount: mastered,
      stageDistribution: stages,
      isLoading: false,
      isReviewing: false,
    });
  },

  startTodayReview: async () => {
    const todayStr = getTodayDateStr();
    const allWords = await localDb.words.toArray();
    const allProgress = await localDb.progress.toArray();
    const wordMap = new Map(allWords.map((w) => [w.normalizedText, w]));

    const dueQueue: ReviewQueueItem[] = [];
    for (const p of allProgress) {
      if (isWordDueForReview(p, todayStr)) {
        const w = wordMap.get(p.normalizedText);
        if (w) {
          dueQueue.push({
            word: w,
            progress: p,
            hasErroredInCurrentSession: false,
            isRequeued: false,
          });
        }
      }
    }

    // Fisher-Yates 随机洗牌（严禁提前剧透）
    for (let i = dueQueue.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [dueQueue[i], dueQueue[j]] = [dueQueue[j], dueQueue[i]];
    }

    set({
      reviewQueue: dueQueue,
      allWordsPool: allWords,
      currentIndex: 0,
      currentSubStep: '2.1',
      erroredSubSteps: createEmptyErroredSubSteps(),
      dictationTargetIndex: 0,
      clozeExampleIndex: 0,
      isReviewing: true,
      isSpotCheck: false,
      penaltyActive: false,
      showPenaltyReviewCard: false,
    });
  },

  startMasteredSpotCheck: async () => {
    const allWords = await localDb.words.toArray();
    const allProgress = await localDb.progress.toArray();
    const wordMap = new Map(allWords.map((w) => [w.normalizedText, w]));

    const masteredQueue: ReviewQueueItem[] = [];
    for (const p of allProgress) {
      if (p.status === 'mastered') {
        const w = wordMap.get(p.normalizedText);
        if (w) {
          masteredQueue.push({
            word: w,
            progress: p,
            hasErroredInCurrentSession: false,
            isRequeued: false,
          });
        }
      }
    }

    for (let i = masteredQueue.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [masteredQueue[i], masteredQueue[j]] = [masteredQueue[j], masteredQueue[i]];
    }

    set({
      reviewQueue: masteredQueue.slice(0, 10),
      allWordsPool: allWords,
      currentIndex: 0,
      currentSubStep: '2.1',
      erroredSubSteps: createEmptyErroredSubSteps(),
      dictationTargetIndex: 0,
      clozeExampleIndex: 0,
      isReviewing: true,
      isSpotCheck: true,
      penaltyActive: false,
      showPenaltyReviewCard: false,
    });
  },

  moveToSubStep: (step) => {
    set({ currentSubStep: step });
  },

  setDictationTargetIndex: (index) => {
    set({ dictationTargetIndex: index });
  },

  setClozeExampleIndex: (index) => {
    set({ clozeExampleIndex: index });
  },

  triggerPenalty: async (step) => {
    const { reviewQueue, currentIndex, erroredSubSteps } = get();
    const currentItem = reviewQueue[currentIndex];
    if (!currentItem) return;

    const nextErroredSubSteps = { ...erroredSubSteps, [step]: true };

    // 同一卡片在当前考核轮次内已触发过惩罚，确保幂等不重复追加队尾或多次累加错题统计
    if (currentItem.hasErroredInCurrentSession) {
      set({ penaltyActive: true, erroredSubSteps: nextErroredSubSteps });
      return;
    }

    const todayStr = getTodayDateStr();
    const failUpdate = applyReviewPenaltyState(currentItem.progress, step, todayStr);
    const updatedProgress: UserWordProgress = {
      ...currentItem.progress,
      ...failUpdate,
    };

    const updatedQueue = [...reviewQueue];
    updatedQueue[currentIndex] = {
      ...currentItem,
      progress: updatedProgress,
      hasErroredInCurrentSession: true,
    };
    // 今日队尾回炉重考机制：追加至队列末尾，要求稍后零错误一遍通过
    updatedQueue.push({
      word: currentItem.word,
      progress: updatedProgress,
      hasErroredInCurrentSession: false,
      isRequeued: true,
    });

    set({
      reviewQueue: updatedQueue,
      erroredSubSteps: nextErroredSubSteps,
      penaltyActive: true,
      showPenaltyReviewCard: true,
    });

    await saveLocalProgressUpdate(currentItem.word.normalizedText, failUpdate);
  },

  dismissPenaltyReviewCard: () => {
    // 关闭重温详卡后留在当前出错阶段，按「连续答对 2 次」要求完成本阶段
    set({ showPenaltyReviewCard: false });
  },

  completeCurrentWord: async () => {
    const { reviewQueue, currentIndex, isSpotCheck } = get();
    const currentItem = reviewQueue[currentIndex];
    if (!currentItem) return;

    const todayStr = getTodayDateStr();

    // 若本轮无错通过：区分回炉项（维持 Stage 1 -> 明天）、抽查项（维持 mastered）与正常晋级
    if (!currentItem.hasErroredInCurrentSession) {
      let passUpdate;
      if (currentItem.isRequeued) {
        passUpdate = completeRequeuedReviewState(currentItem.progress, todayStr);
      } else if (isSpotCheck) {
        passUpdate = completeSpotCheckPassState(currentItem.progress, todayStr);
      } else {
        passUpdate = calculateNextReviewState(currentItem.progress, true, null, todayStr);
      }
      await saveLocalProgressUpdate(currentItem.word.normalizedText, passUpdate);
    }

    const nextIndex = currentIndex + 1;
    if (nextIndex < reviewQueue.length) {
      set({
        currentIndex: nextIndex,
        currentSubStep: '2.1',
        erroredSubSteps: createEmptyErroredSubSteps(),
        dictationTargetIndex: 0,
        clozeExampleIndex: 0,
        penaltyActive: false,
        showPenaltyReviewCard: false,
      });
    } else {
      set({
        isReviewing: false,
        erroredSubSteps: createEmptyErroredSubSteps(),
        dictationTargetIndex: 0,
        clozeExampleIndex: 0,
        penaltyActive: false,
        showPenaltyReviewCard: false,
      });
      await get().loadReviewDashboard();
    }
  },

  exitReview: () => {
    set({
      isReviewing: false,
      erroredSubSteps: createEmptyErroredSubSteps(),
      dictationTargetIndex: 0,
      clozeExampleIndex: 0,
      penaltyActive: false,
      showPenaltyReviewCard: false,
    });
    get().loadReviewDashboard();
  },

  resetStore: () => {
    set({ ...INITIAL_STATE });
  },
}));
