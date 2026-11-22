import React, { useState, useEffect, useMemo } from 'react';
import { apiRequest } from '../../services/apiClient';
import { parseBulkWordInput } from '@shared/bulkImport';
import {
  Users,
  Plus,
  RotateCcw,
  Trash2,
  BookOpen,
  CheckCircle,
  AlertCircle,
  X,
  Search,
  Clock,
  ShieldCheck,
} from 'lucide-react';

import type { WordMeaning, StudyStatus } from '@shared/types';

interface UserRow {
  id: string;
  username: string;
  displayName: string;
  role: string;
  createdAt: number;
  wordCount: number;
  reviewingCount: number;
  masteredCount: number;
  lastActiveAt: number | null;
}

interface AdminUserWordRow {
  id: string;
  userId: string;
  text: string;
  normalizedText: string;
  phoneticUs: string;
  meanings: WordMeaning[];
  tags: string[];
  createdAt: number;
  updatedAt: number;
  status: StudyStatus;
  ebbinghausStage: number;
  errorCount: number;
}

export const AdminDashboard: React.FC = () => {
  const [users, setUsers] = useState<UserRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [searchTerm, setSearchTerm] = useState('');

  // 新建用户弹窗
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [newUsername, setNewUsername] = useState('');
  const [newDisplayName, setNewDisplayName] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // 删除确认弹窗
  const [deleteConfirm, setDeleteConfirm] = useState<{
    isOpen: boolean;
    userId: string;
    username: string;
  }>({ isOpen: false, userId: '', username: '' });

  // 管理指定用户词库弹窗
  const [wordModalUser, setWordModalUser] = useState<UserRow | null>(null);
  const [userWords, setUserWords] = useState<AdminUserWordRow[]>([]);
  const [wordsLoading, setWordsLoading] = useState(false);
  const [wordSearch, setWordSearch] = useState('');
  const [newWordsInput, setNewWordsInput] = useState('');
  const [addingWords, setAddingWords] = useState(false);
  const [importProgress, setImportProgress] = useState<{ done: number; total: number } | null>(null);
  const [wordModalNotice, setWordModalNotice] = useState('');
  const [selectedWordIds, setSelectedWordIds] = useState<Set<string>>(new Set());
  const [confirmBatchDelete, setConfirmBatchDelete] = useState(false);
  const [deletingBatch, setDeletingBatch] = useState(false);
  const [wordModalError, setWordModalError] = useState('');

  const fetchUsers = async () => {
    setLoading(true);
    try {
      const data = await apiRequest('/api/admin/users');
      setUsers(data.users || []);
    } catch (err: any) {
      setError(err.message || '获取用户列表失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchUsers();
  }, []);

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    setSubmitting(true);

    try {
      await apiRequest('/api/admin/users', {
        method: 'POST',
        body: JSON.stringify({
          username: newUsername,
          displayName: newDisplayName,
        }),
      });
      setSuccess(`用户 "${newUsername}" 创建成功！默认初始密码为 passw0rd`);
      setIsAddModalOpen(false);
      setNewUsername('');
      setNewDisplayName('');
      fetchUsers();
    } catch (err: any) {
      setError(err.message || '创建用户失败');
    } finally {
      setSubmitting(false);
    }
  };

  const handleResetPassword = async (userId: string, username: string) => {
    if (!window.confirm(`确定要将用户 "${username}" 的密码重置为 passw0rd 吗？`)) return;

    setError('');
    setSuccess('');
    try {
      await apiRequest(`/api/admin/users/${userId}/reset-password`, {
        method: 'POST',
      });
      setSuccess(`用户 "${username}" 的密码已成功重置为 passw0rd`);
    } catch (err: any) {
      setError(err.message || '重置密码失败');
    }
  };

  const handleDeleteUser = async () => {
    setError('');
    setSuccess('');
    try {
      await apiRequest(`/api/admin/users/${deleteConfirm.userId}`, {
        method: 'DELETE',
      });
      setSuccess(`用户 "${deleteConfirm.username}" 及其个人词库与进度已彻底删除`);
      setDeleteConfirm({ isOpen: false, userId: '', username: '' });
      fetchUsers();
    } catch (err: any) {
      setError(err.message || '删除用户失败');
    }
  };

  const handleOpenUserWords = async (targetUser: UserRow) => {
    setWordModalUser(targetUser);
    setWordSearch('');
    setNewWordsInput('');
    setWordModalNotice('');
    setSelectedWordIds(new Set());
    setConfirmBatchDelete(false);
    setWordModalError('');
    setWordsLoading(true);
    try {
      const data = await apiRequest(`/api/admin/users/${targetUser.id}/words`);
      const list: AdminUserWordRow[] = (data.words || []).slice().sort((a: AdminUserWordRow, b: AdminUserWordRow) =>
        a.normalizedText.localeCompare(b.normalizedText, 'en', { sensitivity: 'base' })
      );
      setUserWords(list);
    } catch (err: any) {
      setWordModalError(err.data?.message || err.message || '加载用户词库失败');
      setUserWords([]);
    } finally {
      setWordsLoading(false);
    }
  };

  const parsedBulkPreview = useMemo(() => parseBulkWordInput(newWordsInput), [newWordsInput]);
  const existingNormSet = useMemo(
    () => new Set(userWords.map((w) => w.normalizedText)),
    [userWords]
  );
  const newBulkItems = useMemo(
    () => parsedBulkPreview.validItems.filter((item) => !existingNormSet.has(item.normalizedText)),
    [parsedBulkPreview.validItems, existingNormSet]
  );
  const alreadyExistingBulkItems = useMemo(
    () => parsedBulkPreview.validItems.filter((item) => existingNormSet.has(item.normalizedText)),
    [parsedBulkPreview.validItems, existingNormSet]
  );

  const handleAdminAddWords = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!wordModalUser || addingWords) return;

    if (newBulkItems.length === 0) {
      setWordModalError(
        alreadyExistingBulkItems.length > 0
          ? `粘贴的 ${alreadyExistingBulkItems.length} 个词条均已存在于词库中，已跳过（不会覆盖已有词条及学习进度）`
          : '未检测到有效的英文单词或词组，请检查粘贴格式'
      );
      return;
    }

    setWordModalError('');
    setWordModalNotice('');
    setAddingWords(true);
    setImportProgress({ done: 0, total: newBulkItems.length });

    let totalAdded = 0;
    let totalSkipped = alreadyExistingBulkItems.length;
    const CHUNK_SIZE = 3;

    try {
      for (let i = 0; i < newBulkItems.length; i += CHUNK_SIZE) {
        const chunk = newBulkItems.slice(i, i + CHUNK_SIZE);
        const payload = {
          items: chunk.map((item) => ({
            text: item.text,
            ...(item.meanings && item.meanings.length > 0 ? { meanings: item.meanings } : {}),
          })),
        };
        const res = await apiRequest(`/api/admin/users/${wordModalUser.id}/words`, {
          method: 'POST',
          body: JSON.stringify(payload),
        });

        const returnedWords: AdminUserWordRow[] = Array.isArray(res.words)
          ? res.words
          : res.word
          ? [res.word]
          : [];
        totalAdded += res.addedCount ?? returnedWords.length;
        totalSkipped += res.skippedCount ?? 0;

        if (returnedWords.length > 0) {
          setUserWords((prev) => {
            const byId = new Map(prev.map((w) => [w.id, w]));
            for (const w of returnedWords) {
              byId.set(w.id, {
                id: w.id,
                userId: w.userId,
                text: w.text,
                normalizedText: w.normalizedText,
                phoneticUs: w.phoneticUs || '',
                meanings: w.meanings || [],
                tags: w.tags || [],
                createdAt: w.createdAt || Date.now(),
                updatedAt: w.updatedAt || Date.now(),
                status: 'unlearned',
                ebbinghausStage: 0,
                errorCount: 0,
              });
            }
            return Array.from(byId.values()).sort((a, b) =>
              a.normalizedText.localeCompare(b.normalizedText, 'en', { sensitivity: 'base' })
            );
          });
        }

        setImportProgress({
          done: Math.min(i + chunk.length, newBulkItems.length),
          total: newBulkItems.length,
        });
      }

      setNewWordsInput('');
      const summary =
        totalSkipped > 0
          ? `已为 @${wordModalUser.username} 新增 ${totalAdded} 个词条，跳过 ${totalSkipped} 个已有词条（未覆盖）`
          : `已成功为 @${wordModalUser.username} 导入 ${totalAdded} 个新词条（成员端将自动进入学习阶段）`;
      setWordModalNotice(summary);
      setSuccess(summary);
      fetchUsers();
    } catch (err: any) {
      setWordModalError(err.data?.message || err.message || '批量导入词条失败，请重试');
      fetchUsers();
    } finally {
      setAddingWords(false);
      setImportProgress(null);
    }
  };

  const toggleSelectWord = (wordId: string) => {
    setConfirmBatchDelete(false);
    setSelectedWordIds((prev) => {
      const next = new Set(prev);
      if (next.has(wordId)) {
        next.delete(wordId);
      } else {
        next.add(wordId);
      }
      return next;
    });
  };

  const filteredModalWords = userWords.filter((w) => {
    const q = wordSearch.trim().toLowerCase();
    if (!q) return true;
    return w.normalizedText.includes(q) || w.text.toLowerCase().includes(q);
  });

  const allFilteredSelected =
    filteredModalWords.length > 0 && filteredModalWords.every((w) => selectedWordIds.has(w.id));

  const toggleSelectAllFiltered = () => {
    setConfirmBatchDelete(false);
    setSelectedWordIds((prev) => {
      const next = new Set(prev);
      if (allFilteredSelected) {
        for (const w of filteredModalWords) next.delete(w.id);
      } else {
        for (const w of filteredModalWords) next.add(w.id);
      }
      return next;
    });
  };

  const handleBatchDeleteWords = async () => {
    if (!wordModalUser || selectedWordIds.size === 0) return;
    setWordModalError('');
    setDeletingBatch(true);
    try {
      const idsToDelete = Array.from(selectedWordIds);
      const res = await apiRequest(`/api/admin/users/${wordModalUser.id}/words/batch-delete`, {
        method: 'POST',
        body: JSON.stringify({ wordIds: idsToDelete }),
      });
      const deletedSet = new Set<string>(res.deletedIds || idsToDelete);
      setUserWords((prev) => prev.filter((item) => !deletedSet.has(item.id)));
      setSelectedWordIds(new Set());
      setConfirmBatchDelete(false);
      setSuccess(`已删除用户 @${wordModalUser.username} 的 ${res.deletedCount ?? deletedSet.size} 个词条`);
      fetchUsers();
    } catch (err: any) {
      setWordModalError(err.data?.message || err.message || '批量删除词条失败');
    } finally {
      setDeletingBatch(false);
    }
  };

  const filteredUsers = users.filter(
    (u) =>
      u.username.toLowerCase().includes(searchTerm.toLowerCase()) ||
      u.displayName.toLowerCase().includes(searchTerm.toLowerCase())
  );

  return (
    <div className="space-y-6">
      {/* 顶部标题与操作栏 */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight flex items-center gap-2">
            <Users className="w-6 h-6 text-blue-600" />
            用户账号管理
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            统筹管理系统中的所有学习者账号，支持新建账号、重置密码及查看各用户专属词库与学习概览。
          </p>
        </div>

        <button
          onClick={() => {
            setError('');
            setSuccess('');
            setIsAddModalOpen(true);
          }}
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-medium text-sm shadow-md shadow-blue-500/20 transition-all hover:scale-[1.02] active:scale-[0.98] whitespace-nowrap shrink-0 self-start sm:self-auto"
        >
          <Plus className="w-4 h-4 shrink-0" />
          <span>添加新用户</span>
        </button>
      </div>

      {/* 提示反馈 */}
      {error && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm flex items-center gap-2.5 animate-shake">
          <AlertCircle className="w-4 h-4 flex-shrink-0" />
          <span>{error}</span>
          <button onClick={() => setError('')} className="ml-auto text-red-500 hover:text-red-700">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {success && (
        <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 text-sm flex items-center gap-2.5">
          <CheckCircle className="w-4 h-4 flex-shrink-0" />
          <span>{success}</span>
          <button onClick={() => setSuccess('')} className="ml-auto text-emerald-500 hover:text-emerald-700">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* 搜索框 */}
      <div className="flex items-center gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="按账号或姓名搜索用户..."
            className="w-full pl-10 pr-4 py-2 bg-white border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all"
          />
        </div>
      </div>

      {/* 用户列表卡片/表格 */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
        {loading ? (
          <div className="p-12 text-center text-slate-400">
            <div className="w-6 h-6 border-2 border-blue-600 border-t-transparent rounded-full animate-spin mx-auto mb-2" />
            <span>加载用户列表中...</span>
          </div>
        ) : filteredUsers.length === 0 ? (
          <div className="p-12 text-center text-slate-400 space-y-2">
            <Users className="w-10 h-10 mx-auto text-slate-300 stroke-1" />
            <p className="text-sm font-medium text-slate-600">暂无匹配的用户账号</p>
            <p className="text-xs text-slate-400">点击右上角“添加新用户”即可录入新账号</p>
          </div>
        ) : (
          <>
            {/* 移动端卡片视图 (iPhone) */}
            <div className="md:hidden divide-y divide-slate-100">
              {filteredUsers.map((u) => (
                <div key={u.id} className="p-4 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-semibold text-slate-900 truncate">{u.displayName}</span>
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 whitespace-nowrap shrink-0">
                          <ShieldCheck className="w-3 h-3 shrink-0" />
                          学习者
                        </span>
                      </div>
                      <div className="text-xs text-slate-400 font-mono truncate">@{u.username}</div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        onClick={() => handleOpenUserWords(u)}
                        title="管理该用户词库"
                        className="p-1.5 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-colors"
                      >
                        <BookOpen className="w-4 h-4" />
                      </button>
                      <button
                        onClick={() => handleResetPassword(u.id, u.username)}
                        title="重置密码为 passw0rd"
                        className="p-1.5 text-slate-400 hover:text-amber-600 hover:bg-amber-50 rounded-lg transition-colors"
                      >
                        <RotateCcw className="w-4 h-4" />
                      </button>
                      <button
                        onClick={() =>
                          setDeleteConfirm({
                            isOpen: true,
                            userId: u.id,
                            username: u.username,
                          })
                        }
                        title="删除该用户"
                        className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-2 text-center bg-slate-50 rounded-xl p-2.5 border border-slate-100">
                    <div>
                      <div className="text-[11px] text-slate-400 whitespace-nowrap">专属词数</div>
                      <div className="font-bold text-sm text-slate-800 mt-0.5">{u.wordCount}</div>
                    </div>
                    <div>
                      <div className="text-[11px] text-slate-400 whitespace-nowrap">学习/复习</div>
                      <div className="font-bold text-sm text-indigo-600 mt-0.5">{u.reviewingCount || 0}</div>
                    </div>
                    <div>
                      <div className="text-[11px] text-slate-400 whitespace-nowrap">已掌握</div>
                      <div className="font-bold text-sm text-emerald-600 mt-0.5">{u.masteredCount}</div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between text-xs text-slate-400">
                    <span className="whitespace-nowrap">
                      最近学习：{u.lastActiveAt ? new Date(u.lastActiveAt).toLocaleDateString() : '尚未开始'}
                    </span>
                    <span className="whitespace-nowrap">
                      创建：{new Date(u.createdAt).toLocaleDateString()}
                    </span>
                  </div>
                </div>
              ))}
            </div>

            {/* 平板与桌面端表格视图 (iPad / Mac) */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full min-w-[780px] text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-100 bg-slate-50/60 text-slate-500 text-xs font-semibold uppercase tracking-wider">
                    <th className="py-3.5 px-4 sm:px-6 whitespace-nowrap">用户姓名 / 账号</th>
                    <th className="py-3.5 px-4 whitespace-nowrap">角色</th>
                    <th className="py-3.5 px-4 text-center whitespace-nowrap">个人专属词数</th>
                    <th className="py-3.5 px-4 text-center whitespace-nowrap">学习/复习中</th>
                    <th className="py-3.5 px-4 text-center whitespace-nowrap">已彻底掌握</th>
                    <th className="py-3.5 px-4 whitespace-nowrap">最近学习</th>
                    <th className="py-3.5 px-4 whitespace-nowrap">创建时间</th>
                    <th className="py-3.5 px-4 sm:px-6 text-right whitespace-nowrap">管理操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-slate-700">
                  {filteredUsers.map((u) => (
                    <tr key={u.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="py-4 px-4 sm:px-6 whitespace-nowrap">
                        <div className="font-semibold text-slate-900">{u.displayName}</div>
                        <div className="text-xs text-slate-400 font-mono">@{u.username}</div>
                      </td>
                      <td className="py-4 px-4 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 whitespace-nowrap">
                          <ShieldCheck className="w-3 h-3 shrink-0" />
                          学习者
                        </span>
                      </td>
                      <td className="py-4 px-4 text-center font-semibold text-slate-800 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1">
                          <BookOpen className="w-3.5 h-3.5 text-blue-500 shrink-0" />
                          {u.wordCount}
                        </span>
                      </td>
                      <td className="py-4 px-4 text-center font-semibold text-indigo-600 whitespace-nowrap">
                        {u.reviewingCount || 0}
                      </td>
                      <td className="py-4 px-4 text-center whitespace-nowrap">
                        <span className="inline-flex items-center gap-1 font-semibold text-emerald-600">
                          <CheckCircle className="w-3.5 h-3.5 shrink-0" />
                          {u.masteredCount}
                        </span>
                      </td>
                      <td className="py-4 px-4 text-xs text-slate-500 whitespace-nowrap">
                        {u.lastActiveAt ? (
                          <span className="flex items-center gap-1 whitespace-nowrap">
                            <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            {new Date(u.lastActiveAt).toLocaleDateString()}
                          </span>
                        ) : (
                          <span className="text-slate-400 whitespace-nowrap">尚未开始学习</span>
                        )}
                      </td>
                      <td className="py-4 px-4 text-xs text-slate-400 whitespace-nowrap">
                        {new Date(u.createdAt).toLocaleDateString()}
                      </td>
                      <td className="py-4 px-4 sm:px-6 text-right whitespace-nowrap">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            onClick={() => handleOpenUserWords(u)}
                            title="查看并管理该用户词库"
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-blue-600 bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors"
                          >
                            <BookOpen className="w-3.5 h-3.5 shrink-0" />
                            <span>管理词库</span>
                          </button>
                          <button
                            onClick={() => handleResetPassword(u.id, u.username)}
                            title="重置密码为 passw0rd"
                            className="p-1.5 text-slate-400 hover:text-amber-600 hover:bg-amber-50 rounded-lg transition-colors"
                          >
                            <RotateCcw className="w-4 h-4" />
                          </button>
                          <button
                            onClick={() =>
                              setDeleteConfirm({
                                isOpen: true,
                                userId: u.id,
                                username: u.username,
                              })
                            }
                            title="删除该用户"
                            className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {/* 新建用户弹窗 */}
      {isAddModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm animate-fade-in">
          <div className="bg-white rounded-2xl max-w-md w-full p-5 sm:p-6 shadow-xl border border-slate-100 max-h-[90dvh] overflow-y-auto">
            <div className="flex items-center justify-between gap-2 pb-4 border-b border-slate-100">
              <h3 className="font-bold text-slate-900 flex items-center gap-2 whitespace-nowrap">
                <Plus className="w-5 h-5 text-blue-600 shrink-0" />
                添加新用户
              </h3>
              <button
                onClick={() => setIsAddModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 p-1 rounded-lg shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateUser} className="space-y-4 pt-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5">
                  登录账号 (Username) <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  placeholder="如 zhangsan, lily"
                  value={newUsername}
                  onChange={(e) => setNewUsername(e.target.value)}
                  className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5">
                  姓名 / 昵称 (Display Name)
                </label>
                <input
                  type="text"
                  placeholder="如 张三、小明 (留空默认同账号)"
                  value={newDisplayName}
                  onChange={(e) => setNewDisplayName(e.target.value)}
                  className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                />
              </div>

              <div className="p-3 bg-blue-50/70 border border-blue-200/60 rounded-xl text-xs text-blue-700">
                新创建的用户默认初始密码均为 <code className="font-bold bg-blue-100/80 px-1 py-0.5 rounded whitespace-nowrap">passw0rd</code>。用户登录后可随时自行修改密码。
              </div>

              <div className="flex items-center justify-end gap-3 pt-3">
                <button
                  type="button"
                  onClick={() => setIsAddModalOpen(false)}
                  className="px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100 rounded-xl transition-colors whitespace-nowrap"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-5 py-2 text-sm font-medium bg-blue-600 hover:bg-blue-700 text-white rounded-xl shadow-md shadow-blue-500/20 transition-all disabled:opacity-50 whitespace-nowrap"
                >
                  {submitting ? '创建中...' : '立即创建'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 管理用户词库弹窗（精简按 A-Z 排序，支持多选批量删除） */}
      {wordModalUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/50 backdrop-blur-sm animate-fade-in">
          <div className="bg-white rounded-3xl max-w-xl w-full p-4 sm:p-6 shadow-2xl border border-slate-100 max-h-[86dvh] flex flex-col">
            <div className="flex items-center justify-between gap-2 pb-3.5 border-b border-slate-100">
              <div className="min-w-0">
                <h3 className="font-bold text-slate-900 flex items-center gap-2 text-base sm:text-lg">
                  <BookOpen className="w-5 h-5 text-blue-600 shrink-0" />
                  <span className="truncate">
                    {wordModalUser.displayName}（@{wordModalUser.username}）的词库
                  </span>
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  按首字母 A–Z 排序 · 共 {userWords.length} 个词条 · 可多选同时删除
                </p>
              </div>
              <button
                onClick={() => {
                  setWordModalUser(null);
                  setSelectedWordIds(new Set());
                  setConfirmBatchDelete(false);
                }}
                className="text-slate-400 hover:text-slate-600 p-1 rounded-lg shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {wordModalError && (
              <div className="mt-3 p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{wordModalError}</span>
              </div>
            )}

            {wordModalNotice && (
              <div className="mt-3 p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs flex items-center gap-2">
                <CheckCircle className="w-4 h-4 shrink-0" />
                <span className="flex-1">{wordModalNotice}</span>
                <button
                  type="button"
                  onClick={() => setWordModalNotice('')}
                  className="text-emerald-500 hover:text-emerald-700"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* 为该成员多词粘贴导入（支持换行纯英文或带词性/中文释义，自动校验并分批智能补全） */}
            <form onSubmit={handleAdminAddWords} className="mt-3 space-y-2 bg-blue-50/40 border border-blue-200/70 rounded-2xl p-3">
              <textarea
                rows={3}
                value={newWordsInput}
                onChange={(e) => setNewWordsInput(e.target.value)}
                disabled={addingWords}
                placeholder={`支持多词换行粘贴（纯英文或带词性释义均可），例如：\nforecast\nheat wave\nbe likely to do sth. 有可能做某事`}
                className="w-full px-3 py-2 bg-white border border-blue-200/80 rounded-xl text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 resize-y min-h-[70px] max-h-[160px]"
              />

              {/* 实时解析与自动校验预览 */}
              {newWordsInput.trim() && (
                <div className="space-y-1.5 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 font-semibold">
                      待新增 {newBulkItems.length} 个
                    </span>
                    {alreadyExistingBulkItems.length > 0 && (
                      <span className="px-2 py-0.5 rounded-full bg-slate-200 text-slate-700 font-medium">
                        词库已有 {alreadyExistingBulkItems.length} 个（跳过不覆盖）
                      </span>
                    )}
                    {parsedBulkPreview.duplicateItems.length > 0 && (
                      <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 font-medium">
                        粘贴重复去重 {parsedBulkPreview.duplicateItems.length} 个
                      </span>
                    )}
                    {parsedBulkPreview.invalidItems.length > 0 && (
                      <span className="px-2 py-0.5 rounded-full bg-red-100 text-red-700 font-medium">
                        格式异常跳过 {parsedBulkPreview.invalidItems.length} 行
                      </span>
                    )}
                  </div>

                  {parsedBulkPreview.validItems.length > 0 && (
                    <div className="max-h-20 overflow-y-auto flex flex-wrap gap-1 pt-0.5">
                      {parsedBulkPreview.validItems.map((item) => {
                        const isDupInLib = existingNormSet.has(item.normalizedText);
                        return (
                          <span
                            key={item.normalizedText}
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border text-[11px] ${
                              isDupInLib
                                ? 'bg-slate-100 border-slate-200 text-slate-400 line-through'
                                : 'bg-white border-slate-200 text-slate-700'
                            }`}
                            title={
                              isDupInLib
                                ? '词库中已存在，批量导入将自动跳过不覆盖'
                                : item.meanings
                                ? item.meanings.map((m) => `${m.pos} ${m.zh}`).join('；')
                                : '导入时自动智能补全释义与词根'
                            }
                          >
                            <span className={isDupInLib ? 'font-normal' : 'font-medium text-slate-900'}>
                              {item.text}
                            </span>
                            {isDupInLib ? (
                              <span className="no-underline text-[10px]">已有</span>
                            ) : (
                              item.meanings &&
                              item.meanings.length > 0 && (
                                <span className="text-slate-400 truncate max-w-[90px]">
                                  {item.meanings[0].zh}
                                </span>
                              )
                            )}
                          </span>
                        );
                      })}
                    </div>
                  )}

                  {parsedBulkPreview.invalidItems.length > 0 && (
                    <div className="max-h-16 overflow-y-auto text-[11px] text-red-600 bg-red-50/80 border border-red-200/70 rounded-lg px-2.5 py-1.5 space-y-0.5">
                      {parsedBulkPreview.invalidItems.map((inv, idx) => (
                        <div key={idx} className="truncate">
                          跳过 “{inv.rawLine}”：{inv.reason}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* 导入进度条 */}
              {importProgress && (
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-blue-700 font-medium">
                    <span>正在智能补全并导入词库...</span>
                    <span>
                      {importProgress.done} / {importProgress.total}
                    </span>
                  </div>
                  <div className="w-full h-1.5 bg-blue-100 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-blue-600 transition-all duration-200"
                      style={{
                        width: `${Math.round((importProgress.done / Math.max(1, importProgress.total)) * 100)}%`,
                      }}
                    />
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between gap-2 pt-0.5">
                <span className="text-[11px] text-slate-500">
                  支持直接粘贴词表，已有词条自动跳过不覆盖
                </span>
                <button
                  type="submit"
                  disabled={addingWords || newBulkItems.length === 0}
                  className="inline-flex items-center gap-1 px-3.5 py-1.5 text-xs sm:text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-40 rounded-xl shadow-sm transition-colors whitespace-nowrap shrink-0"
                >
                  <Plus className="w-4 h-4 shrink-0" />
                  <span>
                    {addingWords
                      ? `导入中 (${importProgress?.done ?? 0}/${importProgress?.total ?? 0})`
                      : `导入新词${newBulkItems.length > 0 ? ` (${newBulkItems.length})` : ''}`}
                  </span>
                </button>
              </div>
            </form>

            <div className="mt-3 flex items-center gap-2.5">
              <div className="relative flex-1 min-w-0">
                <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={wordSearch}
                  onChange={(e) => setWordSearch(e.target.value)}
                  placeholder="搜索单词或词组..."
                  className="w-full pl-10 pr-4 py-2 bg-slate-50 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                />
              </div>
              {filteredModalWords.length > 0 && (
                <button
                  type="button"
                  onClick={toggleSelectAllFiltered}
                  className="px-3 py-2 text-xs font-semibold rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 whitespace-nowrap shrink-0"
                >
                  {allFilteredSelected ? '取消全选' : '全选当前'}
                </button>
              )}
            </div>

            <div className="mt-3 flex-1 overflow-y-auto divide-y divide-slate-100 border border-slate-100 rounded-2xl">
              {wordsLoading ? (
                <div className="p-10 text-center text-slate-400 text-sm">
                  <div className="w-6 h-6 border-2 border-blue-600 border-t-transparent rounded-full animate-spin mx-auto mb-2" />
                  正在加载用户词库...
                </div>
              ) : filteredModalWords.length === 0 ? (
                <div className="p-10 text-center text-slate-400 text-sm">
                  {userWords.length === 0 ? '该用户暂未添加任何单词或词组' : '无匹配的词条'}
                </div>
              ) : (
                filteredModalWords.map((w) => {
                  const checked = selectedWordIds.has(w.id);
                  return (
                    <label
                      key={w.id}
                      className={`px-4 py-3 flex items-center gap-3 cursor-pointer select-none transition-colors ${
                        checked ? "bg-red-50/60" : "hover:bg-slate-50/80"
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleSelectWord(w.id)}
                        className="w-4 h-4 rounded border-slate-300 text-red-600 focus:ring-red-500/30 shrink-0 cursor-pointer"
                      />
                      <span
                        className={`text-sm sm:text-base font-medium break-words min-w-0 flex-1 ${
                          checked ? "text-red-700 font-semibold" : "text-slate-800"
                        }`}
                      >
                        {w.text}
                      </span>
                    </label>
                  );
                })
              )}
            </div>

            <div className="pt-4 mt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs text-slate-500 whitespace-nowrap">
                已选择 <strong className="text-slate-800">{selectedWordIds.size}</strong> / {userWords.length} 个词条
              </span>

              <div className="flex items-center gap-2 ml-auto">
                {confirmBatchDelete ? (
                  <>
                    <button
                      type="button"
                      disabled={deletingBatch}
                      onClick={() => setConfirmBatchDelete(false)}
                      className="px-3.5 py-2 text-xs sm:text-sm font-medium text-slate-600 hover:bg-slate-100 rounded-xl transition-colors whitespace-nowrap"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={deletingBatch}
                      onClick={handleBatchDeleteWords}
                      className="px-4 py-2 text-xs sm:text-sm font-semibold text-white bg-red-600 hover:bg-red-700 disabled:opacity-50 rounded-xl shadow-sm transition-colors whitespace-nowrap"
                    >
                      {deletingBatch ? '删除中...' : `确认删除 (${selectedWordIds.size})`}
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setWordModalUser(null);
                        setSelectedWordIds(new Set());
                        setConfirmBatchDelete(false);
                      }}
                      className="px-4 py-2 text-xs sm:text-sm font-medium text-slate-600 hover:bg-slate-100 rounded-xl transition-colors whitespace-nowrap"
                    >
                      关闭
                    </button>
                    <button
                      type="button"
                      disabled={selectedWordIds.size === 0}
                      onClick={() => setConfirmBatchDelete(true)}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs sm:text-sm font-semibold text-white bg-red-600 hover:bg-red-700 disabled:opacity-40 rounded-xl shadow-sm transition-colors whitespace-nowrap"
                    >
                      <Trash2 className="w-4 h-4 shrink-0" />
                      <span>删除已选{selectedWordIds.size > 0 ? ` (${selectedWordIds.size})` : ''}</span>
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 删除确认弹窗 */}
      {deleteConfirm.isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm animate-fade-in">
          <div className="bg-white rounded-2xl max-w-sm w-full p-5 sm:p-6 shadow-xl border border-slate-100 space-y-4">
            <div className="w-12 h-12 rounded-full bg-red-100 text-red-600 flex items-center justify-center mx-auto">
              <Trash2 className="w-6 h-6" />
            </div>
            <div className="text-center">
              <h3 className="font-bold text-slate-900 text-base">确认删除该用户账号？</h3>
              <p className="text-xs text-slate-500 mt-1.5 leading-relaxed">
                删除用户 <span className="font-semibold text-slate-800">@{deleteConfirm.username}</span> 将永久清空其拥有的全部个人词库、艾宾浩斯复习记录与学习进度，且不可恢复。
              </p>
            </div>
            <div className="flex items-center justify-center gap-3 pt-2">
              <button
                onClick={() => setDeleteConfirm({ isOpen: false, userId: '', username: '' })}
                className="px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100 rounded-xl transition-colors flex-1 whitespace-nowrap"
              >
                取消
              </button>
              <button
                onClick={handleDeleteUser}
                className="px-4 py-2 text-sm font-medium bg-red-600 hover:bg-red-700 text-white rounded-xl shadow-md shadow-red-500/20 transition-all flex-1 whitespace-nowrap"
              >
                确认删除
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
