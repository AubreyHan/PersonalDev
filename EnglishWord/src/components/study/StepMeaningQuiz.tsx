import React, { useState, useEffect } from 'react';
import { Volume2, HelpCircle, CheckCircle2, AlertCircle } from 'lucide-react';
import { playWordAudio } from '../../db/audioCache';
import {
  createReviewStageProgress,
  recordReviewStageSuccess,
  recordReviewStageError,
} from '@shared/ebbinghaus';
import type { WordItem } from '@shared/types';

interface StepMeaningQuizProps {
  word: WordItem;
  mode?: 'study' | 'review';
  hasStageError?: boolean;
  allWordsPool?: WordItem[];
  onStepComplete: () => void;
  onPenaltyTriggered?: () => void;
}

const BUILTIN_DISTRACTORS = [
  '决定；决心；下定决心',
  '发展；开发；研制',
  '特别；尤其；格外',
  '环境；周围状况；自然环境',
  '产生；发生；造成',
  '包括；包含；涉及',
  '提高；增加；增强',
  '管理；经营；处理',
  '提供；供给；准备',
  '要求；需要；命令',
  '描述；形容；描写',
  '发现；发觉；意会',
  '建议；提议；推荐',
  '表达；表示；表情',
  '相信；信任；信仰',
  '期待；盼望',
  '用完；耗尽',
  '偶然地；意外地',
];

function shuffleList<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export const StepMeaningQuiz: React.FC<StepMeaningQuizProps> = ({
  word,
  mode = 'study',
  hasStageError = false,
  allWordsPool = [],
  onStepComplete,
  onPenaltyTriggered,
}) => {
  const [options, setOptions] = useState<string[]>([]);
  const [correctAnswer, setCorrectAnswer] = useState('');
  const [selectedAnswer, setSelectedAnswer] = useState<string | null>(null);
  const [stageProgress, setStageProgress] = useState(() =>
    createReviewStageProgress(mode === 'review' && hasStageError)
  );
  const [streakNotice, setStreakNotice] = useState<string | null>(null);

  const generateQuiz = () => {
    const correctZh = word.meanings.map((m) => `${m.pos} ${m.zh}`).join('； ') || '（暂无详细释义）';
    setCorrectAnswer(correctZh);

    const distractors: string[] = [];
    const otherWords = shuffleList(
      allWordsPool.filter((w) => w.normalizedText !== word.normalizedText)
    );
    for (const w of otherWords) {
      const zh = w.meanings.map((m) => `${m.pos} ${m.zh}`).join('； ');
      if (zh && !distractors.includes(zh) && zh !== correctZh) {
        distractors.push(zh);
      }
      if (distractors.length >= 3) break;
    }

    const shuffledBuiltin = shuffleList(BUILTIN_DISTRACTORS);
    for (const cand of shuffledBuiltin) {
      if (distractors.length >= 3) break;
      if (!distractors.includes(cand) && cand !== correctZh) {
        distractors.push(cand);
      }
    }

    setOptions(shuffleList([correctZh, ...distractors.slice(0, 3)]));
    setSelectedAnswer(null);
  };

  useEffect(() => {
    setStageProgress(createReviewStageProgress(mode === 'review' && hasStageError));
    setStreakNotice(null);
    generateQuiz();
    playWordAudio(word.audioUsUrl, word.text);
  }, [word.normalizedText, mode]);

  const handleSelectOption = (opt: string) => {
    setSelectedAnswer(opt);

    if (mode === 'review') {
      if (opt === correctAnswer) {
        const { next, passed } = recordReviewStageSuccess(stageProgress);
        setStageProgress(next);
        if (passed) {
          setStreakNotice(null);
          setTimeout(onStepComplete, 350);
        } else {
          setStreakNotice(
            `回答正确！已连对 ${next.consecutiveCorrect} / ${next.requiredConsecutive} 次，请再连续选对 1 次`
          );
          setTimeout(() => {
            generateQuiz();
          }, 600);
        }
      } else {
        setStageProgress(recordReviewStageError(stageProgress));
        setStreakNotice('回答有误，连对次数已清零，本阶段需连续选对 2 次');
        if (onPenaltyTriggered) onPenaltyTriggered();
        setTimeout(() => {
          generateQuiz();
        }, 700);
      }
      return;
    }

    if (opt === correctAnswer) {
      setTimeout(onStepComplete, 350);
    } else {
      if (onPenaltyTriggered) onPenaltyTriggered();
      setTimeout(() => {
        generateQuiz();
      }, 700);
    }
  };

  const headingSizeClass = word.text.length > 14 ? 'text-2xl sm:text-3xl' : 'text-3xl';

  return (
    <div className="max-w-2xl mx-auto bg-white rounded-3xl p-4 sm:p-8 border border-slate-200/80 shadow-lg shadow-slate-200/40 animate-in fade-in zoom-in-95 duration-200 text-center">
      {/* 顶部阶段提示 */}
      <div className="flex items-center justify-between gap-2 pb-4 border-b border-slate-100">
        <span className="flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-full bg-blue-50 text-blue-700 border border-blue-200/60 whitespace-nowrap shrink-0">
          <HelpCircle className="w-3.5 h-3.5 shrink-0" />
          步骤 2.2：词义四选一
        </span>
        {mode === 'review' ? (
          <div className="flex items-center gap-1.5 shrink-0 whitespace-nowrap">
            <span className="hidden sm:inline text-xs text-slate-500 font-medium">
              {stageProgress.requiredConsecutive === 2 ? '需连续答对:' : '首遍答对即过:'}
            </span>
            <span
              className={`text-xs font-mono font-bold px-2 py-0.5 rounded-full border whitespace-nowrap ${
                stageProgress.requiredConsecutive === 2
                  ? 'text-amber-700 bg-amber-50 border-amber-200'
                  : 'text-blue-600 bg-blue-50 border-blue-100'
              }`}
            >
              连对 {stageProgress.consecutiveCorrect} / {stageProgress.requiredConsecutive}
            </span>
          </div>
        ) : (
          <span className="hidden sm:inline text-xs text-slate-400 whitespace-nowrap">选择正确的中文含义</span>
        )}
      </div>

      {/* 考题展示 */}
      <div className="py-5 sm:py-6">
        <div className="flex items-center justify-center gap-2.5 sm:gap-3">
          <h2 className={`${headingSizeClass} font-extrabold text-slate-900 tracking-tight break-words min-w-0`}>
            {word.text}
          </h2>
          <button
            type="button"
            onClick={() => playWordAudio(word.audioUsUrl, word.text)}
            className="p-1.5 rounded-xl text-blue-600 bg-blue-50 hover:bg-blue-100 shrink-0"
          >
            <Volume2 className="w-5 h-5" />
          </button>
        </div>
        <p className="text-xs text-slate-400 font-mono mt-1">{word.phoneticUs}</p>
        {streakNotice && (
          <div className="mt-3 inline-block px-3 py-1 rounded-full text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200">
            {streakNotice}
          </div>
        )}
      </div>

      {/* 选项按钮 */}
      <div className="space-y-3">
        {options.map((opt, idx) => {
          const isSelected = selectedAnswer === opt;
          const isCorrect = opt === correctAnswer;

          let btnStyle = 'bg-slate-50 border-slate-200 text-slate-700 hover:border-blue-400 hover:bg-blue-50/50';
          if (isSelected) {
            if (isCorrect) {
              btnStyle = 'bg-emerald-50 border-emerald-500 text-emerald-800 ring-2 ring-emerald-500/20';
            } else {
              btnStyle = 'bg-red-50 border-red-500 text-red-800 animate-shake';
            }
          }

          return (
            <button
              key={idx}
              type="button"
              onClick={() => handleSelectOption(opt)}
              disabled={selectedAnswer !== null}
              className={`w-full p-4 rounded-2xl border text-left text-sm font-medium transition-all flex items-center justify-between gap-3 shadow-2xs ${btnStyle}`}
            >
              <span className="flex-1 min-w-0 break-words">{opt}</span>
              {isSelected && isCorrect && <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />}
              {isSelected && !isCorrect && <AlertCircle className="w-5 h-5 text-red-600 shrink-0" />}
            </button>
          );
        })}
      </div>
    </div>
  );
};
