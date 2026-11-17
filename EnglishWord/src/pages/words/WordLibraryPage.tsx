import React, { useState, useEffect, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { apiRequest } from '../../services/apiClient';
import { localDb } from '../../db';
import {
  triggerSync,
  upsertLocalWord,
  updateLocalWordAndMigrateProgress,
  deleteLocalWord,
} from '../../db/syncEngine';
import { playWordAudio } from '../../db/audioCache';
import { isWordDueForReview, getTodayDateStr } from '@shared/ebbinghaus';
import {
  Library,
  Plus,
  Search,
  Volume2,
  Trash2,
  Pencil,
  Sparkles,
  AlertCircle,
  CheckCircle,
  X,
  Clock,
  ArrowRight,
  Tag,
} from 'lucide-react';
import type {
  WordItem,
  UserWordProgress,
  WordMeaning,
  WordExample,
  WordInflections,
} from '@shared/types';

type StatusFilter = 'all' | 'unlearned' | 'reviewing' | 'mastered';

export const WordLibraryPage: React.FC = () => {
  const [words, setWords] = useState<WordItem[]>([]);
  const [progressMap, setProgressMap] = useState<Map<string, UserWordProgress>>(new Map());
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [tagFilter, setTagFilter] = useState<string>('all');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // 录入/编辑弹窗
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isEnriching, setIsEnriching] = useState(false);
  const [editingWord, setEditingWord] = useState<WordItem | null>(null);

  // 弹窗表单状态
  const [formText, setFormText] = useState('');
  const [formSyllables, setFormSyllables] = useState('');
  const [formPhoneticUs, setFormPhoneticUs] = useState('');
  const [formAudioUsUrl, setFormAudioUsUrl] = useState('');
  const [formAudioUkUrl, setFormAudioUkUrl] = useState('');
  const [formMeanings, setFormMeanings] = useState<WordMeaning[]>([]);
  const [formInflections, setFormInflections] = useState<WordInflections>({});
  const [formHomophonesInput, setFormHomophonesInput] = useState('');
  const [formTagsInput, setFormTagsInput] = useState('');
  const [formExamples, setFormExamples] = useState<WordExample[]>([]);
  const [saving, setSaving] = useState(false);

  const loadLocalLibrary = async () => {
    const [allWords, allProgress] = await Promise.all([
      localDb.words.toArray(),
      localDb.progress.toArray(),
    ]);
    allWords.sort((a, b) => b.createdAt - a.createdAt);
    setWords(allWords);
    setProgressMap(new Map(allProgress.map((p) => [p.normalizedText, p])));
  };

  const refreshLibrary = async () => {
    setLoading(true);
    try {
      await loadLocalLibrary();
      if (typeof navigator === 'undefined' || navigator.onLine) {
        await triggerSync();
        await loadLocalLibrary();
      }
    } catch (err: any) {
      setError(err.message || '加载词库失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    refreshLibrary();
  }, []);

  // 统计摘要与可用标签集合
  const { allTags, unlearnedCount, dueReviewCount } = useMemo(() => {
    const tagSet = new Set<string>();
    let unlearned = 0;
    let due = 0;
    const todayStr = getTodayDateStr();

    for (const w of words) {
      for (const t of w.tags || []) {
        if (t && t.trim()) tagSet.add(t.trim());
      }
      const p = progressMap.get(w.normalizedText);
      if (!p || p.status === 'unlearned' || p.status === 'learning') {
        unlearned++;
      } else if (p.status === 'reviewing' && isWordDueForReview(p, todayStr)) {
        due++;
      }
    }

    return {
      allTags: Array.from(tagSet),
      unlearnedCount: unlearned,
      dueReviewCount: due,
    };
  }, [words, progressMap]);

  // 客户端检索与多维度过滤（断网时也可丝滑检索）
  const filteredWords = useMemo(() => {
    const q = search.trim().toLowerCase();
    return words.filter((w) => {
      if (q) {
        const matchText = w.normalizedText.includes(q) || w.text.toLowerCase().includes(q);
        const matchZh = w.meanings.some((m) => m.zh.toLowerCase().includes(q));
        if (!matchText && !matchZh) return false;
      }

      if (statusFilter !== 'all') {
        const p = progressMap.get(w.normalizedText);
        if (statusFilter === 'unlearned') {
          if (p && p.status !== 'unlearned' && p.status !== 'learning') return false;
        } else if (statusFilter === 'reviewing') {
          if (!p || p.status !== 'reviewing') return false;
        } else if (statusFilter === 'mastered') {
          if (!p || p.status !== 'mastered') return false;
        }
      }

      if (tagFilter !== 'all') {
        if (!w.tags || !w.tags.includes(tagFilter)) return false;
      }

      return true;
    });
  }, [words, progressMap, search, statusFilter, tagFilter]);

  const handleOpenCreate = () => {
    setError('');
    setSuccess('');
    setEditingWord(null);
    setFormText('');
    setFormSyllables('');
    setFormPhoneticUs('');
    setFormAudioUsUrl('');
    setFormAudioUkUrl('');
    setFormMeanings([{ pos: 'n.', zh: '' }]);
    setFormInflections({});
    setFormHomophonesInput('');
    setFormTagsInput('');
    setFormExamples([{ en: '', zh: '', targetInSentence: '' }]);
    setIsModalOpen(true);
  };

  const handleOpenEdit = (word: WordItem) => {
    setError('');
    setSuccess('');
    setEditingWord(word);
    setFormText(word.text);
    setFormSyllables(word.syllables || word.text);
    setFormPhoneticUs(word.phoneticUs || '');
    setFormAudioUsUrl(word.audioUsUrl || '');
    setFormAudioUkUrl(word.audioUkUrl || '');
    setFormMeanings(word.meanings.length > 0 ? word.meanings.map((m) => ({ ...m })) : [{ pos: 'n.', zh: '' }]);
    setFormInflections({ ...(word.inflections || {}) });
    setFormHomophonesInput((word.homophones || []).join(', '));
    setFormTagsInput((word.tags || []).join(', '));
    setFormExamples(
      word.examples.length > 0
        ? word.examples.map((ex) => ({ ...ex }))
        : [{ en: '', zh: '', targetInSentence: '' }]
    );
    setIsModalOpen(true);
  };

  const handleEnrich = async () => {
    if (!formText.trim()) {
      setError('请先输入英文单词或词组');
      return;
    }

    setError('');
    setIsEnriching(true);
    try {
      const res = await apiRequest('/api/words/enrich', {
        method: 'POST',
        body: JSON.stringify({ text: formText.trim() }),
      });
      const w = res.word;
      setFormSyllables(w.syllables || w.text);
      setFormPhoneticUs(w.phoneticUs || '');
      setFormAudioUsUrl(w.audioUsUrl || '');
      setFormAudioUkUrl(w.audioUkUrl || '');
      setFormMeanings(w.meanings || []);
      setFormInflections(w.inflections || {});
      setFormHomophonesInput((w.homophones || []).join(', '));
      setFormTagsInput((w.tags || []).join(', '));
      setFormExamples(w.examples || []);
      setSuccess('智能补全成功！音节、释义、变形与例句已填充，您可进一步微调');
    } catch (err: any) {
      setError(err.data?.message || err.message || '智能补全失败，请检查网络连接');
    } finally {
      setIsEnriching(false);
    }
  };

  const handleSaveWord = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    setSaving(true);

    const parsedHomophones = formHomophonesInput
      .split(/[,，]/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const parsedTags = formTagsInput
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean);

    const cleanedInflections: WordInflections = {};
    for (const key of [
      'plural',
      'thirdPerson',
      'presentParticiple',
      'pastTense',
      'pastParticiple',
      'comparative',
      'superlative',
    ] as const) {
      const val = formInflections[key];
      if (typeof val === 'string' && val.trim()) {
        cleanedInflections[key] = val.trim();
      }
    }

    const payload = {
      text: formText.trim(),
      syllables: formSyllables.trim() || formText.trim(),
      phoneticUs: formPhoneticUs.trim(),
      audioUsUrl: formAudioUsUrl,
      audioUkUrl: formAudioUkUrl,
      meanings: formMeanings.filter((m) => m.zh.trim()),
      inflections: cleanedInflections,
      homophones: parsedHomophones,
      examples: formExamples.filter((ex) => ex.en.trim()),
      tags: parsedTags,
    };

    try {
      if (editingWord) {
        const res = await apiRequest(`/api/words/${editingWord.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        await updateLocalWordAndMigrateProgress(editingWord.normalizedText, res.word);
        setSuccess(`词条 "${res.word.text}" 已更新！`);
      } else {
        const res = await apiRequest('/api/words', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        await upsertLocalWord(res.word);
        setSuccess(`词条 "${res.word.text}" 已成功添加至您的词库！`);
      }
      setIsModalOpen(false);
      await loadLocalLibrary();
    } catch (err: any) {
      if (err.status === 409) {
        setError(err.data?.message || '该词条已存在');
        setSearch(formText.trim());
        setIsModalOpen(false);
      } else {
        setError(err.data?.message || err.message || '保存词条失败');
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteWord = async (word: WordItem) => {
    if (!window.confirm(`确认从词库删除 "${word.text}"（将同步清理该词的学习复习记录）？`)) return;

    setError('');
    setSuccess('');
    try {
      await apiRequest(`/api/words/${word.id}`, { method: 'DELETE' });
      await deleteLocalWord(word.normalizedText);
      setSuccess(`词条 "${word.text}" 已删除`);
      await loadLocalLibrary();
    } catch (err: any) {
      setError(err.data?.message || err.message || '删除失败');
    }
  };

  const renderStatusBadge = (word: WordItem) => {
    const p = progressMap.get(word.normalizedText);
    if (!p || p.status === 'unlearned') {
      return (
        <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-slate-100 text-slate-500 whitespace-nowrap shrink-0">
          未学
        </span>
      );
    }
    if (p.status === 'learning') {
      return (
        <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-blue-50 text-blue-600 border border-blue-200/60 whitespace-nowrap shrink-0">
          学习中
        </span>
      );
    }
    if (p.status === 'reviewing') {
      return (
        <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200/60 whitespace-nowrap shrink-0">
          复习 Stage {p.ebbinghausStage}
        </span>
      );
    }
    return (
      <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200/60 whitespace-nowrap shrink-0">
        已彻底掌握
      </span>
    );
  };

  return (
    <div className="space-y-6">
      {/* 顶部标题栏 */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight flex items-center gap-2">
            <Library className="w-7 h-7 text-blue-600 shrink-0" />
            个人专属词库管理
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            单条智能录入：支持单词与词组，自动补全真实中文释义、音标、音节切分、全套词形变化、同音词表与带挖空双语例句。
          </p>
        </div>

        <button
          onClick={handleOpenCreate}
          className="flex items-center gap-2 px-4 py-2.5 rounded-xl font-semibold text-sm text-white bg-blue-600 hover:bg-blue-700 shadow-md shadow-blue-500/20 transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="w-4 h-4 shrink-0" />
          添加单词/词组
        </button>
      </div>

      {/* 今日待复习 / 待学新词快捷引导 */}
      {(dueReviewCount > 0 || unlearnedCount > 0) && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {dueReviewCount > 0 && (
            <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200/80 text-amber-900 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="p-2 rounded-xl bg-amber-100 text-amber-700 shrink-0">
                  <Clock className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <div className="font-bold text-sm">今日尚有 {dueReviewCount} 个单词到期待复习</div>
                  <div className="text-xs text-amber-700/90">建议先完成今日艾宾浩斯复习再学新词</div>
                </div>
              </div>
              <Link
                to="/review"
                className="flex-shrink-0 px-3.5 py-2 rounded-xl text-xs font-bold text-white bg-amber-600 hover:bg-amber-700 flex items-center gap-1 shadow-sm whitespace-nowrap"
              >
                去复习
                <ArrowRight className="w-3.5 h-3.5 shrink-0" />
              </Link>
            </div>
          )}

          {unlearnedCount > 0 && (
            <div className="p-4 rounded-2xl bg-blue-50 border border-blue-200/80 text-blue-900 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="p-2 rounded-xl bg-blue-100 text-blue-700 shrink-0">
                  <Sparkles className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <div className="font-bold text-sm">共有 {unlearnedCount} 个待学新词</div>
                  <div className="text-xs text-blue-700/90">支持四步闭环精学与子步骤断点续学</div>
                </div>
              </div>
              <Link
                to="/study"
                className="flex-shrink-0 px-3.5 py-2 rounded-xl text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 flex items-center gap-1 shadow-sm whitespace-nowrap"
              >
                开始学习
                <ArrowRight className="w-3.5 h-3.5 shrink-0" />
              </Link>
            </div>
          )}
        </div>
      )}

      {/* 消息通知 */}
      {error && (
        <div className="p-4 bg-red-50 border border-red-200 rounded-2xl text-red-700 text-sm flex items-center gap-2.5">
          <AlertCircle className="w-5 h-5 flex-shrink-0" />
          <span className="flex-1">{error}</span>
          <button onClick={() => setError('')} className="text-red-500 hover:text-red-700">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {success && (
        <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-2xl text-emerald-700 text-sm flex items-center gap-2.5">
          <CheckCircle className="w-5 h-5 flex-shrink-0" />
          <span className="flex-1">{success}</span>
          <button onClick={() => setSuccess('')} className="text-emerald-500 hover:text-emerald-700">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* 搜索与状态/标签筛选工具栏 */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md w-full">
          <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索英文单词、词组或中文释义..."
            className="w-full pl-10 pr-4 py-2 text-sm rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 bg-white"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { key: 'all', label: `全部 (${words.length})` },
              { key: 'unlearned', label: '未学/学习中' },
              { key: 'reviewing', label: '复习中' },
              { key: 'mastered', label: '已掌握' },
            ] as const
          ).map((item) => (
            <button
              key={item.key}
              onClick={() => setStatusFilter(item.key)}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-colors border whitespace-nowrap ${
                statusFilter === item.key
                  ? 'bg-blue-600 text-white border-blue-600'
                  : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
              }`}
            >
              {item.label}
            </button>
          ))}

          {allTags.length > 0 && (
            <select
              value={tagFilter}
              onChange={(e) => setTagFilter(e.target.value)}
              className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-white text-slate-600 border border-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-500/20 whitespace-nowrap"
            >
              <option value="all">全部标签</option>
              {allTags.map((tag) => (
                <option key={tag} value={tag}>
                  #{tag}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* 词库网格展示 */}
      {loading ? (
        <div className="text-center py-16 text-slate-400 text-sm">加载个人词库中...</div>
      ) : filteredWords.length === 0 ? (
        <div className="bg-white rounded-3xl p-8 sm:p-12 text-center border border-slate-200/80">
          <div className="w-12 h-12 rounded-2xl bg-slate-100 flex items-center justify-center text-slate-400 mx-auto mb-3">
            <Library className="w-6 h-6" />
          </div>
          <p className="text-slate-700 font-semibold text-base">
            {words.length === 0 ? '个人词库暂无词条' : '无匹配筛选条件的词条'}
          </p>
          <p className="text-slate-400 text-xs mt-1">
            {words.length === 0
              ? '点击右上角「添加单词/词组」，体验智能一键补全并开始精学'
              : '尝试清空搜索关键词或切换筛选状态'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {filteredWords.map((w) => (
            <div
              key={w.id}
              className="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-sm hover:shadow-md transition-all flex flex-col justify-between"
            >
              <div>
                {/* 单词与发音、编辑、删除 */}
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold text-lg text-slate-900 tracking-tight break-words min-w-0">
                        {w.text}
                      </span>
                      <button
                        onClick={() => playWordAudio(w.audioUsUrl, w.text)}
                        className="p-1 rounded-lg text-blue-600 hover:bg-blue-50 transition-colors shrink-0"
                        title="播放真人读音"
                      >
                        <Volume2 className="w-4 h-4" />
                      </button>
                      {renderStatusBadge(w)}
                    </div>
                    {/* 分音节拆解与音标 */}
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mt-1">
                      {w.syllables && w.syllables !== w.text && (
                        <span className="font-mono text-blue-600 bg-blue-50/80 px-1.5 py-0.5 rounded">
                          {w.syllables}
                        </span>
                      )}
                      <span>{w.phoneticUs}</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-1 flex-shrink-0">
                    <button
                      onClick={() => handleOpenEdit(w)}
                      title="编辑词条"
                      className="p-1.5 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-colors"
                    >
                      <Pencil className="w-4 h-4" />
                    </button>
                    <button
                      onClick={() => handleDeleteWord(w)}
                      title="删除词条"
                      className="p-1.5 text-slate-300 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* 中文释义 */}
                <div className="mt-3 space-y-1">
                  {w.meanings.slice(0, 3).map((m: WordMeaning, idx: number) => (
                    <div key={idx} className="text-xs text-slate-700 flex items-baseline gap-1.5">
                      <span className="font-semibold text-blue-600 italic shrink-0">{m.pos}</span>
                      <span className="line-clamp-1 min-w-0">{m.zh}</span>
                    </div>
                  ))}
                </div>

                {/* 词形变化预览 */}
                {Object.values(w.inflections || {}).some((v) => typeof v === 'string' && v.trim()) && (
                  <div className="mt-3 flex flex-wrap gap-1">
                    {Object.entries(w.inflections).map(
                      ([k, v]) =>
                        typeof v === 'string' && v.trim() ? (
                          <span
                            key={k}
                            className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 font-mono"
                          >
                            {v}
                          </span>
                        ) : null
                    )}
                  </div>
                )}

                {/* 双语例句展示 */}
                {w.examples.length > 0 && (
                  <div className="mt-3 p-2.5 rounded-xl bg-slate-50 border border-slate-100 text-xs text-slate-600">
                    <p className="italic text-slate-800 line-clamp-2">"{w.examples[0].en}"</p>
                    <p className="text-slate-400 text-[11px] mt-0.5 line-clamp-1">{w.examples[0].zh}</p>
                  </div>
                )}
              </div>

              <div className="mt-4 pt-2 border-t border-slate-100 text-[11px] text-slate-400 flex flex-wrap items-center justify-between gap-2">
                <span className="whitespace-nowrap">添加：{new Date(w.createdAt).toLocaleDateString()}</span>
                <div className="flex flex-wrap items-center gap-2">
                  {w.tags && w.tags.length > 0 && (
                    <span className="inline-flex items-center gap-0.5 text-slate-500">
                      <Tag className="w-3 h-3 shrink-0" />
                      {w.tags.slice(0, 2).join(', ')}
                    </span>
                  )}
                  {w.homophones.length > 0 && (
                    <span className="text-amber-600 font-medium">同音：{w.homophones.join(', ')}</span>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* 单条录入/编辑与智能补全弹窗 */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-4 backdrop-blur-sm overflow-y-auto">
          <div className="w-full max-w-2xl bg-white rounded-3xl p-4 sm:p-6 shadow-2xl animate-in zoom-in-95 duration-150 max-h-[88dvh] flex flex-col my-auto">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2 min-w-0">
                <Sparkles className="w-5 h-5 text-blue-600 shrink-0" />
                <h3 className="font-bold text-slate-900 text-base sm:text-lg truncate">
                  {editingWord ? '编辑词条' : '单条智能录入生词/词组'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-600 shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveWord} className="mt-4 space-y-4 overflow-y-auto flex-1 pr-1">
              {/* 核心输入与一键补全 */}
              <div className="flex items-end gap-2">
                <div className="flex-1 min-w-0">
                  <label className="block text-xs font-semibold text-slate-600 mb-1">
                    英文单词或词组 *
                  </label>
                  <input
                    type="text"
                    required
                    value={formText}
                    onChange={(e) => setFormText(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-base font-medium rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                    placeholder="如 information / be related to"
                  />
                </div>
                <button
                  type="button"
                  onClick={handleEnrich}
                  disabled={isEnriching || !formText.trim()}
                  className="h-[46px] sm:h-[42px] px-3.5 sm:px-4 rounded-xl text-sm font-semibold text-white bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 disabled:opacity-50 flex items-center gap-1.5 shadow-md shadow-blue-500/20 transition-all whitespace-nowrap shrink-0"
                >
                  <Sparkles className="w-4 h-4 shrink-0" />
                  {isEnriching ? 'AI 补全中...' : '智能补全'}
                </button>
              </div>

              {/* 音节与音标 */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">
                    音节拆解 (如 in·for·ma·tion)
                  </label>
                  <input
                    type="text"
                    value={formSyllables}
                    onChange={(e) => setFormSyllables(e.target.value)}
                    className="w-full px-3 py-2 text-sm rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                    placeholder="in·for·ma·tion"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">
                    美式音标 (如 /ˌɪnfərˈmeɪʃn/)
                  </label>
                  <input
                    type="text"
                    value={formPhoneticUs}
                    onChange={(e) => setFormPhoneticUs(e.target.value)}
                    className="w-full px-3 py-2 text-sm rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                    placeholder="/.../"
                  />
                </div>
              </div>

              {/* 中文释义列表 */}
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">中文释义列表</label>
                <div className="space-y-2">
                  {formMeanings.map((m, idx) => (
                    <div key={idx} className="flex items-center gap-2">
                      <input
                        type="text"
                        value={m.pos}
                        onChange={(e) => {
                          const updated = [...formMeanings];
                          updated[idx] = { ...updated[idx], pos: e.target.value };
                          setFormMeanings(updated);
                        }}
                        className="w-20 shrink-0 px-2.5 py-1.5 text-xs rounded-xl border border-slate-200 text-center"
                        placeholder="词性 n."
                      />
                      <input
                        type="text"
                        value={m.zh}
                        onChange={(e) => {
                          const updated = [...formMeanings];
                          updated[idx] = { ...updated[idx], zh: e.target.value };
                          setFormMeanings(updated);
                        }}
                        className="flex-1 min-w-0 px-3 py-1.5 text-xs rounded-xl border border-slate-200"
                        placeholder="中文释义"
                      />
                      <button
                        type="button"
                        onClick={() => setFormMeanings(formMeanings.filter((_, i) => i !== idx))}
                        className="p-1.5 text-slate-400 hover:text-red-500 shrink-0"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  ))}
                  <button
                    type="button"
                    onClick={() => setFormMeanings([...formMeanings, { pos: 'n.', zh: '' }])}
                    className="text-xs text-blue-600 hover:underline font-medium"
                  >
                    + 添加一条释义
                  </button>
                </div>
              </div>

              {/* 完整词形变化 */}
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">常见词形变化</label>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <div>
                    <span className="block truncate whitespace-nowrap text-[10px] text-slate-400">复数 (plural)</span>
                    <input
                      type="text"
                      value={formInflections.plural || ''}
                      onChange={(e) => setFormInflections({ ...formInflections, plural: e.target.value })}
                      className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200"
                    />
                  </div>
                  <div>
                    <span className="block truncate whitespace-nowrap text-[10px] text-slate-400">三单 (3rd pers.)</span>
                    <input
                      type="text"
                      value={formInflections.thirdPerson || ''}
                      onChange={(e) => setFormInflections({ ...formInflections, thirdPerson: e.target.value })}
                      className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200"
                    />
                  </div>
                  <div>
                    <span className="block truncate whitespace-nowrap text-[10px] text-slate-400">过去式 (past)</span>
                    <input
                      type="text"
                      value={formInflections.pastTense || ''}
                      onChange={(e) => setFormInflections({ ...formInflections, pastTense: e.target.value })}
                      className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200"
                    />
                  </div>
                  <div>
                    <span className="block truncate whitespace-nowrap text-[10px] text-slate-400">过去分词 (p.p.)</span>
                    <input
                      type="text"
                      value={formInflections.pastParticiple || ''}
                      onChange={(e) => setFormInflections({ ...formInflections, pastParticiple: e.target.value })}
                      className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200"
                    />
                  </div>
                  <div>
                    <span className="block truncate whitespace-nowrap text-[10px] text-slate-400">现在分词 (-ing)</span>
                    <input
                      type="text"
                      value={formInflections.presentParticiple || ''}
                      onChange={(e) => setFormInflections({ ...formInflections, presentParticiple: e.target.value })}
                      className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200"
                    />
                  </div>
                  <div>
                    <span className="block truncate whitespace-nowrap text-[10px] text-slate-400">比较级 (-er)</span>
                    <input
                      type="text"
                      value={formInflections.comparative || ''}
                      onChange={(e) => setFormInflections({ ...formInflections, comparative: e.target.value })}
                      className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200"
                    />
                  </div>
                  <div>
                    <span className="block truncate whitespace-nowrap text-[10px] text-slate-400">最高级 (-est)</span>
                    <input
                      type="text"
                      value={formInflections.superlative || ''}
                      onChange={(e) => setFormInflections({ ...formInflections, superlative: e.target.value })}
                      className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200"
                    />
                  </div>
                </div>
              </div>

              {/* 同音异义词与标签 */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">
                    同音异义词 (逗号分隔，盲打保护)
                  </label>
                  <input
                    type="text"
                    value={formHomophonesInput}
                    onChange={(e) => setFormHomophonesInput(e.target.value)}
                    className="w-full px-3 py-1.5 text-xs rounded-xl border border-slate-200"
                    placeholder="如 right, rite"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">
                    分类标签 (逗号分隔)
                  </label>
                  <input
                    type="text"
                    value={formTagsInput}
                    onChange={(e) => setFormTagsInput(e.target.value)}
                    className="w-full px-3 py-1.5 text-xs rounded-xl border border-slate-200"
                    placeholder="如 CET4, 核心短语"
                  />
                </div>
              </div>

              {/* 带挖空标记的双语例句 */}
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  双语例句（需标明句中出现的目标词或其变形，供 2.4 填空使用）
                </label>
                <div className="space-y-3">
                  {formExamples.map((ex, idx) => (
                    <div key={idx} className="p-3 bg-slate-50 rounded-xl border border-slate-200 space-y-2">
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={ex.en}
                          onChange={(e) => {
                            const updated = [...formExamples];
                            updated[idx] = { ...updated[idx], en: e.target.value };
                            setFormExamples(updated);
                          }}
                          className="flex-1 min-w-0 px-3 py-1.5 text-xs rounded-lg border border-slate-200 bg-white"
                          placeholder="英文例句，如 She wrote a letter."
                        />
                        {formExamples.length > 1 && (
                          <button
                            type="button"
                            onClick={() => setFormExamples(formExamples.filter((_, i) => i !== idx))}
                            className="p-1 text-slate-400 hover:text-red-500 shrink-0"
                            title="移除例句"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                      <div className="flex flex-col sm:flex-row gap-2">
                        <input
                          type="text"
                          value={ex.zh}
                          onChange={(e) => {
                            const updated = [...formExamples];
                            updated[idx] = { ...updated[idx], zh: e.target.value };
                            setFormExamples(updated);
                          }}
                          className="flex-1 min-w-0 px-3 py-1.5 text-xs rounded-lg border border-slate-200 bg-white"
                          placeholder="中文翻译"
                        />
                        <input
                          type="text"
                          value={ex.targetInSentence}
                          onChange={(e) => {
                            const updated = [...formExamples];
                            updated[idx] = { ...updated[idx], targetInSentence: e.target.value };
                            setFormExamples(updated);
                          }}
                          className="w-full sm:w-40 shrink-0 px-3 py-1.5 text-xs rounded-lg border border-slate-200 bg-white text-blue-600 font-semibold"
                          placeholder="句中目标形态"
                        />
                      </div>
                    </div>
                  ))}
                  <button
                    type="button"
                    onClick={() =>
                      setFormExamples([...formExamples, { en: '', zh: '', targetInSentence: formText.trim() }])
                    }
                    className="text-xs text-blue-600 hover:underline font-medium"
                  >
                    + 添加一条例句
                  </button>
                </div>
              </div>

              {/* 底部按钮 */}
              <div className="flex justify-end gap-3 pt-4 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="px-4 py-2 text-sm text-slate-600 hover:bg-slate-100 rounded-xl whitespace-nowrap"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-xl shadow-sm whitespace-nowrap"
                >
                  {saving ? '保存中...' : editingWord ? '保存修改' : '确认保存到词库'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
