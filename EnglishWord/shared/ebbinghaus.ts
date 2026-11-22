import { UserWordProgress, StudyStatus } from './types';

export const EBBINGHAUS_INTERVALS = [1, 2, 4, 7, 15, 30] as const;

export function getTodayDateStr(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function addDays(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  date.setDate(date.getDate() + days);
  return getTodayDateStr(date);
}

/**
 * 判断单词今天是否到期需要复习（支持未复习自然顺延：nextReviewDate <= todayDateStr）
 */
export function isWordDueForReview(
  progress: Pick<UserWordProgress, 'status' | 'nextReviewDate'>,
  todayDateStr: string = getTodayDateStr()
): boolean {
  if (progress.status !== 'reviewing' || !progress.nextReviewDate) {
    return false;
  }
  return progress.nextReviewDate <= todayDateStr;
}

export interface ReviewStateUpdateResult {
  status: StudyStatus;
  ebbinghausStage: number;
  nextReviewDate: string | null;
  lastReviewedDate: string;
  totalReviewCount: number;
  errorCount: number;
  stageResetCount: number;
  lastErrorStep: '2.1' | '2.2' | '2.3' | '2.4' | null;
}

export interface ReviewPenaltyUpdateResult {
  status: StudyStatus;
  ebbinghausStage: number;
  nextReviewDate: string;
  errorCount: number;
  stageResetCount: number;
  lastErrorStep: '2.1' | '2.2' | '2.3' | '2.4' | null;
}

/**
 * 复习出错或看提示触发惩罚：
 * 立即将阶段重置回 Stage 1，并保持 nextReviewDate 为今天（强制完成当日队尾回炉重考）
 */
export function applyReviewPenaltyState(
  current: Pick<UserWordProgress, 'errorCount' | 'stageResetCount'>,
  errorStep: '2.1' | '2.2' | '2.3' | '2.4' | null = null,
  todayDateStr: string = getTodayDateStr()
): ReviewPenaltyUpdateResult {
  return {
    status: 'reviewing',
    ebbinghausStage: 1,
    nextReviewDate: todayDateStr,
    errorCount: current.errorCount + 1,
    stageResetCount: current.stageResetCount + 1,
    lastErrorStep: errorStep,
  };
}

/**
 * 当日队尾回炉重考零错误通关：
 * 保持阶段在 Stage 1（而非晋级 Stage 2），并将 nextReviewDate 设为明天 (+1 天)
 */
export function completeRequeuedReviewState(
  current: Pick<
    UserWordProgress,
    'totalReviewCount' | 'errorCount' | 'stageResetCount' | 'lastErrorStep'
  >,
  todayDateStr: string = getTodayDateStr()
): ReviewStateUpdateResult {
  return {
    status: 'reviewing',
    ebbinghausStage: 1,
    nextReviewDate: addDays(todayDateStr, EBBINGHAUS_INTERVALS[0]),
    lastReviewedDate: todayDateStr,
    totalReviewCount: current.totalReviewCount + 1,
    errorCount: current.errorCount,
    stageResetCount: current.stageResetCount,
    lastErrorStep: current.lastErrorStep,
  };
}

/**
 * 已掌握词库随机抽查零错误通关：维持 mastered 状态并累加抽查复习次数
 */
export function completeSpotCheckPassState(
  current: Pick<UserWordProgress, 'totalReviewCount' | 'errorCount' | 'stageResetCount'>,
  todayDateStr: string = getTodayDateStr()
): ReviewStateUpdateResult {
  return {
    status: 'mastered',
    ebbinghausStage: 6,
    nextReviewDate: null,
    lastReviewedDate: todayDateStr,
    totalReviewCount: current.totalReviewCount + 1,
    errorCount: current.errorCount,
    stageResetCount: current.stageResetCount,
    lastErrorStep: null,
  };
}

/**
 * 计算复习完成后的下一阶段状态：
 * - passedWithoutError = true：若 stage < 6 则 stage+1 并计算下次日期；若已是 stage 6 则标记为 mastered
 * - passedWithoutError = false (出错或看提示)：重置为 Stage 1 (nextReviewDate = today + 1d)，累加 errorCount 与 stageResetCount
 */
export function calculateNextReviewState(
  current: Pick<
    UserWordProgress,
    'status' | 'ebbinghausStage' | 'totalReviewCount' | 'errorCount' | 'stageResetCount'
  >,
  passedWithoutError: boolean,
  errorStep: '2.1' | '2.2' | '2.3' | '2.4' | null = null,
  todayDateStr: string = getTodayDateStr()
): ReviewStateUpdateResult {
  const totalReviewCount = current.totalReviewCount + 1;

  if (passedWithoutError) {
    const nextStage = current.ebbinghausStage + 1;
    if (nextStage > EBBINGHAUS_INTERVALS.length) {
      // 完成第 6 阶段（30天），标记彻底掌握
      return {
        status: 'mastered',
        ebbinghausStage: 6,
        nextReviewDate: null,
        lastReviewedDate: todayDateStr,
        totalReviewCount,
        errorCount: current.errorCount,
        stageResetCount: current.stageResetCount,
        lastErrorStep: null,
      };
    } else {
      // 晋级下一阶段，从 EBBINGHAUS_INTERVALS 获取间隔天数
      const intervalDays = EBBINGHAUS_INTERVALS[nextStage - 1];
      return {
        status: 'reviewing',
        ebbinghausStage: nextStage,
        nextReviewDate: addDays(todayDateStr, intervalDays),
        lastReviewedDate: todayDateStr,
        totalReviewCount,
        errorCount: current.errorCount,
        stageResetCount: current.stageResetCount,
        lastErrorStep: null,
      };
    }
  } else {
    // 复习中出错或看提示，重置回 Stage 1（次日必考）
    return {
      status: 'reviewing',
      ebbinghausStage: 1,
      nextReviewDate: addDays(todayDateStr, 1),
      lastReviewedDate: todayDateStr,
      totalReviewCount,
      errorCount: current.errorCount + 1,
      stageResetCount: current.stageResetCount + 1,
      lastErrorStep: errorStep,
    };
  }
}

export interface ReviewStageProgress {
  consecutiveCorrect: number;
  requiredConsecutive: 1 | 2;
}

/**
 * 复习单阶段通关规则状态机：
 * - 默认首次答对即可通过（requiredConsecutive = 1）
 * - 一旦出错或查看提示，本阶段升级为必须连续答对 2 次（requiredConsecutive = 2）且清零连对计数
 */
export function createReviewStageProgress(alreadyErrored = false): ReviewStageProgress {
  return {
    consecutiveCorrect: 0,
    requiredConsecutive: alreadyErrored ? 2 : 1,
  };
}

export function recordReviewStageSuccess(state: ReviewStageProgress): {
  next: ReviewStageProgress;
  passed: boolean;
} {
  const consecutiveCorrect = state.consecutiveCorrect + 1;
  return {
    next: {
      consecutiveCorrect,
      requiredConsecutive: state.requiredConsecutive,
    },
    passed: consecutiveCorrect >= state.requiredConsecutive,
  };
}

export function recordReviewStageError(_state: ReviewStageProgress): ReviewStageProgress {
  return {
    consecutiveCorrect: 0,
    requiredConsecutive: 2,
  };
}

/**
 * 单词初次完成学习（四步闯关完毕）后初始化进入艾宾浩斯复习池
 */
export function initializeFirstStudyState(
  todayDateStr: string = getTodayDateStr()
): Pick<
  UserWordProgress,
  'status' | 'ebbinghausStage' | 'nextReviewDate' | 'studyCheckpoint'
> {
  return {
    status: 'reviewing',
    ebbinghausStage: 1,
    nextReviewDate: addDays(todayDateStr, 1), // 次日第 1 次复习
    studyCheckpoint: null,
  };
}
