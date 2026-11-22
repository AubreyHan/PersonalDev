import React, { useState, useEffect, useRef } from 'react';
import { LetterSlotInput } from './LetterSlotInput';
import { splitSentenceForCloze } from '@shared/inflections';
import {
  createReviewStageProgress,
  recordReviewStageSuccess,
  recordReviewStageError,
} from '@shared/ebbinghaus';
import { PenTool } from 'lucide-react';
import type { WordItem } from '@shared/types';

interface StepClozeSentenceProps {
  word: WordItem;
  mode?: 'study' | 'review';
  hasStageError?: boolean;
  initialExampleIndex?: number;
  onExampleProgress?: (index: number) => void;
  onStepComplete: () => void;
  onPenaltyTriggered?: () => void;
}

export const StepClozeSentence: React.FC<StepClozeSentenceProps> = ({
  word,
  mode = 'study',
  hasStageError = false,
  initialExampleIndex = 0,
  onExampleProgress,
  onStepComplete,
  onPenaltyTriggered,
}) => {
  const [currentIdx, setCurrentIdx] = useState(initialExampleIndex);
  const [stageProgress, setStageProgress] = useState(() =>
    createReviewStageProgress(mode === 'review' && hasStageError)
  );
  const [slotResetSignal, setSlotResetSignal] = useState(0);
  const [streakNotice, setStreakNotice] = useState<string | null>(null);
  const errorResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setCurrentIdx(initialExampleIndex);
    setStageProgress(createReviewStageProgress(mode === 'review' && hasStageError));
    setSlotResetSignal(0);
    setStreakNotice(null);
  }, [word.normalizedText, mode]);

  useEffect(() => {
    return () => {
      if (errorResetTimerRef.current) {
        clearTimeout(errorResetTimerRef.current);
      }
    };
  }, []);

  const scheduleSlotReset = (delayMs: number) => {
    if (errorResetTimerRef.current) {
      clearTimeout(errorResetTimerRef.current);
      errorResetTimerRef.current = null;
    }
    if (delayMs <= 0) {
      setSlotResetSignal((n) => n + 1);
      return;
    }
    errorResetTimerRef.current = setTimeout(() => {
      errorResetTimerRef.current = null;
      setSlotResetSignal((n) => n + 1);
    }, delayMs);
  };

  const examples =
    word.examples.length > 0
      ? word.examples
      : [
          {
            en: `Please spell the target expression "${word.text}".`,
            zh: `请在语境中准确拼写目标词条。`,
            targetInSentence: word.text,
          },
        ];

  const currentExample = examples[currentIdx] || examples[0];
  const clozeSplit = splitSentenceForCloze(
    currentExample.en,
    currentExample.targetInSentence,
    word.text,
    word.inflections
  );

  const targetWord = clozeSplit.matchedTarget || word.text;

  const handleSentenceSuccess = () => {
    if (mode === 'review') {
      const { next, passed } = recordReviewStageSuccess(stageProgress);
      setStageProgress(next);

      if (!passed) {
        setStreakNotice(
          `拼写正确！已连对 ${next.consecutiveCorrect} / ${next.requiredConsecutive} 次，请再连续拼对 1 次`
        );
        scheduleSlotReset(0);
        return;
      }

      setStreakNotice(null);
      if (currentIdx + 1 < examples.length) {
        const nextIdx = currentIdx + 1;
        setCurrentIdx(nextIdx);
        setStageProgress(createReviewStageProgress(false));
        if (onExampleProgress) onExampleProgress(nextIdx);
      } else {
        setTimeout(onStepComplete, 300);
      }
      return;
    }

    if (currentIdx + 1 < examples.length) {
      setCurrentIdx(currentIdx + 1);
      if (onExampleProgress) onExampleProgress(currentIdx + 1);
    } else {
      setTimeout(onStepComplete, 300);
    }
  };

  const handleError = () => {
    if (mode === 'review') {
      setStageProgress(recordReviewStageError(stageProgress));
      setStreakNotice('拼写有误，连对次数已清零，本句需连续拼对 2 次');
      scheduleSlotReset(320);
    }
    if (onPenaltyTriggered) onPenaltyTriggered();
  };

  const handleHintUsed = () => {
    if (mode === 'review') {
      setStageProgress(recordReviewStageError(stageProgress));
      setStreakNotice('已查看提示，连对次数已清零，本句需连续拼对 2 次');
      scheduleSlotReset(0);
    }
    if (onPenaltyTriggered) onPenaltyTriggered();
  };

  return (
    <div className="max-w-2xl mx-auto bg-white rounded-3xl p-4 sm:p-8 border border-slate-200/80 shadow-lg shadow-slate-200/40 animate-in fade-in zoom-in-95 duration-200 text-center">
      {/* 顶部阶段提示 */}
      <div className="flex items-center justify-between gap-2 pb-4 border-b border-slate-100">
        <span className="flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-full bg-blue-50 text-blue-700 border border-blue-200/60 whitespace-nowrap shrink-0">
          <PenTool className="w-3.5 h-3.5 shrink-0" />
          步骤 2.4：例句填空
          <span className="hidden sm:inline"> (语境变形)</span>
        </span>
        <div className="flex items-center gap-2 shrink-0 whitespace-nowrap">
          {mode === 'review' && (
            <span
              className={`text-xs font-mono font-bold px-2 py-0.5 rounded-full border whitespace-nowrap ${
                stageProgress.requiredConsecutive === 2
                  ? 'text-amber-700 bg-amber-50 border-amber-200'
                  : 'text-blue-600 bg-blue-50 border-blue-100'
              }`}
            >
              连对 {stageProgress.consecutiveCorrect} / {stageProgress.requiredConsecutive}
            </span>
          )}
          <span className="text-xs text-slate-400 font-mono whitespace-nowrap">
            例句 {currentIdx + 1} / {examples.length}
          </span>
        </div>
      </div>

      {/* 例句中文释义与挖空展示 */}
      <div className="py-5 sm:py-6">
        <div className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">
          根据时态与语境拼写正确形态
        </div>

        {/* 中文翻译 */}
        <p className="text-sm font-semibold text-slate-700 mb-6 bg-slate-50 p-3 rounded-2xl border border-slate-100 break-words">
          {currentExample.zh}
        </p>

        {/* 英文例句与挖空格 */}
        <div className="text-base sm:text-lg font-medium text-slate-800 leading-relaxed mb-4 break-words">
          {clozeSplit.found ? (
            <>
              <span>{clozeSplit.before}</span>
              <span className="inline-block whitespace-nowrap mx-1 text-blue-600 font-bold underline decoration-blue-400 decoration-2 underline-offset-4">
                [待填空]
              </span>
              <span>{clozeSplit.after}</span>
            </>
          ) : (
            <span>{currentExample.en}</span>
          )}
        </div>

        {streakNotice && (
          <div className="mb-2 inline-block px-3 py-1 rounded-full text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200">
            {streakNotice}
          </div>
        )}

        {/* 挖空字母槽位输入 */}
        <LetterSlotInput
          key={`cloze-${word.normalizedText}-${currentIdx}`}
          targetText={targetWord}
          onComplete={handleSentenceSuccess}
          onError={handleError}
          onHintUsed={handleHintUsed}
          showHintButton={true}
          resetSignal={slotResetSignal}
        />
      </div>
    </div>
  );
};
