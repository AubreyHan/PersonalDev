import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import { useStudyStore, hasPendingStudyWords } from '../stores/useStudyStore';
import { useReviewStore } from '../stores/useReviewStore';
import { localDb, clearAllLocalUserData } from '../db';
import { ensureLocalDbIsolation, saveWordAndResetProgressLocally } from '../db/syncEngine';
import { getTodayDateStr, addDays } from '@shared/ebbinghaus';
import type { WordItem } from '@shared/types';

describe('User Study, Review & Multi-Tenant LocalDB Isolation', () => {
  const sampleWord: WordItem = {
    id: 'w-1',
    userId: 'u-1',
    text: 'write',
    normalizedText: 'write',
    syllables: 'write',
    phoneticUs: '/raɪt/',
    phoneticUk: '/raɪt/',
    audioUsUrl: '/api/speech/tts?text=write',
    audioUkUrl: '/api/speech/tts?text=write',
    meanings: [{ pos: 'v.', zh: '书写；写作' }],
    etymology: '源自古英语 writan（刻画、书写）。',
    inflections: {
      pastTense: 'wrote',
      pastParticiple: 'written',
      presentParticiple: 'writing',
      thirdPerson: 'writes',
    },
    homophones: ['right', 'rite'],
    examples: [
      {
        en: 'She wrote a letter yesterday.',
        zh: '她昨天写了一封信。',
        targetInSentence: 'wrote',
      },
    ],
    tags: ['核心动词'],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  beforeEach(async () => {
    await clearAllLocalUserData();
    useStudyStore.getState().resetStore();
    useReviewStore.getState().resetStore();
    await localDb.words.put(sampleWord);
  });

  it('AC-3: should progress through 4-step study and initialize into Ebbinghaus Stage 1', async () => {
    await useStudyStore.getState().loadWordsAndProgress();

    expect(useStudyStore.getState().words).toHaveLength(1);
    expect(useStudyStore.getState().currentSubStep).toBe('1');

    useStudyStore.getState().moveToSubStep('2.1');
    expect(useStudyStore.getState().currentSubStep).toBe('2.1');

    // FR-3.3 退回步骤1重看后，应重置盲打计数
    useStudyStore.getState().updateCheckpoint({ dictationRepCount: 2 });
    useStudyStore.getState().backToCognitiveStep();
    expect(useStudyStore.getState().currentSubStep).toBe('1');
    expect(useStudyStore.getState().checkpoint?.dictationRepCount).toBe(0);

    useStudyStore.getState().moveToSubStep('2.1');
    useStudyStore.getState().updateCheckpoint({ dictationRepCount: 3 });
    useStudyStore.getState().moveToSubStep('2.2');
    useStudyStore.getState().moveToSubStep('2.3');
    useStudyStore.getState().updateCheckpoint({ pronunciationPassCount: 3 });
    useStudyStore.getState().moveToSubStep('2.4');

    await useStudyStore.getState().completeCurrentWord();

    expect(await hasPendingStudyWords()).toBe(false);

    const progress = await localDb.progress.get('write');
    expect(progress).toBeDefined();
    expect(progress?.status).toBe('reviewing');
    expect(progress?.ebbinghausStage).toBe(1);
    expect(progress?.nextReviewDate).toBe(addDays(getTodayDateStr(), 1));
  });

  it('AC-4: review penalty is idempotent per card and intra-day re-queue keeps word at Stage 1 (+1d) instead of promoting to Stage 2', async () => {
    const todayStr = getTodayDateStr();
    await localDb.progress.put({
      userId: 'u-1',
      normalizedText: 'write',
      status: 'reviewing',
      ebbinghausStage: 3,
      nextReviewDate: todayStr,
      lastStudiedAt: Date.now(),
      lastReviewedDate: null,
      studyCheckpoint: null,
      totalReviewCount: 2,
      errorCount: 0,
      stageResetCount: 0,
      lastErrorStep: null,
      updatedAt: Date.now(),
    });

    const reviewStore = useReviewStore.getState();
    await reviewStore.loadReviewDashboard();
    expect(useReviewStore.getState().todayDueCount).toBe(1);

    await reviewStore.startTodayReview();
    expect(useReviewStore.getState().reviewQueue).toHaveLength(1);

    // 多次触发当前轮错误，惩罚计数与队尾追加均应幂等（仅计 1 次并追加 1 个回炉项）
    await useReviewStore.getState().triggerPenalty('2.1');
    await useReviewStore.getState().triggerPenalty('2.1');

    const afterPenalty = useReviewStore.getState();
    expect(afterPenalty.penaltyActive).toBe(true);
    expect(afterPenalty.showPenaltyReviewCard).toBe(true);
    expect(afterPenalty.reviewQueue).toHaveLength(2);
    expect(afterPenalty.reviewQueue[1].isRequeued).toBe(true);

    // 验证未通过回炉前 nextReviewDate 仍为 todayStr（防止刷新绕过当日回炉）
    let p = await localDb.progress.get('write');
    expect(p?.ebbinghausStage).toBe(1);
    expect(p?.errorCount).toBe(1);
    expect(p?.stageResetCount).toBe(1);
    expect(p?.nextReviewDate).toBe(todayStr);

    // 验证仅出错阶段 2.1 被标记需连对 2 次，其余阶段保持首遍答对即通过
    expect(useReviewStore.getState().erroredSubSteps['2.1']).toBe(true);
    expect(useReviewStore.getState().erroredSubSteps['2.2']).toBe(false);
    expect(useReviewStore.getState().erroredSubSteps['2.3']).toBe(false);
    expect(useReviewStore.getState().erroredSubSteps['2.4']).toBe(false);

    // 关闭重温卡后停留在当前出错阶段，不强制退回 2.1；后续其他阶段出错独立标记且不重复入队
    useReviewStore.getState().dismissPenaltyReviewCard();
    useReviewStore.getState().moveToSubStep('2.3');
    await useReviewStore.getState().triggerPenalty('2.3');
    expect(useReviewStore.getState().erroredSubSteps['2.3']).toBe(true);
    expect(useReviewStore.getState().reviewQueue).toHaveLength(2);
    useReviewStore.getState().dismissPenaltyReviewCard();
    expect(useReviewStore.getState().currentSubStep).toBe('2.3');

    // 完成当前带惩罚的一轮（进入队尾回炉项，且各阶段出错标记已重置）
    await useReviewStore.getState().completeCurrentWord();
    expect(useReviewStore.getState().currentIndex).toBe(1);
    expect(useReviewStore.getState().penaltyActive).toBe(false);
    expect(useReviewStore.getState().erroredSubSteps).toEqual({
      '2.1': false,
      '2.2': false,
      '2.3': false,
      '2.4': false,
    });

    // 零错误完成队尾回炉项
    await useReviewStore.getState().completeCurrentWord();

    // 关键验证：回炉完成后必须保留在 Stage 1（次日 +1 天），不能错误晋升到 Stage 2
    p = await localDb.progress.get('write');
    expect(p?.status).toBe('reviewing');
    expect(p?.ebbinghausStage).toBe(1);
    expect(p?.nextReviewDate).toBe(addDays(todayStr, 1));
    expect(p?.totalReviewCount).toBe(3);
  });

  it('AC-5: ensureLocalDbIsolation wipes previous user words/outbox when switching accounts', async () => {
    // 模拟内存 localStorage
    const store = new Map<string, string>();
    (globalThis as any).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    };

    await ensureLocalDbIsolation('u-1');
    await localDb.words.put(sampleWord);
    expect(await localDb.words.count()).toBe(1);

    // 同一用户不会清库
    await ensureLocalDbIsolation('u-1');
    expect(await localDb.words.count()).toBe(1);

    // 切换为用户 u-2，应自动清空 u-1 本地词库、进度与 outbox
    await ensureLocalDbIsolation('u-2');
    expect(await localDb.words.count()).toBe(0);
    expect(await localDb.progress.count()).toBe(0);
    expect(await localDb.syncOutbox.count()).toBe(0);
  });

  it('Req-3: re-entering a mastered/reviewing word resets local progress to unlearned and restarts at step 1', async () => {
    await localDb.progress.put({
      userId: 'u-1',
      normalizedText: 'write',
      status: 'mastered',
      ebbinghausStage: 6,
      nextReviewDate: null,
      lastStudiedAt: Date.now() - 86400000,
      lastReviewedDate: getTodayDateStr(),
      studyCheckpoint: null,
      totalReviewCount: 7,
      errorCount: 2,
      stageResetCount: 1,
      lastErrorStep: '2.1',
      updatedAt: Date.now() - 1000,
    });

    await saveWordAndResetProgressLocally({
      ...sampleWord,
      updatedAt: Date.now(),
    });

    const resetProg = await localDb.progress.get('write');
    expect(resetProg?.status).toBe('unlearned');
    expect(resetProg?.ebbinghausStage).toBe(0);
    expect(resetProg?.errorCount).toBe(0);
    expect(await hasPendingStudyWords()).toBe(true);

    await useStudyStore.getState().loadWordsAndProgress('write');
    const studyState = useStudyStore.getState();
    expect(studyState.isCompletedAll).toBe(false);
    expect(studyState.words).toHaveLength(1);
    expect(studyState.words[0].normalizedText).toBe('write');
    expect(studyState.currentSubStep).toBe('1');
    expect(studyState.checkpoint).toBeNull();
  });
});
