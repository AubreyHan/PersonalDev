import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Clock,
  FolderInput,
  FolderOpen,
  Layers,
  Merge,
  Pencil,
  RotateCcw,
  Scissors,
  Square,
  Trash2,
} from 'lucide-react';
import { api, type ProjectDetail, type ProjectSummary } from '../api/client';
import { Modal, SpoolSwatch } from '../components/SpoolSwatch';
import {
  formatDateTime,
  formatDuration,
  formatWeightKgOrG,
  rgbaHexToCss,
} from '../constants/presets';

interface ProjectsPageProps {
  projects: ProjectSummary[];
  trashCount: number;
  onRefresh: () => Promise<void>;
  onToast: (msg: string) => void;
}

function formatRemainingDays(expiresAt: string | null): string {
  if (!expiresAt) return '7 天后自动清除';
  const diffMs = Date.parse(expiresAt) - Date.now();
  if (Number.isNaN(diffMs) || diffMs <= 0) return '即将自动清除';
  const days = Math.ceil(diffMs / (24 * 60 * 60 * 1000));
  if (days <= 1) {
    const hours = Math.max(1, Math.ceil(diffMs / (60 * 60 * 1000)));
    return `约 ${hours} 小时后自动清除`;
  }
  return `剩余 ${days} 天自动清除`;
}

export function ProjectsPage({ projects, trashCount, onRefresh, onToast }: ProjectsPageProps) {
  const [viewMode, setViewMode] = useState<'active' | 'trash'>('active');
  const [categoryFilter, setCategoryFilter] = useState<'all' | 'organized' | 'raw'>('all');
  const [collapsedOrganized, setCollapsedOrganized] = useState(false);
  const [collapsedRaw, setCollapsedRaw] = useState(false);
  const [trashedProjects, setTrashedProjects] = useState<ProjectSummary[]>([]);
  const [loadingTrash, setLoadingTrash] = useState(false);

  const organizedProjects = useMemo(
    () => projects.filter((p) => p.is_organized),
    [projects],
  );
  const rawProjects = useMemo(
    () => projects.filter((p) => !p.is_organized),
    [projects],
  );
  const organizedTotalG = useMemo(
    () => organizedProjects.reduce((sum, p) => sum + p.total_used_g, 0),
    [organizedProjects],
  );
  const rawTotalG = useMemo(
    () => rawProjects.reduce((sum, p) => sum + p.total_used_g, 0),
    [rawProjects],
  );

  const [mergeMode, setMergeMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [mergeDialogOpen, setMergeDialogOpen] = useState(false);
  const [mergeName, setMergeName] = useState('');
  const [mergeIntoSourceIds, setMergeIntoSourceIds] = useState<number[] | null>(null);
  const [mergeIntoTargetId, setMergeIntoTargetId] = useState<number | null>(null);
  const [detailProjectId, setDetailProjectId] = useState<number | null>(null);
  const [renameTarget, setRenameTarget] = useState<{ id: number; name: string } | null>(null);

  // 确认弹窗状态
  const [deleteTarget, setDeleteTarget] = useState<{ id: number; name: string } | null>(null);
  const [permanentDeleteTarget, setPermanentDeleteTarget] = useState<{
    id: number;
    name: string;
  } | null>(null);
  const [emptyTrashOpen, setEmptyTrashOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const loadTrash = useCallback(async () => {
    setLoadingTrash(true);
    try {
      const res = await api.projects.listTrash();
      setTrashedProjects(res.projects);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '加载回收站失败');
    } finally {
      setLoadingTrash(false);
    }
  }, [onToast]);

  useEffect(() => {
    if (viewMode === 'trash') {
      void loadTrash();
    }
  }, [viewMode, loadTrash]);

  const refreshAllAndTrash = useCallback(async () => {
    await onRefresh();
    if (viewMode === 'trash') {
      await loadTrash();
    }
  }, [onRefresh, viewMode, loadTrash]);

  function toggleSelect(id: number) {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  }

  function openMergeDialog() {
    const selectedProjects = selectedIds
      .map((id) => projects.find((p) => p.id === id))
      .filter((p): p is ProjectSummary => Boolean(p));
    // 若所选包含已完成项目，优先沿用其名称
    const preferred = selectedProjects.find((p) => p.is_organized) ?? selectedProjects[0];
    setMergeName(preferred?.name ?? '合并打印项目');
    setMergeDialogOpen(true);
  }

  function openMergeIntoDialog(sourceIds: number[]) {
    const validSources = Array.from(new Set(sourceIds));
    if (validSources.length === 0) return;
    const candidateTargets = organizedProjects.filter((p) => !validSources.includes(p.id));
    if (candidateTargets.length === 0) {
      onToast('请先重命名或合并至少一个「已完成项目」，再执行并入');
      return;
    }
    setMergeIntoSourceIds(validSources);
    setMergeIntoTargetId(candidateTargets[0].id);
  }

  async function confirmMergeInto(e: React.FormEvent) {
    e.preventDefault();
    if (!mergeIntoSourceIds || mergeIntoSourceIds.length === 0 || !mergeIntoTargetId) return;
    const target = organizedProjects.find((p) => p.id === mergeIntoTargetId);
    if (!target) return;
    const sources = mergeIntoSourceIds.filter((id) => id !== target.id);
    if (sources.length === 0) return;

    setSubmitting(true);
    try {
      await api.projects.merge([target.id, ...sources], target.name);
      if (detailProjectId && sources.includes(detailProjectId)) {
        setDetailProjectId(null);
      }
      setMergeIntoSourceIds(null);
      setMergeIntoTargetId(null);
      setMergeMode(false);
      setSelectedIds([]);
      await onRefresh();
      onToast(`已将 ${sources.length} 个项目并入「${target.name}」`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '并入项目失败');
    } finally {
      setSubmitting(false);
    }
  }

  async function confirmMerge(e: React.FormEvent) {
    e.preventDefault();
    if (selectedIds.length < 2 || !mergeName.trim()) return;
    // 若所选含已完成项目，将其 ID 放首位保留其主键
    const organizedSelected = selectedIds.find(
      (id) => projects.find((p) => p.id === id)?.is_organized,
    );
    const orderedIds = organizedSelected
      ? [organizedSelected, ...selectedIds.filter((id) => id !== organizedSelected)]
      : selectedIds;
    try {
      await api.projects.merge(orderedIds, mergeName.trim());
      setMergeDialogOpen(false);
      setMergeMode(false);
      setSelectedIds([]);
      await onRefresh();
      onToast(`已将 ${orderedIds.length} 个项目合并为「${mergeName.trim()}」并归入「已完成项目」`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '合并失败');
    }
  }

  async function confirmRename(e: React.FormEvent) {
    e.preventDefault();
    if (!renameTarget || !renameTarget.name.trim()) return;
    try {
      await api.projects.rename(renameTarget.id, renameTarget.name.trim());
      setRenameTarget(null);
      await onRefresh();
      onToast('项目名称已更新并归入「已完成项目」');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '重命名失败');
    }
  }

  async function confirmSoftDelete() {
    if (!deleteTarget) return;
    setSubmitting(true);
    try {
      await api.projects.softDelete(deleteTarget.id);
      const name = deleteTarget.name;
      setDeleteTarget(null);
      if (detailProjectId === deleteTarget.id) {
        setDetailProjectId(null);
      }
      await refreshAllAndTrash();
      onToast(`已将「${name}」移入回收站（7 天后自动清除）`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '删除失败');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRestore(project: { id: number; name: string }) {
    setSubmitting(true);
    try {
      await api.projects.restore(project.id);
      if (detailProjectId === project.id) {
        setDetailProjectId(null);
      }
      await refreshAllAndTrash();
      onToast(`已恢复项目「${project.name}」`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '恢复失败');
    } finally {
      setSubmitting(false);
    }
  }

  async function confirmPermanentDelete() {
    if (!permanentDeleteTarget) return;
    setSubmitting(true);
    try {
      await api.projects.permanentDelete(permanentDeleteTarget.id);
      const name = permanentDeleteTarget.name;
      setPermanentDeleteTarget(null);
      if (detailProjectId === permanentDeleteTarget.id) {
        setDetailProjectId(null);
      }
      await refreshAllAndTrash();
      onToast(`已彻底删除「${name}」`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '彻底删除失败');
    } finally {
      setSubmitting(false);
    }
  }

  async function confirmEmptyTrash() {
    setSubmitting(true);
    try {
      const res = await api.projects.emptyTrash();
      setEmptyTrashOpen(false);
      await refreshAllAndTrash();
      onToast(`已清空回收站（共清除 ${res.deleted_count} 个项目）`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '清空回收站失败');
    } finally {
      setSubmitting(false);
    }
  }

  const effectiveTrashCount = viewMode === 'trash' ? trashedProjects.length : trashCount;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-bold text-slate-900">
            {viewMode === 'active' ? '打印项目汇总' : '打印项目回收站'}
          </h2>
          <p className="text-xs text-slate-500">
            {viewMode === 'active'
              ? '每次打印自动建档，可重命名、多盘合并或删除移入回收站'
              : '已删除的项目保留 7 天后自动永久清除，删除与恢复均不影响耗材库存余量'}
          </p>
        </div>

        <div className="flex items-center gap-2">
          {viewMode === 'active' ? (
            <>
              <button
                type="button"
                onClick={() => {
                  setMergeMode(false);
                  setSelectedIds([]);
                  setViewMode('trash');
                }}
                className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 ring-1 ring-slate-200 transition hover:bg-slate-50"
              >
                <Trash2 className="h-3.5 w-3.5 text-slate-500" />
                回收站
                {effectiveTrashCount > 0 && (
                  <span className="rounded-full bg-rose-100 px-1.5 py-0.2 text-[10px] font-bold text-rose-700">
                    {effectiveTrashCount}
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => {
                  setMergeMode((v) => !v);
                  setSelectedIds([]);
                }}
                className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
                  mergeMode
                    ? 'bg-slate-900 text-white'
                    : 'bg-white text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50'
                }`}
              >
                <Merge className="h-3.5 w-3.5" />
                {mergeMode ? '退出合并模式' : '多盘合并'}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => setViewMode('active')}
                className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 ring-1 ring-slate-200 transition hover:bg-slate-50"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                返回项目列表
              </button>
              {trashedProjects.length > 0 && (
                <button
                  type="button"
                  onClick={() => setEmptyTrashOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-600 ring-1 ring-rose-200 transition hover:bg-rose-100"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  清空回收站
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* 正常打印项目列表：按「已完成项目」（已合并/重命名）与「原始项目」分组展示 */}
      {viewMode === 'active' &&
        (projects.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-200 bg-white py-14 text-center text-sm text-slate-400">
            暂无打印项目记录。当拓竹 P3C 完成打印后，边缘端将自动上报耗材克数与模型缩略图。
          </div>
        ) : (
          <div className="space-y-4">
            {/* 分类筛选条 */}
            <div className="flex flex-wrap items-center gap-1.5">
              {[
                { key: 'all' as const, label: `全部 (${projects.length})` },
                { key: 'organized' as const, label: `已完成项目 (${organizedProjects.length})` },
                { key: 'raw' as const, label: `原始项目 (${rawProjects.length})` },
              ].map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setCategoryFilter(tab.key)}
                  className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                    categoryFilter === tab.key
                      ? 'bg-slate-900 text-white shadow-xs'
                      : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {/* 分区 1：已完成项目（已合并或已重命名） */}
            {(categoryFilter === 'all' || categoryFilter === 'organized') && (
              <section className="overflow-hidden rounded-2xl border border-emerald-200/80 bg-white/80 shadow-xs">
                <button
                  type="button"
                  onClick={() => setCollapsedOrganized((v) => !v)}
                  className="flex w-full items-center justify-between gap-2 bg-emerald-50/70 px-4 py-3 text-left transition hover:bg-emerald-50"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-0.5 text-xs font-bold text-white">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      已完成项目
                    </span>
                    <span className="text-xs font-semibold text-slate-700">
                      {organizedProjects.length} 个项目
                    </span>
                    <span className="text-xs text-slate-500">
                      · 累计消耗{' '}
                      <strong className="font-mono text-emerald-700">
                        {formatWeightKgOrG(organizedTotalG)}
                      </strong>
                    </span>
                  </div>
                  {collapsedOrganized ? (
                    <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
                  ) : (
                    <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
                  )}
                </button>

                {!collapsedOrganized && (
                  <div className="p-3.5">
                    {organizedProjects.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/50 py-8 text-center text-xs text-slate-400">
                        暂无已完成项目。对下方原始项目进行「重命名」或「多盘合并」后，将自动归入此处。
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                        {organizedProjects.map((proj) => (
                          <ActiveProjectCard
                            key={proj.id}
                            proj={proj}
                            mergeMode={mergeMode}
                            checked={selectedIds.includes(proj.id)}
                            onClick={() => {
                              if (mergeMode) toggleSelect(proj.id);
                              else setDetailProjectId(proj.id);
                            }}
                            onRename={() => setRenameTarget({ id: proj.id, name: proj.name })}
                            onDelete={() => setDeleteTarget({ id: proj.id, name: proj.name })}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </section>
            )}

            {/* 分区 2：原始项目（打印完成自动建档，尚未合并或重命名） */}
            {(categoryFilter === 'all' || categoryFilter === 'raw') && (
              <section className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white/80 shadow-xs">
                <button
                  type="button"
                  onClick={() => setCollapsedRaw((v) => !v)}
                  className="flex w-full items-center justify-between gap-2 bg-slate-50/90 px-4 py-3 text-left transition hover:bg-slate-100/80"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1 rounded-lg bg-slate-200/90 px-2.5 py-0.5 text-xs font-bold text-slate-700">
                      <FolderOpen className="h-3.5 w-3.5" />
                      原始项目
                    </span>
                    <span className="text-xs font-semibold text-slate-700">
                      {rawProjects.length} 个项目
                    </span>
                    <span className="text-xs text-slate-500">
                      · 累计消耗{' '}
                      <strong className="font-mono text-slate-700">
                        {formatWeightKgOrG(rawTotalG)}
                      </strong>
                    </span>
                  </div>
                  {collapsedRaw ? (
                    <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
                  ) : (
                    <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
                  )}
                </button>

                {!collapsedRaw && (
                  <div className="p-3.5">
                    {rawProjects.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/50 py-8 text-center text-xs text-slate-400">
                        所有原始打印记录均已整理完毕。
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                        {rawProjects.map((proj) => (
                          <ActiveProjectCard
                            key={proj.id}
                            proj={proj}
                            mergeMode={mergeMode}
                            checked={selectedIds.includes(proj.id)}
                            onClick={() => {
                              if (mergeMode) toggleSelect(proj.id);
                              else setDetailProjectId(proj.id);
                            }}
                            onMergeInto={
                              organizedProjects.length > 0
                                ? () => openMergeIntoDialog([proj.id])
                                : undefined
                            }
                            onRename={() => setRenameTarget({ id: proj.id, name: proj.name })}
                            onDelete={() => setDeleteTarget({ id: proj.id, name: proj.name })}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </section>
            )}
          </div>
        ))}

      {/* 回收站视图 */}
      {viewMode === 'trash' && (
        <div className="space-y-3">
          {loadingTrash ? (
            <div className="rounded-2xl border border-slate-200 bg-white py-14 text-center text-sm text-slate-400">
              正在加载回收站...
            </div>
          ) : trashedProjects.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-200 bg-white py-14 text-center text-sm text-slate-400">
              回收站为空。已删除的打印项目会暂存于此，7 天后自动永久清除。
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {trashedProjects.map((proj) => {
                const fallbackBg = rgbaHexToCss(proj.material_summary[0]?.color_hex);
                return (
                  <div
                    key={proj.id}
                    onClick={() => setDetailProjectId(proj.id)}
                    className="flex cursor-pointer flex-col overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-xs transition hover:border-slate-300 hover:shadow-md"
                  >
                    <div className="flex gap-3 p-3.5">
                      <div className="relative h-20 w-20 shrink-0 overflow-hidden rounded-xl bg-slate-100 opacity-85 ring-1 ring-slate-200/70">
                        {proj.cover_thumbnail ? (
                          <img
                            src={proj.cover_thumbnail}
                            alt={proj.name}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div
                            className="flex h-full w-full items-center justify-center text-white/90"
                            style={{ backgroundColor: fallbackBg }}
                          >
                            <Layers className="h-7 w-7 opacity-80" />
                          </div>
                        )}
                      </div>

                      <div className="flex min-w-0 flex-1 flex-col justify-between">
                        <div>
                          <h3 className="line-clamp-1 text-sm font-semibold text-slate-800">
                            {proj.name}
                          </h3>
                          <span className="mt-1 inline-flex items-center rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-700 ring-1 ring-amber-200/70">
                            {formatRemainingDays(proj.expires_at)}
                          </span>
                        </div>

                        <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-slate-500">
                          <span className="font-semibold text-slate-700">共 {proj.total_used_g}g</span>
                          <span>{proj.job_count} 盘</span>
                          <span className="inline-flex items-center gap-0.5">
                            <Clock className="h-3 w-3" />
                            {formatDuration(proj.total_duration_sec)}
                          </span>
                        </div>

                        <div className="mt-0.5 truncate text-[11px] text-slate-400">
                          删除于 {formatDateTime(proj.deleted_at)}
                        </div>
                      </div>
                    </div>

                    <div
                      className="flex items-center justify-end gap-2 border-t border-slate-100 bg-slate-50/70 px-3.5 py-2"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => void handleRestore({ id: proj.id, name: proj.name })}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700 ring-1 ring-emerald-200 transition hover:bg-emerald-100 disabled:opacity-50"
                      >
                        <RotateCcw className="h-3 w-3" />
                        恢复
                      </button>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => setPermanentDeleteTarget({ id: proj.id, name: proj.name })}
                        className="inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-xs font-medium text-rose-600 ring-1 ring-rose-200 transition hover:bg-rose-50 disabled:opacity-50"
                      >
                        <Trash2 className="h-3 w-3" />
                        彻底删除
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* 底部多选合并浮动条 */}
      {viewMode === 'active' && mergeMode && (
        <div className="fixed bottom-20 left-4 right-4 z-40 mx-auto flex max-w-xl flex-wrap items-center justify-between gap-2 rounded-2xl bg-slate-900 px-4 py-3 text-white shadow-xl sm:bottom-6">
          <span className="text-xs">已选择 {selectedIds.length} 个项目</span>
          <div className="flex items-center gap-2">
            {organizedProjects.length > 0 && (
              <button
                type="button"
                disabled={
                  selectedIds.length < 1 ||
                  organizedProjects.every((p) => selectedIds.includes(p.id))
                }
                onClick={() => openMergeIntoDialog(selectedIds)}
                className="inline-flex items-center gap-1 rounded-xl bg-sky-500 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-sky-400 disabled:opacity-40"
              >
                <FolderInput className="h-3.5 w-3.5" />
                并入已有项目
              </button>
            )}
            <button
              type="button"
              disabled={selectedIds.length < 2}
              onClick={openMergeDialog}
              className="rounded-xl bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-400 disabled:opacity-40"
            >
              合并为新项目
            </button>
          </div>
        </div>
      )}

      {/* 并入已有已完成项目弹窗 */}
      <Modal
        open={Boolean(mergeIntoSourceIds)}
        title="并入已完成项目"
        onClose={() => {
          setMergeIntoSourceIds(null);
          setMergeIntoTargetId(null);
        }}
      >
        {mergeIntoSourceIds && (
          <form onSubmit={confirmMergeInto} className="space-y-4 text-xs">
            <p className="text-slate-600">
              将选中的{' '}
              <strong className="text-slate-900">{mergeIntoSourceIds.length}</strong>{' '}
              个项目下的分盘打印记录并入下方所选「已完成项目」，耗材克数与耗时将自动累加到目标项目。
            </p>
            <div className="max-h-72 space-y-2 overflow-y-auto pr-0.5">
              {organizedProjects
                .filter((p) => !mergeIntoSourceIds.includes(p.id))
                .map((target) => {
                  const selected = mergeIntoTargetId === target.id;
                  return (
                    <button
                      key={target.id}
                      type="button"
                      onClick={() => setMergeIntoTargetId(target.id)}
                      className={`flex w-full items-center justify-between gap-3 rounded-xl border p-2.5 text-left transition ${
                        selected
                          ? 'border-emerald-500 bg-emerald-50/70 ring-1 ring-emerald-200'
                          : 'border-slate-200 bg-white hover:border-slate-300'
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <div className="h-10 w-10 shrink-0 overflow-hidden rounded-lg bg-slate-100 ring-1 ring-slate-200/70">
                          {target.cover_thumbnail ? (
                            <img
                              src={target.cover_thumbnail}
                              alt={target.name}
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <div
                              className="flex h-full w-full items-center justify-center text-white/90"
                              style={{
                                backgroundColor: rgbaHexToCss(target.material_summary[0]?.color_hex),
                              }}
                            >
                              <Layers className="h-4 w-4 opacity-80" />
                            </div>
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="truncate font-semibold text-slate-900">{target.name}</div>
                          <div className="text-[11px] text-slate-500">
                            当前 {target.job_count} 盘 · 共 {target.total_used_g}g
                          </div>
                        </div>
                      </div>
                      <span
                        className={`h-4 w-4 shrink-0 rounded-full border ${
                          selected
                            ? 'border-emerald-600 bg-emerald-600 ring-4 ring-emerald-100'
                            : 'border-slate-300 bg-white'
                        }`}
                      />
                    </button>
                  );
                })}
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => {
                  setMergeIntoSourceIds(null);
                  setMergeIntoTargetId(null);
                }}
                className="rounded-xl border border-slate-200 px-4 py-2 text-slate-600"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={submitting || !mergeIntoTargetId}
                className="rounded-xl bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {submitting ? '并入中...' : '确认并入'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* 合并确认弹窗 */}
      <Modal open={mergeDialogOpen} title="合并打印项目" onClose={() => setMergeDialogOpen(false)}>
        <form onSubmit={confirmMerge} className="space-y-4 text-xs">
          <p className="text-slate-600">
            将选中的 {selectedIds.length} 个项目下的所有分盘打印记录合并归档，耗材克数与时长将自动累加汇总。
          </p>
          <div>
            <label className="mb-1 block font-medium text-slate-700">合并后的项目名称</label>
            <input
              type="text"
              required
              autoFocus
              value={mergeName}
              onChange={(e) => setMergeName(e.target.value)}
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-emerald-500"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setMergeDialogOpen(false)}
              className="rounded-xl border border-slate-200 px-4 py-2 text-slate-600"
            >
              取消
            </button>
            <button
              type="submit"
              className="rounded-xl bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-700"
            >
              确认合并
            </button>
          </div>
        </form>
      </Modal>

      {/* 重命名弹窗 */}
      <Modal
        open={Boolean(renameTarget)}
        title="重命名打印项目"
        onClose={() => setRenameTarget(null)}
      >
        {renameTarget && (
          <form onSubmit={confirmRename} className="space-y-4 text-xs">
            <input
              type="text"
              required
              autoFocus
              value={renameTarget.name}
              onChange={(e) => setRenameTarget({ ...renameTarget, name: e.target.value })}
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-emerald-500"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRenameTarget(null)}
                className="rounded-xl border border-slate-200 px-4 py-2 text-slate-600"
              >
                取消
              </button>
              <button
                type="submit"
                className="rounded-xl bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-700"
              >
                保存名称
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* 删除项目确认弹窗（移入回收站，不退回耗材） */}
      <Modal
        open={Boolean(deleteTarget)}
        title="确认删除打印项目"
        onClose={() => setDeleteTarget(null)}
      >
        {deleteTarget && (
          <div className="space-y-4 text-xs">
            <p className="leading-relaxed text-slate-600">
              确认删除打印项目「<strong className="text-slate-900">{deleteTarget.name}</strong>」？
            </p>
            <p className="rounded-xl bg-slate-50 px-3 py-2 text-[11px] leading-relaxed text-slate-500">
              删除后该项目将移入回收站，保留 7 天后自动永久清除；已消耗的耗材余量不会退回。
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setDeleteTarget(null)}
                className="rounded-xl border border-slate-200 px-4 py-2 text-slate-600 hover:bg-slate-50"
              >
                取消
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void confirmSoftDelete()}
                className="rounded-xl bg-rose-600 px-4 py-2 font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
              >
                {submitting ? '删除中...' : '确认删除'}
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* 回收站内彻底删除确认弹窗 */}
      <Modal
        open={Boolean(permanentDeleteTarget)}
        title="确认彻底删除"
        onClose={() => setPermanentDeleteTarget(null)}
      >
        {permanentDeleteTarget && (
          <div className="space-y-4 text-xs">
            <p className="leading-relaxed text-slate-600">
              确认将「<strong className="text-slate-900">{permanentDeleteTarget.name}</strong>
              」从回收站彻底删除？此操作不可恢复。
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setPermanentDeleteTarget(null)}
                className="rounded-xl border border-slate-200 px-4 py-2 text-slate-600 hover:bg-slate-50"
              >
                取消
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void confirmPermanentDelete()}
                className="rounded-xl bg-rose-600 px-4 py-2 font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
              >
                {submitting ? '删除中...' : '彻底删除'}
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* 清空回收站确认弹窗 */}
      <Modal open={emptyTrashOpen} title="确认清空回收站" onClose={() => setEmptyTrashOpen(false)}>
        <div className="space-y-4 text-xs">
          <p className="leading-relaxed text-slate-600">
            确认彻底清除回收站中的全部{' '}
            <strong className="text-slate-900">{trashedProjects.length}</strong>{' '}
            个打印项目？此操作不可恢复，且不影响耗材库存余量。
          </p>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={() => setEmptyTrashOpen(false)}
              className="rounded-xl border border-slate-200 px-4 py-2 text-slate-600 hover:bg-slate-50"
            >
              取消
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void confirmEmptyTrash()}
              className="rounded-xl bg-rose-600 px-4 py-2 font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
            >
              {submitting ? '清空中...' : '确认清空'}
            </button>
          </div>
        </div>
      </Modal>

      {/* 项目详情抽屉 */}
      <ProjectDetailModal
        projectId={detailProjectId}
        hasOrganizedProjects={organizedProjects.length > 0}
        onClose={() => setDetailProjectId(null)}
        onRequestMergeInto={(projId) => openMergeIntoDialog([projId])}
        onRequestDeleteProject={(proj) => setDeleteTarget(proj)}
        onRequestRestoreProject={(proj) => void handleRestore(proj)}
        onRequestPermanentDeleteProject={(proj) => setPermanentDeleteTarget(proj)}
        onMutated={async (msg) => {
          await refreshAllAndTrash();
          onToast(msg);
        }}
      />
    </div>
  );
}

function ProjectDetailModal({
  projectId,
  hasOrganizedProjects,
  onClose,
  onRequestMergeInto,
  onRequestDeleteProject,
  onRequestRestoreProject,
  onRequestPermanentDeleteProject,
  onMutated,
}: {
  projectId: number | null;
  hasOrganizedProjects: boolean;
  onClose: () => void;
  onRequestMergeInto: (projectId: number) => void;
  onRequestDeleteProject: (proj: { id: number; name: string }) => void;
  onRequestRestoreProject: (proj: { id: number; name: string }) => void;
  onRequestPermanentDeleteProject: (proj: { id: number; name: string }) => void;
  onMutated: (msg: string) => Promise<void>;
}) {
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [editingUsage, setEditingUsage] = useState<{
    jobId: number;
    usageId: number;
    value: string;
  } | null>(null);
  const [confirmDeleteJob, setConfirmDeleteJob] = useState<{
    id: number;
    plate_name: string;
    isLastPlate: boolean;
  } | null>(null);
  const [deletingJob, setDeletingJob] = useState(false);

  React.useEffect(() => {
    if (!projectId) {
      setDetail(null);
      setConfirmDeleteJob(null);
      return;
    }
    setLoading(true);
    api.projects
      .get(projectId)
      .then((res) => setDetail(res.project))
      .finally(() => setLoading(false));
  }, [projectId]);

  async function reload() {
    if (!projectId) return;
    try {
      const res = await api.projects.get(projectId);
      setDetail(res.project);
    } catch {
      onClose();
    }
  }

  async function saveUsageEdit() {
    if (!editingUsage) return;
    const val = Number(editingUsage.value);
    if (!Number.isFinite(val) || val < 0) return;
    await api.projects.updateUsage(editingUsage.jobId, editingUsage.usageId, val);
    setEditingUsage(null);
    await reload();
    await onMutated('已修正单盘耗材用量并同步调整库存余量');
  }

  async function handleDetach(jobId: number) {
    await api.projects.detachJob(jobId, {});
    await reload();
    await onMutated('已将该分盘拆出为独立项目');
  }

  async function executeDeleteJob() {
    if (!confirmDeleteJob) return;
    setDeletingJob(true);
    try {
      const res = await api.projects.deleteJob(confirmDeleteJob.id);
      setConfirmDeleteJob(null);
      if (res.project_deleted) {
        onClose();
        await onMutated('已将该项目移入回收站（7 天后自动清除）');
      } else {
        await reload();
        await onMutated('已删除分盘记录');
      }
    } finally {
      setDeletingJob(false);
    }
  }

  const isTrashed = Boolean(detail?.deleted_at);

  return (
    <>
      <Modal
        open={projectId !== null}
        title={detail ? detail.name : '项目详情'}
        onClose={onClose}
        maxWidth="max-w-2xl"
      >
        {loading || !detail ? (
          <div className="py-10 text-center text-sm text-slate-400">正在加载项目明细...</div>
        ) : (
          <div className="space-y-4 text-xs">
            {/* 回收站状态横幅 */}
            {isTrashed && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-amber-900">
                <div>
                  <div className="font-semibold">该项目当前位于回收站</div>
                  <div className="text-[11px] text-amber-700">
                    删除于 {formatDateTime(detail.deleted_at)} · {formatRemainingDays(detail.expires_at)}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onRequestRestoreProject({ id: detail.id, name: detail.name })}
                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-700"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    恢复项目
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onRequestPermanentDeleteProject({ id: detail.id, name: detail.name })
                    }
                    className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-white px-3 py-1.5 font-semibold text-rose-600 hover:bg-rose-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    彻底删除
                  </button>
                </div>
              </div>
            )}

            {/* 汇总头部 */}
            <div className="grid grid-cols-3 gap-2.5 rounded-xl bg-slate-50 p-3">
              <div>
                <div className="text-slate-400">项目总耗材</div>
                <div className="mt-0.5 text-lg font-bold text-emerald-700">
                  {detail.total_used_g}g
                </div>
              </div>
              <div>
                <div className="text-slate-400">打印盘数</div>
                <div className="mt-0.5 text-lg font-bold text-slate-900">
                  {detail.job_count} 盘
                  {detail.failed_count > 0 && (
                    <span className="ml-1 text-xs font-normal text-amber-600">
                      ({detail.failed_count} 未完成)
                    </span>
                  )}
                </div>
              </div>
              <div>
                <div className="text-slate-400">累计耗时</div>
                <div className="mt-0.5 text-lg font-bold text-slate-900">
                  {formatDuration(detail.total_duration_sec)}
                </div>
              </div>
            </div>

            {/* 按耗材汇总 */}
            <div>
              <div className="mb-1.5 font-semibold text-slate-700">耗材总消耗汇总</div>
              <div className="space-y-1.5">
                {detail.material_summary.map((m, idx) => (
                  <div
                    key={`${m.spool_id ?? idx}-${m.material}`}
                    className="flex items-center justify-between rounded-xl border border-slate-100 px-3 py-2"
                  >
                    <div className="flex items-center gap-2">
                      <SpoolSwatch colorHex={m.color_hex} size="sm" />
                      <span className="font-medium text-slate-800">
                        {m.spool_code ? `${m.spool_code} · ` : ''}
                        {m.material}
                        {m.color_name ? ` · ${m.color_name}` : ''}
                      </span>
                    </div>
                    <span className="font-mono font-semibold text-slate-900">{m.used_g}g</span>
                  </div>
                ))}
              </div>
            </div>

            {/* 分盘明细列表 */}
            <div>
              <div className="mb-1.5 font-semibold text-slate-700">包含的分盘打印记录</div>
              <div className="space-y-2.5">
                {detail.jobs.map((job) => (
                  <div key={job.id} className="rounded-xl border border-slate-200 p-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        {job.thumbnail && (
                          <img
                            src={job.thumbnail}
                            alt={job.plate_name}
                            className="h-12 w-12 rounded-lg object-cover ring-1 ring-slate-200"
                          />
                        )}
                        <div>
                          <div className="font-semibold text-slate-900">{job.plate_name}</div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                            <span>{job.printer_name}</span>
                            <span>·</span>
                            <span>{formatDuration(job.duration_sec)}</span>
                            <span>·</span>
                            <span>{formatDateTime(job.finished_at)}</span>
                            <span
                              className={`rounded px-1.5 py-0.5 font-medium ${
                                job.status === 'finished'
                                  ? 'bg-emerald-50 text-emerald-700'
                                  : 'bg-amber-50 text-amber-700'
                              }`}
                            >
                              {job.status === 'finished'
                                ? '已完成'
                                : `${job.status === 'cancelled' ? '已取消' : '失败'} (${job.progress_pct}%)`}
                            </span>
                          </div>
                        </div>
                      </div>

                      {!isTrashed && (
                        <div className="flex items-center gap-1">
                          {detail.jobs.length > 1 && (
                            <button
                              type="button"
                              onClick={() => handleDetach(job.id)}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-[11px] text-slate-600 hover:bg-slate-50"
                              title="拆出为独立项目"
                            >
                              <Scissors className="h-3 w-3" />
                              拆出
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              setConfirmDeleteJob({
                                id: job.id,
                                plate_name: job.plate_name,
                                isLastPlate: detail.jobs.length <= 1,
                              })
                            }
                            className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                            title="删除该盘"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      )}
                    </div>

                    {/* 单盘耗材明细与克数修正 */}
                    <div className="mt-2.5 space-y-1 border-t border-slate-100 pt-2">
                      {job.usages.map((u) => {
                        const isEditing =
                          !isTrashed &&
                          editingUsage?.jobId === job.id &&
                          editingUsage?.usageId === u.id;
                        return (
                          <div key={u.id} className="flex items-center justify-between gap-2 text-xs">
                            <div className="flex items-center gap-2 text-slate-700">
                              <span
                                className="h-2.5 w-2.5 rounded-full border border-slate-300"
                                style={{ backgroundColor: rgbaHexToCss(u.color_hex) }}
                              />
                              <span>
                                {u.spool_code ? `${u.spool_code} ` : ''}
                                {u.material}
                                {u.color_name ? ` · ${u.color_name}` : ''}
                              </span>
                              <span className="text-[11px] text-slate-400">
                                ({u.ams_name} / 槽位{u.slot_id})
                              </span>
                            </div>

                            {isEditing ? (
                              <div className="flex items-center gap-1">
                                <input
                                  type="number"
                                  step="0.1"
                                  min={0}
                                  value={editingUsage.value}
                                  onChange={(e) =>
                                    setEditingUsage({ ...editingUsage, value: e.target.value })
                                  }
                                  className="w-16 rounded border border-emerald-400 px-1.5 py-0.5 font-mono text-xs"
                                />
                                <button
                                  type="button"
                                  onClick={saveUsageEdit}
                                  className="rounded bg-emerald-600 px-2 py-0.5 text-[11px] text-white"
                                >
                                  保存
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingUsage(null)}
                                  className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600"
                                >
                                  取消
                                </button>
                              </div>
                            ) : isTrashed ? (
                              <span className="font-mono font-medium text-slate-800">
                                {u.used_g}g
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() =>
                                  setEditingUsage({
                                    jobId: job.id,
                                    usageId: u.id,
                                    value: String(u.used_g),
                                  })
                                }
                                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono font-medium text-slate-800 hover:bg-slate-100"
                                title="点击修正实际消耗克数"
                              >
                                {u.used_g}g
                                <Pencil className="h-3 w-3 text-slate-400" />
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* 底部操作按钮：原始项目支持一键并入已完成项目 + 删除整项 */}
            {!isTrashed && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
                <div>
                  {!detail.is_organized && hasOrganizedProjects && (
                    <button
                      type="button"
                      onClick={() => onRequestMergeInto(detail.id)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-700 transition hover:bg-emerald-100"
                    >
                      <FolderInput className="h-3.5 w-3.5" />
                      并入已完成项目
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => onRequestDeleteProject({ id: detail.id, name: detail.name })}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-semibold text-rose-600 transition hover:bg-rose-100"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  删除此项目
                </button>
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* 删除分盘确认弹窗（绝不退回耗材） */}
      <Modal
        open={Boolean(confirmDeleteJob)}
        title="确认删除分盘记录"
        onClose={() => setConfirmDeleteJob(null)}
      >
        {confirmDeleteJob && (
          <div className="space-y-4 text-xs">
            <p className="leading-relaxed text-slate-600">
              确认删除分盘「<strong className="text-slate-900">{confirmDeleteJob.plate_name}</strong>
              」？
            </p>
            <p className="rounded-xl bg-slate-50 px-3 py-2 text-[11px] leading-relaxed text-slate-500">
              {confirmDeleteJob.isLastPlate
                ? '该分盘是此项目的唯一记录，确认后整个项目将移入回收站（保留 7 天后自动永久清除），不会退回耗材库存余量。'
                : '确认后将移除此分盘记录，已消耗的耗材库存余量不会退回。'}
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={deletingJob}
                onClick={() => setConfirmDeleteJob(null)}
                className="rounded-xl border border-slate-200 px-4 py-2 text-slate-600 hover:bg-slate-50"
              >
                取消
              </button>
              <button
                type="button"
                disabled={deletingJob}
                onClick={() => void executeDeleteJob()}
                className="rounded-xl bg-rose-600 px-4 py-2 font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
              >
                {deletingJob ? '删除中...' : '确认删除'}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </>
  );
}

function ActiveProjectCard({
  proj,
  mergeMode,
  checked,
  onClick,
  onMergeInto,
  onRename,
  onDelete,
}: {
  proj: ProjectSummary;
  mergeMode: boolean;
  checked: boolean;
  onClick: () => void;
  onMergeInto?: () => void;
  onRename: () => void;
  onDelete: () => void;
}) {
  const fallbackBg = rgbaHexToCss(proj.material_summary[0]?.color_hex);

  return (
    <div
      onClick={onClick}
      className={`group flex cursor-pointer flex-col overflow-hidden rounded-2xl border bg-white shadow-xs transition ${
        checked
          ? 'border-emerald-500 ring-2 ring-emerald-200'
          : 'border-slate-200/80 hover:border-emerald-300 hover:shadow-md'
      }`}
    >
      <div className="flex gap-3 p-3.5">
        {/* 模型缩略图 */}
        <div className="relative h-20 w-20 shrink-0 overflow-hidden rounded-xl bg-slate-100 ring-1 ring-slate-200/70">
          {proj.cover_thumbnail ? (
            <img src={proj.cover_thumbnail} alt={proj.name} className="h-full w-full object-cover" />
          ) : (
            <div
              className="flex h-full w-full items-center justify-center text-white/90"
              style={{ backgroundColor: fallbackBg }}
            >
              <Layers className="h-7 w-7 opacity-80" />
            </div>
          )}
          {mergeMode && (
            <div className="absolute left-1.5 top-1.5 rounded bg-white/90 p-0.5 text-emerald-600 shadow">
              {checked ? (
                <CheckSquare className="h-4 w-4" />
              ) : (
                <Square className="h-4 w-4 text-slate-400" />
              )}
            </div>
          )}
        </div>

        {/* 基本统计 */}
        <div className="flex min-w-0 flex-1 flex-col justify-between">
          <div className="flex items-start justify-between gap-1">
            <h3 className="line-clamp-2 text-sm font-semibold text-slate-900">{proj.name}</h3>
            {!mergeMode && (
              <div className="flex shrink-0 items-center gap-0.5">
                {onMergeInto && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onMergeInto();
                    }}
                    className="rounded-lg p-1 text-emerald-600 hover:bg-emerald-50 hover:text-emerald-700"
                    title="并入已有已完成项目"
                  >
                    <FolderInput className="h-3.5 w-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onRename();
                  }}
                  className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                  title="重命名项目"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDelete();
                  }}
                  className="rounded-lg p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                  title="删除项目（移入回收站）"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>

          <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500">
            <span className="font-semibold text-emerald-700">共 {proj.total_used_g}g</span>
            <span>
              {proj.job_count} 盘
              {proj.failed_count > 0 && (
                <span className="ml-0.5 text-amber-600">({proj.failed_count} 未完)</span>
              )}
            </span>
            <span className="inline-flex items-center gap-0.5">
              <Clock className="h-3 w-3" />
              {formatDuration(proj.total_duration_sec)}
            </span>
          </div>

          <div className="mt-1 truncate text-[11px] text-slate-400">
            {proj.printer_names.join(' / ')} · {formatDateTime(proj.last_printed_at)}
          </div>
        </div>
      </div>

      {/* 耗材汇总胶囊 */}
      {proj.material_summary.length > 0 && (
        <div className="flex flex-wrap gap-1.5 border-t border-slate-100 bg-slate-50/60 px-3.5 py-2">
          {proj.material_summary.map((m, idx) => (
            <span
              key={`${m.spool_id ?? idx}-${m.material}`}
              className="inline-flex items-center gap-1 rounded-full bg-white px-2 py-0.5 text-[11px] text-slate-700 ring-1 ring-slate-200/80"
            >
              <span
                className="h-2.5 w-2.5 rounded-full border border-slate-300"
                style={{ backgroundColor: rgbaHexToCss(m.color_hex) }}
              />
              {m.spool_code ? `${m.spool_code} ` : ''}
              {m.material}
              {m.color_name ? ` · ${m.color_name}` : ''} <strong>{m.used_g}g</strong>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
