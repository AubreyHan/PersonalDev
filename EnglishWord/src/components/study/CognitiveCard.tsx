import React, { useEffect } from 'react';
import { Volume2, ArrowRight, Sparkles, BookOpen, GitBranch } from 'lucide-react';
import { playWordAudio } from '../../db/audioCache';
import {
  highlightTargetSegments,
  INFLECTION_LABEL_MAP,
  filterInflectionsByPos,
} from '@shared/inflections';
import { analyzeWordMorphology } from '@shared/etymology';
import type { WordItem } from '@shared/types';

interface CognitiveCardProps {
  word: WordItem;
  onStartStudy: () => void;
  actionLabel?: string;
  badgeLabel?: string;
  autoPlayAudio?: boolean;
}

export const CognitiveCard: React.FC<CognitiveCardProps> = ({
  word,
  onStartStudy,
  actionLabel = '开始学习 (进入四步闯关)',
  badgeLabel,
  autoPlayAudio = true,
}) => {
  useEffect(() => {
    if (autoPlayAudio) {
      const timer = setTimeout(() => {
        playWordAudio(word.audioUsUrl, word.text);
      }, 300);
      return () => clearTimeout(timer);
    }
  }, [word, autoPlayAudio]);

  const isPhrase = word.text.trim().includes(' ');
  const displayBadge =
    badgeLabel || (isPhrase ? '步骤 1：词组认知与构词感知' : '步骤 1：单词认知与发音感知');
  const etymologyText = (word.etymology && word.etymology.trim()) || analyzeWordMorphology(word.text);

  const validInflections = filterInflectionsByPos(word.text, word.inflections, word.meanings);
  const inflectionEntries = Object.entries(validInflections).filter(
    ([, v]) => typeof v === 'string' && v.trim().length > 0
  );

  const headingSizeClass =
    word.text.length > 16
      ? 'text-2xl sm:text-4xl'
      : word.text.length > 10
      ? 'text-2xl sm:text-5xl'
      : 'text-3xl sm:text-5xl';

  return (
    <div className="max-w-2xl mx-auto bg-white rounded-3xl p-4 sm:p-8 border border-slate-200/80 shadow-lg shadow-slate-200/40 animate-in fade-in zoom-in-95 duration-200 flex flex-col justify-between min-h-[460px] sm:min-h-[480px]">
      <div>
        {/* 顶部阶段提示 */}
        <div className="flex items-center justify-between gap-2 pb-4 border-b border-slate-100">
          <span className="flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-full bg-blue-50 text-blue-700 border border-blue-200/60 whitespace-nowrap shrink-0">
            <Sparkles className="w-3.5 h-3.5 shrink-0" />
            {displayBadge}
          </span>
          <span className="hidden sm:inline text-xs text-slate-400 whitespace-nowrap">
            请仔细观察拼写、音节、词义、词根与变形
          </span>
        </div>

        {/* 单词主体展示与分音节 */}
        <div className="text-center py-5 sm:py-8">
          <div className="flex items-center justify-center gap-2.5 sm:gap-3">
            <h1
              className={`${headingSizeClass} font-extrabold text-slate-900 tracking-tight font-serif break-words leading-tight min-w-0`}
            >
              {word.text}
            </h1>
            <button
              type="button"
              onClick={() => playWordAudio(word.audioUsUrl, word.text)}
              className="p-2 sm:p-3 rounded-2xl text-blue-600 bg-blue-50 hover:bg-blue-100 hover:scale-105 transition-all shadow-sm shrink-0"
              title="点击反复播放读音"
            >
              <Volume2 className="w-5 h-5 sm:w-6 sm:h-6" />
            </button>
          </div>

          {/* 音标与分音节切分展示 */}
          <div className="flex flex-wrap items-center justify-center gap-2 sm:gap-3 text-sm text-slate-500 mt-2">
            {word.syllables && word.syllables !== word.text && (
              <span className="font-mono text-blue-700 bg-blue-50 px-2 py-0.5 rounded-lg border border-blue-100 text-xs sm:text-sm font-semibold">
                {word.syllables}
              </span>
            )}
            <span className="font-mono text-slate-600">{word.phoneticUs}</span>
          </div>
        </div>

        {/* 释义与词形变化 */}
        <div className="space-y-4">
          {/* 中文释义 */}
          <div className="p-4 bg-slate-50/80 rounded-2xl border border-slate-100 space-y-1.5">
            <div className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1">
              中文释义
            </div>
            {word.meanings.map((m, idx) => (
              <div key={idx} className="flex items-baseline gap-2 text-sm text-slate-800">
                <span className="font-bold text-blue-600 italic min-w-[2.2rem] text-xs shrink-0">{m.pos}</span>
                <span className="font-medium break-words min-w-0">{m.zh}</span>
              </div>
            ))}
          </div>

          {/* 词根词缀与构词记忆 */}
          <div className="p-4 bg-indigo-50/50 rounded-2xl border border-indigo-100/80 space-y-1.5">
            <div className="text-xs font-semibold text-indigo-600 uppercase tracking-wider flex items-center gap-1.5">
              <GitBranch className="w-3.5 h-3.5 shrink-0" />
              <span>{isPhrase ? '核心词根与短语解析' : '词根词缀与构词记忆'}</span>
            </div>
            <p className="text-xs sm:text-sm text-slate-700 leading-relaxed whitespace-pre-line break-words">
              {etymologyText}
            </p>
          </div>

          {/* 词形变化 */}
          {inflectionEntries.length > 0 && (
            <div className="p-4 bg-slate-50/80 rounded-2xl border border-slate-100">
              <div className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">
                词形变化形态
              </div>
              <div className="flex flex-wrap gap-2">
                {inflectionEntries.map(([k, v]) => (
                  <div
                    key={k}
                    className="px-2.5 py-1 rounded-xl bg-white border border-slate-200 text-xs font-mono text-slate-700 shadow-2xs"
                  >
                    <span className="text-[10px] text-slate-400 mr-1.5">
                      {INFLECTION_LABEL_MAP[k] || k}:
                    </span>
                    <span className="font-semibold text-slate-900">{v}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 双语例句 */}
          {word.examples.length > 0 && (
            <div className="p-4 bg-slate-50/80 rounded-2xl border border-slate-100">
              <div className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2 flex items-center gap-1.5">
                <BookOpen className="w-3.5 h-3.5 text-blue-500" />
                语境双语例句
              </div>
              <div className="space-y-3">
                {word.examples.map((ex, idx) => {
                  const segments = highlightTargetSegments(ex.en, ex.targetInSentence || word.text);
                  return (
                    <div key={idx} className="text-xs sm:text-sm flex items-start justify-between gap-2">
                      <div>
                        <p className="font-medium text-slate-800">
                          {segments.map((seg, sIdx) =>
                            seg.highlight ? (
                              <span
                                key={sIdx}
                                className="text-blue-600 font-bold underline decoration-blue-300 underline-offset-2"
                              >
                                {seg.text}
                              </span>
                            ) : (
                              <React.Fragment key={sIdx}>{seg.text}</React.Fragment>
                            )
                          )}
                        </p>
                        <p className="text-slate-500 text-xs mt-0.5">{ex.zh}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          playWordAudio(
                            `/api/speech/tts?text=${encodeURIComponent(ex.en)}&accent=us`,
                            ex.en
                          )
                        }
                        className="p-1.5 rounded-lg text-slate-400 hover:text-blue-600 hover:bg-blue-50 flex-shrink-0"
                        title="朗读例句"
                      >
                        <Volume2 className="w-4 h-4" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 底部进入闯关主按钮 */}
      <div className="pt-6 mt-6 border-t border-slate-100">
        <button
          type="button"
          onClick={onStartStudy}
          className="w-full py-3.5 sm:py-4 px-4 sm:px-6 rounded-2xl font-bold text-sm sm:text-base text-white bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 shadow-xl shadow-blue-500/25 flex items-center justify-center gap-2 hover:scale-[1.01] transition-all"
        >
          <span>{actionLabel}</span>
          <ArrowRight className="w-5 h-5 shrink-0" />
        </button>
      </div>
    </div>
  );
};
