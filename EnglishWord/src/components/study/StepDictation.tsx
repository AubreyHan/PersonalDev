import React, { useState, useEffect, useRef } from 'react';
import { LetterSlotInput } from './LetterSlotInput';
import { Volume2, Headphones, ArrowLeft } from 'lucide-react';
import { playWordAudio } from '../../db/audioCache';
import { mergeWordInflections } from '@shared/inflections';
import {
  createReviewStageProgress,
  recordReviewStageSuccess,
  recordReviewStageError,
} from '@shared/ebbinghaus';
import type { WordItem, MergedInflectionItem } from '@shared/types';

interface StepDictationProps {
  word: WordItem;
  mode: 'study' | 'review';
  hasStageError?: boolean;
  initialRepCount?: number;
  initialTargetIndex?: number;
  onRepProgress?: (targetIndex: number, currentRep: number) => void;
  onStepComplete: () => void;
  onPenaltyTriggered?: () => void;
  onBackToCognitive?: () => void;
}

export const StepDictation: React.FC<StepDictationProps> = ({
  word,
  mode,
  hasStageError = false,
  initialRepCount = 0,
  initialTargetIndex = 0,
  onRepProgress,
  onStepComplete,
  onPenaltyTriggered,
  onBackToCognitive,
}) => {
  const [mergedInflections, setMergedInflections] = useState<MergedInflectionItem[]>([]);
  const [currentTargetIndex, setCurrentTargetIndex] = useState(initialTargetIndex);
  const [currentReps, setCurrentReps] = useState(mode === 'review' ? 0 : initialRepCount);
  const [requiredReps, setRequiredReps] = useState(
    mode === 'study' ? 3 : createReviewStageProgress(hasStageError).requiredConsecutive
  );
  const [slotResetSignal, setSlotResetSignal] = useState(0);
  const [homophoneWarning, setHomophoneWarning] = useState<string | null>(null);
  const [streakNotice, setStreakNotice] = useState<string | null>(null);
  const errorResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const list = mergeWordInflections(word.text, word.inflections, word.meanings);
    setMergedInflections(list);
    setCurrentTargetIndex(initialTargetIndex);
    setCurrentReps(mode === 'review' ? 0 : initialRepCount);
    setRequiredReps(
      mode === 'study' ? 3 : createReviewStageProgress(hasStageError).requiredConsecutive
    );
    setSlotResetSignal(0);
    setHomophoneWarning(null);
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

  const isPhrase = word.text.trim().includes(' ');
  const currentTarget =
    currentTargetIndex === 0
      ? { label: isPhrase ? '英文词组' : '英文原词', form: word.text }
      : {
          label: mergedInflections[currentTargetIndex - 1]?.labels.join(' / ') || '词形变化',
          form: mergedInflections[currentTargetIndex - 1]?.form || word.text,
        };

  // 为原词及变形分别匹配正确的真人读音 URL
  const currentAudioUrl =
    currentTargetIndex === 0
      ? word.audioUsUrl || `/api/speech/tts?text=${encodeURIComponent(word.text)}&accent=us`
      : `/api/speech/tts?text=${encodeURIComponent(currentTarget.form)}&accent=us`;

  const handlePlayAudio = () => {
    playWordAudio(currentAudioUrl, currentTarget.form);
  };

  useEffect(() => {
    handlePlayAudio();
  }, [currentTargetIndex, word]);

  const handleSingleSuccess = () => {
    setHomophoneWarning(null);

    if (mode === 'review') {
      const { next, passed } = recordReviewStageSuccess({
        consecutiveCorrect: currentReps,
        requiredConsecutive: requiredReps === 2 ? 2 : 1,
      });
      setCurrentReps(next.consecutiveCorrect);

      if (passed) {
        setStreakNotice(null);
        if (currentTargetIndex < mergedInflections.length) {
          const nextIdx = currentTargetIndex + 1;
          setCurrentTargetIndex(nextIdx);
          setCurrentReps(0);
          setRequiredReps(1);
          if (onRepProgress) onRepProgress(nextIdx, 0);
        } else {
          setTimeout(onStepComplete, 300);
        }
      } else {
        setStreakNotice(`拼写正确！已连对 ${next.consecutiveCorrect} / ${next.requiredConsecutive} 次，请再连续拼对 1 次`);
        scheduleSlotReset(0);
      }
      return;
    }

    const nextReps = currentReps + 1;
    setCurrentReps(nextReps);
    if (onRepProgress) {
      onRepProgress(currentTargetIndex, nextReps);
    }

    if (nextReps >= requiredReps) {
      if (currentTargetIndex < mergedInflections.length) {
        const nextIdx = currentTargetIndex + 1;
        setCurrentTargetIndex(nextIdx);
        setCurrentReps(0);
      } else {
        setTimeout(onStepComplete, 300);
      }
    } else {
      scheduleSlotReset(0);
    }
  };

  const handleHintUsed = () => {
    if (mode === 'review') {
      const reset = recordReviewStageError({
        consecutiveCorrect: currentReps,
        requiredConsecutive: requiredReps === 2 ? 2 : 1,
      });
      setCurrentReps(reset.consecutiveCorrect);
      setRequiredReps(reset.requiredConsecutive);
      setStreakNotice('已查看提示，连对次数已清零，本词需连续拼对 2 次');
      scheduleSlotReset(0);
      if (onPenaltyTriggered) onPenaltyTriggered();
    } else {
      setCurrentReps(0);
      if (onRepProgress) {
        onRepProgress(currentTargetIndex, 0);
      }
    }
  };

  const handleError = () => {
    if (mode === 'review') {
      const reset = recordReviewStageError({
        consecutiveCorrect: currentReps,
        requiredConsecutive: requiredReps === 2 ? 2 : 1,
      });
      setCurrentReps(reset.consecutiveCorrect);
      setRequiredReps(reset.requiredConsecutive);
      setStreakNotice('拼写有误，连对次数已清零，本词需连续拼对 2 次');
      scheduleSlotReset(320);
      if (onPenaltyTriggered) onPenaltyTriggered();
    }
  };

  const posHint = word.meanings.map((m) => m.pos).join(' / ');

  const handleHomophoneDetected = (matched: string) => {
    setHomophoneWarning(
      `"${matched}" 是合法同音词（不计错题），请结合词性提示（${posHint || '目标词'}）拼写本次考查的单词`
    );
  };

  return (
    <div className="max-w-2xl mx-auto bg-white rounded-3xl p-4 sm:p-8 border border-slate-200/80 shadow-lg shadow-slate-200/40 animate-in fade-in zoom-in-95 duration-200 text-center">
      {/* 顶部阶段提示 */}
      <div className="flex items-center justify-between gap-2 pb-4 border-b border-slate-100">
        <span className="flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-full bg-blue-50 text-blue-700 border border-blue-200/60 whitespace-nowrap shrink-0">
          <Headphones className="w-3.5 h-3.5 shrink-0" />
          步骤 2.1：盲打听写
          <span className="hidden sm:inline"> (原词与词形变化)</span>
        </span>
        <div className="flex items-center gap-1.5 shrink-0 whitespace-nowrap">
          <span className="hidden sm:inline text-xs text-slate-500 font-medium">
            {mode === 'review' ? (requiredReps === 2 ? '需连续答对:' : '首遍答对即过:') : '当前遍数:'}
          </span>
          <span
            className={`text-xs font-mono font-bold px-2 py-0.5 rounded-full border whitespace-nowrap ${
              mode === 'review' && requiredReps === 2
                ? 'text-amber-700 bg-amber-50 border-amber-200'
                : 'text-blue-600 bg-blue-50 border-blue-100'
            }`}
          >
            {mode === 'review' ? `连对 ${currentReps} / ${requiredReps}` : `${currentReps} / ${requiredReps} 遍`}
          </span>
        </div>
      </div>

      {/* 提示区 */}
      <div className="py-6">
        {mode === 'review' && (
          <div className="mb-4 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-slate-100 text-slate-600 text-xs font-semibold">
            <span>词性提示：{posHint || '单词/词组'}</span>
          </div>
        )}

        <div className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">
          请拼写：{currentTarget.label}
        </div>

        {/* 听音按钮 */}
        <div className="flex justify-center my-4">
          <button
            type="button"
            onClick={handlePlayAudio}
            className="w-16 h-16 rounded-full bg-gradient-to-tr from-blue-600 to-indigo-600 text-white flex items-center justify-center shadow-lg shadow-blue-500/30 hover:scale-105 active:scale-95 transition-all"
            title="点击重听发音"
          >
            <Volume2 className="w-8 h-8" />
          </button>
        </div>

        <p className="text-xs text-slate-400">
          全盲听写模式（隐藏英文与中文），点击下方空格即可键盘盲打输入
        </p>

        {streakNotice && (
          <div className="mt-3 inline-block px-3 py-1 rounded-full text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200">
            {streakNotice}
          </div>
        )}

        {/* 核心下划线字母输入槽 */}
        <LetterSlotInput
          key={`${word.normalizedText}-${currentTargetIndex}`}
          targetText={currentTarget.form}
          onComplete={handleSingleSuccess}
          onError={handleError}
          onHintUsed={handleHintUsed}
          homophones={currentTargetIndex === 0 ? word.homophones : []}
          onHomophoneDetected={handleHomophoneDetected}
          hintWarning={homophoneWarning}
          showHintButton={true}
          resetSignal={slotResetSignal}
        />

        {mode === 'study' && onBackToCognitive && (
          <div className="mt-2">
            <button
              type="button"
              onClick={onBackToCognitive}
              className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-slate-700 transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              记不清了，退回步骤 1 重看（将重置当前遍数）
            </button>
          </div>
        )}
      </div>

      {/* 底部词形变化进度提示 */}
      {mergedInflections.length > 0 && (
        <div className="pt-4 border-t border-slate-100 flex flex-wrap items-center justify-center gap-2">
          <span
            className={`text-[11px] px-2 py-0.5 rounded-full font-medium whitespace-nowrap ${
              currentTargetIndex === 0 ? 'bg-blue-600 text-white' : 'bg-emerald-100 text-emerald-700'
            }`}
          >
            {isPhrase ? '原词组' : '原词'}
          </span>
          {mergedInflections.map((item, idx) => (
            <span
              key={idx}
              className={`text-[11px] px-2 py-0.5 rounded-full font-medium whitespace-nowrap ${
                currentTargetIndex === idx + 1
                  ? 'bg-blue-600 text-white'
                  : currentTargetIndex > idx + 1
                  ? 'bg-emerald-100 text-emerald-700'
                  : 'bg-slate-100 text-slate-400'
              }`}
            >
              {item.labels.join('/')}
            </span>
          ))}
        </div>
      )}
    </div>
  );
};
