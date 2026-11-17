import React, { useState, useEffect } from 'react';
import { apiRequest } from '../../services/apiClient';
import { localDb } from '../../db';
import { triggerSync } from '../../db/syncEngine';
import { isWordDueForReview, getTodayDateStr } from '@shared/ebbinghaus';
import {
  BarChart3,
  BookOpen,
  CheckCircle2,
  AlertTriangle,
  RotateCcw,
  Sparkles,
  Volume2,
} from 'lucide-react';
import { playWordAudio } from '../../db/audioCache';
import type { UserAnalyticsSummary, UserWeakWord } from '@shared/types';

export const AnalyticsPage: React.FC = () => {
  const [stats, setStats] = useState<UserAnalyticsSummary | null>(null);
  const [weakWords, setWeakWords] = useState<UserWeakWord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const computeLocalAnalytics = async () => {
    const [allWords, allProgress] = await Promise.all([
      localDb.words.toArray(),
      localDb.progress.toArray(),
    ]);
    const today = getTodayDateStr();
    const wordMap = new Map(allWords.map((w) => [w.normalizedText, w]));

    let learning = 0;
    let reviewing = 0;
    let mastered = 0;
    let due = 0;
    let completedToday = 0;
    let lastActive: number | null = null;
    const localWeak: UserWeakWord[] = [];

    for (const p of allProgress) {
      const w = wordMap.get(p.normalizedText);
      if (!w) continue;

      if (p.lastStudiedAt && (!lastActive || p.lastStudiedAt > lastActive)) {
        lastActive = p.lastStudiedAt;
      }
      if (p.status === 'learning') {
        learning++;
      } else if (p.status === 'reviewing') {
        reviewing++;
        if (isWordDueForReview(p, today)) due++;
      } else if (p.status === 'mastered') {
        mastered++;
      }
      if (p.lastReviewedDate === today) completedToday++;

      if (p.errorCount > 0) {
        localWeak.push({
          normalizedText: p.normalizedText,
          text: w.text,
          audioUsUrl: w.audioUsUrl,
          meanings: w.meanings,
          errorCount: p.errorCount,
          stageResetCount: p.stageResetCount,
          lastErrorStep: p.lastErrorStep,
          currentStage: p.ebbinghausStage,
          nextReviewDate: p.nextReviewDate,
        });
      }
    }

    localWeak.sort((a, b) => b.errorCount - a.errorCount || b.stageResetCount - a.stageResetCount);

    setStats({
      userId: allWords[0]?.userId || '',
      username: '',
      displayName: '',
      totalWords: allWords.length,
      unlearnedCount: Math.max(0, allWords.length - learning - reviewing - mastered),
      learningCount: learning,
      reviewingCount: reviewing,
      masteredCount: mastered,
      todayDueReviewCount: due,
      todayCompletedReviewCount: completedToday,
      lastActiveAt: lastActive,
    });
    setWeakWords(localWeak.slice(0, 20));
  };

  const fetchStats = async () => {
    setLoading(true);
    try {
      await computeLocalAnalytics();
      if (typeof navigator === 'undefined' || navigator.onLine) {
        await triggerSync().catch(() => {});
        const data = await apiRequest('/api/words/stats');
        setStats(data.stats || null);
        setWeakWords(data.weakWords || []);
      }
    } catch (err: any) {
      setError(err.message || '获取云端学情失败，已展示本地统计数据');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchStats();
  }, []);

  const getStepLabel = (step: string | null) => {
    switch (step) {
      case '2.1':
        return '听写拼写';
      case '2.2':
        return '中文释义';
      case '2.3':
        return '跟读发音';
      case '2.4':
        return '例句填空';
      default:
        return '综合环节';
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 tracking-tight flex items-center gap-2">
          <BarChart3 className="w-7 h-7 text-blue-600" />
          个人学情统计与薄弱词看板
        </h1>
        <p className="text-sm text-slate-500 mt-1">
          实时统计个人词汇掌握进度、今日艾宾浩斯复习情况与高频顽固错词榜单。
        </p>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-sm flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 flex-shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {loading ? (
        <div className="p-12 text-center text-slate-400">
          <div className="w-6 h-6 border-2 border-blue-600 border-t-transparent rounded-full animate-spin mx-auto mb-2" />
          <span>正在加载学情数据...</span>
        </div>
      ) : (
        <>
          {/* 核心指标卡片 */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
            <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200/80 shadow-sm">
              <div className="flex items-center justify-between gap-2 text-slate-500 text-xs font-semibold uppercase tracking-wider mb-2">
                <span className="whitespace-nowrap">词库总词数</span>
                <BookOpen className="w-4 h-4 text-blue-500 shrink-0" />
              </div>
              <div className="text-2xl font-bold text-slate-900">{stats?.totalWords || 0}</div>
              <div className="text-xs text-slate-400 mt-1">
                未学: {stats?.unlearnedCount || 0} · 在学: {stats?.learningCount || 0}
              </div>
            </div>

            <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200/80 shadow-sm">
              <div className="flex items-center justify-between gap-2 text-slate-500 text-xs font-semibold uppercase tracking-wider mb-2">
                <span className="whitespace-nowrap">艾宾浩斯复习中</span>
                <RotateCcw className="w-4 h-4 text-indigo-500 shrink-0" />
              </div>
              <div className="text-2xl font-bold text-indigo-600">{stats?.reviewingCount || 0}</div>
              <div className="text-xs text-slate-400 mt-1">今日到期: {stats?.todayDueReviewCount || 0}</div>
            </div>

            <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200/80 shadow-sm">
              <div className="flex items-center justify-between gap-2 text-slate-500 text-xs font-semibold uppercase tracking-wider mb-2">
                <span className="whitespace-nowrap">已彻底掌握</span>
                <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
              </div>
              <div className="text-2xl font-bold text-emerald-600">{stats?.masteredCount || 0}</div>
              <div className="text-xs text-slate-400 mt-1">修满 6 阶段毕业</div>
            </div>

            <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200/80 shadow-sm">
              <div className="flex items-center justify-between gap-2 text-slate-500 text-xs font-semibold uppercase tracking-wider mb-2">
                <span className="whitespace-nowrap">今日已完成复习</span>
                <Sparkles className="w-4 h-4 text-amber-500 shrink-0" />
              </div>
              <div className="text-2xl font-bold text-amber-600">{stats?.todayCompletedReviewCount || 0}</div>
              <div className="text-xs text-slate-400 mt-1">保持每日连续复习</div>
            </div>
          </div>

          {/* 高频顽固薄弱错词榜单 */}
          <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
            <div className="p-4 sm:p-5 border-b border-slate-100 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="font-bold text-slate-900 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />
                  <span>高频薄弱与顽固错词榜单</span>
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  累计出错次数或被重置回 Stage 1 次数最多的词条，建议重点强化记忆。
                </p>
              </div>
              <span className="text-xs font-medium text-slate-400 whitespace-nowrap shrink-0">
                TOP {weakWords.length} 词条
              </span>
            </div>

            {weakWords.length === 0 ? (
              <div className="p-12 text-center text-slate-400 space-y-1">
                <CheckCircle2 className="w-10 h-10 mx-auto text-emerald-400 stroke-1" />
                <p className="text-sm font-medium text-slate-600">目前暂无高频错词记录！</p>
                <p className="text-xs text-slate-400">继续保持优秀的复习状态</p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {weakWords.map((w, idx) => {
                  const audioUrl =
                    w.audioUsUrl || `/api/speech/tts?text=${encodeURIComponent(w.text)}&accent=us`;
                  return (
                    <div
                      key={w.normalizedText}
                      className="p-4 sm:px-6 hover:bg-slate-50/70 transition-colors flex items-center justify-between gap-3 sm:gap-4"
                    >
                      <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1">
                        <span className="w-6 text-center text-xs font-bold text-slate-400 shrink-0 whitespace-nowrap">
                          #{idx + 1}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-slate-900 text-base break-words min-w-0">
                              {w.text}
                            </span>
                            <button
                              onClick={() => playWordAudio(audioUrl, w.text)}
                              className="p-1 text-slate-400 hover:text-blue-600 rounded-lg hover:bg-blue-50 transition-colors shrink-0"
                              title="播放发音"
                            >
                              <Volume2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                          <div className="text-xs text-slate-500 mt-0.5 break-words">
                            {w.meanings.map((m) => `[${m.pos}] ${m.zh}`).join('； ')}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-3 sm:gap-4 text-right shrink-0">
                        <div className="hidden sm:block text-xs text-slate-500 whitespace-nowrap">
                          <div>
                            易错环节:{' '}
                            <span className="font-semibold text-slate-700">
                              {getStepLabel(w.lastErrorStep)}
                            </span>
                          </div>
                          <div className="text-slate-400 text-[11px]">当前阶段: Stage {w.currentStage}</div>
                        </div>
                        <div className="space-y-1 shrink-0">
                          <span className="inline-flex items-center gap-1 text-xs font-semibold px-2 py-0.5 rounded-full bg-red-50 text-red-600 border border-red-200 whitespace-nowrap">
                            错题 {w.errorCount} 次
                          </span>
                          {w.stageResetCount > 0 && (
                            <div className="text-[10px] text-amber-600 font-medium whitespace-nowrap">
                              降级重置 {w.stageResetCount} 次
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};
