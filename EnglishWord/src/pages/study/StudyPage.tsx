import React, { useEffect, useState } from 'react';
import { useStudyStore } from '../../stores/useStudyStore';
import { CognitiveCard } from '../../components/study/CognitiveCard';
import { StepDictation } from '../../components/study/StepDictation';
import { StepMeaningQuiz } from '../../components/study/StepMeaningQuiz';
import { StepPronunciation } from '../../components/study/StepPronunciation';
import { StepClozeSentence } from '../../components/study/StepClozeSentence';
import {
  Sparkles,
  CheckCircle2,
  BookOpen,
  Headphones,
  HelpCircle,
  Mic,
  PenTool,
  RotateCcw,
  Library,
  Clock,
  ArrowRight,
  Plus,
  AlertCircle,
  X,
} from 'lucide-react';
import { Link } from 'react-router-dom';

export const StudyPage: React.FC = () => {
  const {
    words,
    allWordsPool,
    totalLibraryCount,
    todayDueReviewCount,
    currentIndex,
    currentSubStep,
    checkpoint,
    isLoading,
    isCompletedAll,
    loadWordsAndProgress,
    submitWordToStudy,
    moveToSubStep,
    backToCognitiveStep,
    updateCheckpoint,
    completeCurrentWord,
  } = useStudyStore();

  const [quickInput, setQuickInput] = useState('');
  const [submittingQuick, setSubmittingQuick] = useState(false);
  const [isQuickBarExpanded, setIsQuickBarExpanded] = useState(false);
  const [quickFeedback, setQuickFeedback] = useState<{
    type: 'success' | 'info' | 'error';
    text: string;
  } | null>(null);

  useEffect(() => {
    loadWordsAndProgress();
  }, []);

  const handleQuickStudySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = quickInput.trim().replace(/\s+/g, ' ');
    if (!cleaned || submittingQuick) return;

    setSubmittingQuick(true);
    setQuickFeedback(null);
    try {
      const { word, isExistingReset } = await submitWordToStudy(cleaned);
      setQuickInput('');
      setIsQuickBarExpanded(false);
      setQuickFeedback({
        type: isExistingReset ? 'info' : 'success',
        text: isExistingReset
          ? `词条「${word.text}」已存在于词库，已重置进度并按新单词/词组开始学习计划！`
          : `已添加「${word.text}」并自动补全词义、词根与例句，开始学习！`,
      });
    } catch (err: any) {
      setQuickFeedback({
        type: 'error',
        text: err.data?.message || err.message || '添加并开始学习失败，请稍后重试',
      });
    } finally {
      setSubmittingQuick(false);
    }
  };

  const renderFeedbackBanner = (maxWidthClass = 'max-w-2xl mx-auto') => {
    if (!quickFeedback) return null;
    const styleMap = {
      success: 'bg-emerald-50 border-emerald-200 text-emerald-800',
      info: 'bg-blue-50 border-blue-200 text-blue-800',
      error: 'bg-red-50 border-red-200 text-red-700',
    };
    const Icon = quickFeedback.type === 'error' ? AlertCircle : CheckCircle2;

    return (
      <div
        className={`${maxWidthClass} p-3.5 rounded-2xl border text-xs sm:text-sm flex items-center gap-2.5 text-left ${styleMap[quickFeedback.type]}`}
      >
        <Icon className="w-4 h-4 shrink-0" />
        <span className="flex-1 min-w-0 break-words">{quickFeedback.text}</span>
        <button
          type="button"
          onClick={() => setQuickFeedback(null)}
          className="p-0.5 rounded hover:bg-black/5 shrink-0"
          aria-label="关闭提示"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    );
  };

  const renderQuickInputForm = (buttonLabel: string, stacked = false) => (
    <form
      onSubmit={handleQuickStudySubmit}
      className={stacked ? 'space-y-3' : 'flex items-center gap-2 w-full'}
    >
      <input
        type="text"
        value={quickInput}
        onChange={(e) => setQuickInput(e.target.value)}
        placeholder="输入英文单词或词组 (如 predict / be related to)..."
        disabled={submittingQuick}
        className="w-full flex-1 min-w-0 px-3.5 py-2.5 text-sm rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 bg-white"
      />
      <button
        type="submit"
        disabled={submittingQuick || !quickInput.trim()}
        className={`${
          stacked ? 'w-full justify-center py-3 px-4' : 'py-2.5 px-3.5 sm:px-4 shrink-0'
        } rounded-xl font-bold text-xs sm:text-sm text-white bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 disabled:opacity-50 flex items-center gap-1.5 shadow-md shadow-blue-500/20 transition-all whitespace-nowrap`}
      >
        <Sparkles className="w-4 h-4 shrink-0" />
        <span>{submittingQuick ? '智能解析中...' : buttonLabel}</span>
      </button>
    </form>
  );

  if (isLoading) {
    return (
      <div className="flex flex-col items-center justify-center py-24 text-slate-400">
        <div className="w-10 h-10 border-4 border-blue-600 border-t-transparent rounded-full animate-spin mb-4" />
        <p className="text-sm font-medium">正在拉取个人词库与本地学习断点...</p>
      </div>
    );
  }

  // 区分「词库为空」与「全部学完」
  if (totalLibraryCount === 0) {
    return (
      <div className="max-w-md mx-auto my-8 sm:my-12 bg-white rounded-3xl p-6 sm:p-8 border border-slate-200/80 shadow-xl text-center animate-in zoom-in-95 space-y-5">
        <div className="w-16 h-16 rounded-3xl bg-blue-50 text-blue-600 flex items-center justify-center mx-auto border border-blue-100">
          <Library className="w-8 h-8" />
        </div>
        <div>
          <h2 className="text-2xl font-bold text-slate-900">输入单词或词组立即开始学习</h2>
          <p className="text-sm text-slate-500 mt-2 leading-relaxed">
            支持直接输入任意英文单词或词组，系统将自动补全音标、中文释义、词根词缀解释、词形变化与双语例句。
          </p>
        </div>

        {renderFeedbackBanner('w-full')}
        {renderQuickInputForm('智能添加并开始学习', true)}

        <div className="pt-2 border-t border-slate-100">
          <Link
            to="/words"
            className="w-full py-2.5 px-4 rounded-xl font-semibold text-xs sm:text-sm text-slate-600 bg-slate-100 hover:bg-slate-200 flex items-center justify-center gap-2 transition-colors"
          >
            <Library className="w-4 h-4 shrink-0" />
            前往词库管理查看更多设置
          </Link>
        </div>
      </div>
    );
  }

  if (isCompletedAll || words.length === 0) {
    return (
      <div className="max-w-md mx-auto my-8 sm:my-12 bg-white rounded-3xl p-6 sm:p-8 border border-slate-200/80 shadow-xl text-center animate-in zoom-in-95 space-y-5">
        <div className="w-16 h-16 rounded-3xl bg-emerald-50 text-emerald-600 flex items-center justify-center mx-auto border border-emerald-100">
          <CheckCircle2 className="w-9 h-9" />
        </div>
        <div>
          <h2 className="text-2xl font-bold text-slate-900">恭喜！当前待学生词已学完</h2>
          <p className="text-sm text-slate-500 mt-2 leading-relaxed">
            您可在下方直接输入新词条或已有词条（将按新词重置计划）继续学习，或前往今日艾宾浩斯复习。
          </p>
        </div>

        {renderFeedbackBanner('w-full')}
        {renderQuickInputForm('输入单词/词组并立即学习', true)}

        <div className="pt-2 border-t border-slate-100 space-y-2.5">
          <Link
            to="/review"
            className="w-full py-3.5 px-4 rounded-xl font-bold text-sm text-white bg-blue-600 hover:bg-blue-700 flex items-center justify-center gap-2 shadow-md shadow-blue-500/20"
          >
            <RotateCcw className="w-4 h-4 shrink-0" />
            前往今日艾宾浩斯复习
          </Link>
          <Link
            to="/words"
            className="w-full py-2.5 px-4 rounded-xl font-semibold text-sm text-slate-600 bg-slate-100 hover:bg-slate-200 flex items-center justify-center gap-2"
          >
            <Plus className="w-4 h-4 shrink-0" />
            前往词库管理
          </Link>
        </div>
      </div>
    );
  }

  const currentWord = words[currentIndex];
  if (!currentWord) return null;

  const STEPS = [
    { key: '1', label: '认知感知', icon: BookOpen },
    { key: '2.1', label: '听写3遍', icon: Headphones },
    { key: '2.2', label: '词义选择', icon: HelpCircle },
    { key: '2.3', label: '跟读3次', icon: Mic },
    { key: '2.4', label: '例句填空', icon: PenTool },
  ];

  return (
    <div className="space-y-4 sm:space-y-6">
      {/* 直接输入单词/词组快速学习栏（已有词条自动重置按新词计划重学） */}
      {(currentSubStep === '1' || isQuickBarExpanded) && (
        <div className="max-w-2xl mx-auto bg-white p-3 sm:p-3.5 rounded-2xl border border-slate-200/80 shadow-sm space-y-2">
          <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
            <span className="font-semibold text-slate-700 flex items-center gap-1.5">
              <Plus className="w-3.5 h-3.5 text-blue-600 shrink-0" />
              输入想要学习的单词或词组（已有词条将重置并按新词开始）
            </span>
            {currentSubStep !== '1' && (
              <button
                type="button"
                onClick={() => setIsQuickBarExpanded(false)}
                className="text-slate-400 hover:text-slate-600 whitespace-nowrap shrink-0"
              >
                收起
              </button>
            )}
          </div>
          {renderQuickInputForm('加入并学习')}
        </div>
      )}

      {renderFeedbackBanner('max-w-2xl mx-auto')}

      {/* FR-3.1 防积压温和提示：若今日有未完成待复习词，在开始初学前温和引导 */}
      {todayDueReviewCount > 0 && currentSubStep === '1' && (
        <div className="max-w-2xl mx-auto p-4 rounded-2xl bg-amber-50 border border-amber-200/80 text-amber-900 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-xs sm:text-sm min-w-0">
            <Clock className="w-4 h-4 text-amber-600 flex-shrink-0" />
            <span>
              您今日还有 <strong>{todayDueReviewCount}</strong> 个单词待复习，建议先完成今日复习再学新词
            </span>
          </div>
          <Link
            to="/review"
            className="flex-shrink-0 inline-flex items-center gap-1 text-xs font-bold px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white whitespace-nowrap self-start sm:self-auto"
          >
            立即去复习
            <ArrowRight className="w-3.5 h-3.5 shrink-0" />
          </Link>
        </div>
      )}

      {/* 顶部总体进度与步骤指示条 */}
      <div className="max-w-2xl mx-auto">
        <div className="flex items-center justify-between gap-2 text-xs text-slate-500 mb-2 font-medium">
          <span className="flex items-center gap-1.5 font-bold text-slate-800 whitespace-nowrap">
            <Sparkles className="w-4 h-4 text-blue-600 shrink-0" />
            生词精学闯关
          </span>
          <div className="flex items-center gap-2 shrink-0">
            {currentSubStep !== '1' && !isQuickBarExpanded && (
              <button
                type="button"
                onClick={() => setIsQuickBarExpanded(true)}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-blue-50 text-blue-600 hover:bg-blue-100 border border-blue-200/70 text-[11px] font-semibold whitespace-nowrap shrink-0"
              >
                <Plus className="w-3 h-3 shrink-0" />
                输入新词/词组
              </button>
            )}
            <span className="whitespace-nowrap">
              当前待学: <strong className="text-blue-600 font-mono text-sm">{currentIndex + 1}</strong> / {words.length}
            </span>
          </div>
        </div>

        {/* 五个子步骤条 */}
        <div className="grid grid-cols-5 gap-1 sm:gap-2">
          {STEPS.map((s, idx) => {
            const stepOrder = ['1', '2.1', '2.2', '2.3', '2.4'];
            const currentStepIdx = stepOrder.indexOf(currentSubStep);
            const isFinished = idx < currentStepIdx;
            const isCurrent = s.key === currentSubStep;
            const Icon = s.icon;

            return (
              <div
                key={s.key}
                className={`py-2 px-1 sm:px-2 rounded-xl border flex flex-col items-center justify-center gap-1 transition-all ${
                  isCurrent
                    ? 'bg-blue-600 text-white border-blue-600 shadow-sm'
                    : isFinished
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : 'bg-white text-slate-400 border-slate-200'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span className="text-[10px] sm:text-xs font-semibold tracking-tight whitespace-nowrap">
                  {s.label}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* 核心步骤分流渲染 */}
      {currentSubStep === '1' && (
        <CognitiveCard
          word={currentWord}
          onStartStudy={() => moveToSubStep('2.1')}
        />
      )}

      {currentSubStep === '2.1' && (
        <StepDictation
          word={currentWord}
          mode="study"
          initialRepCount={checkpoint?.dictationRepCount ?? 0}
          initialTargetIndex={checkpoint?.dictationTargetIndex ?? 0}
          onRepProgress={(targetIndex, reps) => {
            updateCheckpoint({
              dictationTargetIndex: targetIndex,
              dictationRepCount: reps,
            });
          }}
          onBackToCognitive={backToCognitiveStep}
          onStepComplete={() => moveToSubStep('2.2')}
        />
      )}

      {currentSubStep === '2.2' && (
        <StepMeaningQuiz
          word={currentWord}
          allWordsPool={allWordsPool.length > 0 ? allWordsPool : words}
          onStepComplete={() => moveToSubStep('2.3')}
        />
      )}

      {currentSubStep === '2.3' && (
        <StepPronunciation
          word={currentWord}
          mode="study"
          initialPassCount={checkpoint?.pronunciationPassCount ?? 0}
          onPassProgress={(passes) => {
            updateCheckpoint({ pronunciationPassCount: passes });
          }}
          onStepComplete={() => moveToSubStep('2.4')}
        />
      )}

      {currentSubStep === '2.4' && (
        <StepClozeSentence
          word={currentWord}
          initialExampleIndex={checkpoint?.clozeSentenceIndex ?? 0}
          onExampleProgress={(exIdx) => {
            updateCheckpoint({ clozeSentenceIndex: exIdx });
          }}
          onStepComplete={completeCurrentWord}
        />
      )}
    </div>
  );
};
