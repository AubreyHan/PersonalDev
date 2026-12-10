import React, { useEffect, useState } from 'react';
import { AlertTriangle, RotateCcw, Scale, Trash2 } from 'lucide-react';
import { api, type Spool, type SpoolRecentJob, type WeightLog } from '../api/client';
import { Modal, SpoolSwatch, StatusBadge } from './SpoolSwatch';
import { formatDateTime, WEIGHT_REASON_LABEL } from '../constants/presets';

export function SpoolDetailModal({
  spoolId,
  onClose,
  onMutated,
}: {
  spoolId: number | null;
  onClose: () => void;
  onMutated: (msg: string) => Promise<void>;
}) {
  const [spool, setSpool] = useState<Spool | null>(null);
  const [logs, setLogs] = useState<WeightLog[]>([]);
  const [jobs, setJobs] = useState<SpoolRecentJob[]>([]);
  const [loading, setLoading] = useState(false);
  const [calMode, setCalMode] = useState<'net' | 'gross'>('net');
  const [calWeight, setCalWeight] = useState('');
  const [grossWeight, setGrossWeight] = useState('');
  const [tareWeight, setTareWeight] = useState('250');
  const [colorName, setColorName] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmManualEmpty, setConfirmManualEmpty] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    setConfirmManualEmpty(false);
    setActionError(null);
    if (!spoolId) {
      setSpool(null);
      return;
    }
    setLoading(true);
    api.spools
      .get(spoolId)
      .then((res) => {
        setSpool(res.spool);
        setLogs(res.weight_logs);
        setJobs(res.recent_jobs);
        const tare = res.spool.tare_weight_g ?? 250;
        setCalWeight(String(res.spool.remaining_weight_g));
        setTareWeight(String(tare));
        setGrossWeight(String(Math.round((res.spool.remaining_weight_g + tare) * 100) / 100));
        setCalMode('net');
        setColorName(res.spool.color_name ?? '');
        setNotes(res.spool.notes ?? '');
      })
      .finally(() => setLoading(false));
  }, [spoolId]);

  async function reloadDetail() {
    if (!spoolId) return;
    setConfirmManualEmpty(false);
    setActionError(null);
    const res = await api.spools.get(spoolId);
    setSpool(res.spool);
    setLogs(res.weight_logs);
    setJobs(res.recent_jobs);
    const tare = res.spool.tare_weight_g ?? 250;
    setCalWeight(String(res.spool.remaining_weight_g));
    setTareWeight(String(tare));
    setGrossWeight(String(Math.round((res.spool.remaining_weight_g + tare) * 100) / 100));
    setColorName(res.spool.color_name ?? '');
    setNotes(res.spool.notes ?? '');
  }

  const computedGrossNet = Math.max(
    0,
    Math.round(((Number(grossWeight) || 0) - (Number(tareWeight) || 0)) * 100) / 100,
  );

  async function handleCalibrate() {
    if (!spool) return;
    const tareNum = Number(tareWeight);
    const val = calMode === 'gross' ? computedGrossNet : Number(calWeight);
    if (!Number.isFinite(val)) return;
    setBusy(true);
    try {
      await api.spools.update(spool.id, {
        remaining_weight_g: val,
        ...(Number.isFinite(tareNum) && tareNum >= 0 ? { tare_weight_g: tareNum } : {}),
        color_name: colorName.trim(),
        notes,
      });
      await reloadDetail();
      await onMutated(
        calMode === 'gross'
          ? `已按毛重去皮校准为 ${val}g，并同步回溯更新初始容量与历史余量`
          : '已保存余量校准并同步回溯更新历史余量',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmFull() {
    if (!spool) return;
    setBusy(true);
    try {
      await api.spools.update(spool.id, { confirm_weight: true });
      await reloadDetail();
      await onMutated(`已确认 ${spool.spool_code} 为满卷 (${spool.remaining_weight_g}g)`);
    } finally {
      setBusy(false);
    }
  }

  async function handleReconcileEmpty() {
    if (!spool) return;
    if (
      !window.confirm(
        `确认 ${spool.spool_code} 已彻底物理用完？\n系统将把余量置零、移入「已用完」页面，并按历次打印消耗反向回溯重算历史余量直至初始入库容量。`,
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      const res = await api.spools.reconcileEmpty(spool.id);
      await reloadDetail();
      await onMutated(
        res.already_reconciled
          ? `${spool.spool_code} 已完成过终盘纠偏`
          : `已归零移入「已用完」并回溯纠偏：初始容量 ${res.old_initial_weight_g}g → ${res.new_initial_weight_g}g`,
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleDismissRunout() {
    if (!spool) return;
    setBusy(true);
    try {
      await api.spools.update(spool.id, { dismiss_runout: true });
      await reloadDetail();
      await onMutated(`已忽略 ${spool.spool_code} 的断料标记，保留当前余量与历史台账`);
    } finally {
      setBusy(false);
    }
  }

  async function handleForceManualEmpty() {
    if (!spool) return;
    setBusy(true);
    setActionError(null);
    try {
      const res = await api.spools.reconcileEmpty(spool.id, { forceManualRunout: true });
      setConfirmManualEmpty(false);
      await reloadDetail();
      await onMutated(
        res.already_reconciled
          ? `${spool.spool_code} 已完成过终盘纠偏`
          : `已手动强制归零移入「已用完」并回溯纠偏：初始容量 ${res.old_initial_weight_g}g → ${res.new_initial_weight_g}g`,
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '强制归零纠偏失败');
    } finally {
      setBusy(false);
    }
  }

  async function handleAlignAms() {
    if (!spool) return;
    setBusy(true);
    try {
      await api.spools.update(spool.id, { align_with_ams: true });
      await reloadDetail();
      await onMutated('已按 AMS 估算对齐并同步回溯更新历史余量');
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleEmpty() {
    if (!spool) return;
    setBusy(true);
    try {
      const nextStatus = spool.status === 'empty' ? 'opened' : 'empty';
      await api.spools.update(spool.id, { status: nextStatus });
      await reloadDetail();
      await onMutated(
        nextStatus === 'empty'
          ? '已移入「已用完」页面（不会因空盘留在 AMS 而复活）'
          : '已恢复至「耗材库」（状态：已拆封）',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete() {
    if (!spool) return;
    if (!window.confirm(`确认永久删除 ${spool.spool_code}？历史打印项目汇总不会丢失。`)) return;
    setBusy(true);
    try {
      await api.spools.delete(spool.id);
      onClose();
      await onMutated(`已删除 ${spool.spool_code}`);
    } finally {
      setBusy(false);
    }
  }

  const nominalBase = spool ? (spool.nominal_weight_g > 0 ? spool.nominal_weight_g : 1000) : 1000;

  return (
    <Modal
      open={spoolId !== null}
      title={spool ? `${spool.spool_code} 耗材详情` : '加载中...'}
      onClose={onClose}
      maxWidth="max-w-xl"
    >
      {loading || !spool ? (
        <div className="py-10 text-center text-sm text-slate-400">正在加载耗材档案...</div>
      ) : (
        <div className="space-y-4 text-xs">
          <div className="flex items-center justify-between rounded-xl bg-slate-50 p-3.5">
            <div className="flex items-center gap-3">
              <SpoolSwatch
                colorHex={spool.color_hex}
                percent={spool.status === 'empty' ? 0 : (spool.remaining_weight_g / nominalBase) * 100}
                isNegative={spool.remaining_weight_g < 0}
                size="lg"
              />
              <div>
                <div className="text-base font-bold text-slate-900">
                  {spool.brand} {spool.sub_brand || spool.material}
                </div>
                <div className="mt-0.5 text-slate-500">
                  {spool.color_name
                    ? `${spool.color_name} (#${spool.color_hex.slice(0, 6)})`
                    : `#${spool.color_hex.slice(0, 6)}`}{' '}
                  · {spool.diameter_mm}mm ·{' '}
                  {spool.loc_printer !== '无'
                    ? `${spool.loc_printer} / ${spool.loc_ams} / 槽位${spool.loc_slot}`
                    : '位置：无 / 无 / 无'}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                  <span>
                    入库初始容量（已纠偏）：<strong className="text-slate-800">{spool.initial_weight_g}g</strong>
                  </span>
                  <span>·</span>
                  <span>出厂标称：{nominalBase}g</span>
                </div>
              </div>
            </div>
            <StatusBadge status={spool.status} />
          </div>

          {/* 方案 A：打印机报断料/用完后的待确认卡片（防卡料剪断误清零） */}
          {spool.status !== 'empty' && spool.runout_confirmed === 1 && (
            <div className="space-y-2 rounded-xl border border-rose-200 bg-rose-50/90 p-3.5 text-rose-900">
              <div className="font-semibold">
                打印机已于 {formatDateTime(spool.runout_confirmed_at)} 上报该卷断料/用完（待确认）
              </div>
              <p className="text-[11px] leading-relaxed text-rose-800/90">
                系统已照常记录本截实际消耗，尚未自动清零。若整卷确实物理用尽，请点确认归零并回溯初始容量；若仅为卡料剪断，点「剪断误报」或重新理顺装回 AMS 将自动清除此标记，台账不受影响。
              </p>
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleReconcileEmpty}
                  className="rounded-lg bg-rose-600 px-3 py-1.5 font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                >
                  确认物理用完（归零并回溯纠偏）
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleDismissRunout}
                  className="rounded-lg border border-rose-200 bg-white px-3 py-1.5 font-medium text-rose-700 hover:bg-rose-100/60 disabled:opacity-50"
                >
                  卡料剪断 / 非用完（忽略）
                </button>
              </div>
            </div>
          )}

          {/* 称重校准与 AMS 对齐 */}
          <div className="space-y-2.5 rounded-xl border border-slate-200 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 font-semibold text-slate-800">
                <Scale className="h-3.5 w-3.5 text-emerald-600" />
                余量校准与回溯纠偏
              </span>
              <div className="inline-flex rounded-lg bg-slate-100 p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setCalMode('net')}
                  className={`rounded-md px-2 py-0.5 font-medium transition ${
                    calMode === 'net' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-500'
                  }`}
                >
                  直接填净重
                </button>
                <button
                  type="button"
                  onClick={() => setCalMode('gross')}
                  className={`rounded-md px-2 py-0.5 font-medium transition ${
                    calMode === 'gross' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-500'
                  }`}
                >
                  电子秤毛重去皮
                </button>
              </div>
            </div>

            {spool.weight_needs_verify === 1 && spool.status !== 'empty' && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-amber-50 px-2.5 py-2 text-[11px] text-amber-900">
                <span>
                  该卷首次由 AMS 识别，若是其他设备用过的旧料，可切换「电子秤毛重去皮」称重或等 AMS 首测自动回溯纠偏。
                </span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleConfirmFull}
                  className="shrink-0 rounded-lg bg-amber-600 px-2.5 py-1 font-semibold text-white hover:bg-amber-700"
                >
                  确认为满卷 ({Math.round(spool.remaining_weight_g)}g)
                </button>
              </div>
            )}

            {calMode === 'net' ? (
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="number"
                  step="0.5"
                  value={calWeight}
                  onChange={(e) => setCalWeight(e.target.value)}
                  className="w-28 rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono text-sm"
                />
                <span className="text-slate-500">g（保存时自动回溯修正初始容量与历史余量）</span>
                {spool.ams_remain_pct !== null && spool.status !== 'empty' && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleAlignAms}
                    className="ml-auto rounded-lg bg-amber-50 px-2.5 py-1.5 font-medium text-amber-800 ring-1 ring-amber-200 hover:bg-amber-100"
                  >
                    一键对齐 AMS ({spool.ams_remain_pct}% ≈ {spool.ams_est_g}g)
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-2 rounded-lg bg-slate-50 p-2.5">
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-1 block text-[11px] text-slate-500">整卷毛重 (电子秤读数 g)</label>
                    <input
                      type="number"
                      step="1"
                      min={0}
                      value={grossWeight}
                      onChange={(e) => setGrossWeight(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-sm"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-slate-500">空盘重量 (拓竹默认 250g)</label>
                    <input
                      type="number"
                      step="1"
                      min={0}
                      value={tareWeight}
                      onChange={(e) => setTareWeight(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-sm"
                    />
                  </div>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-500">自动去皮计算剩余净重（将同步回溯历史余量）：</span>
                  <span className="font-mono text-sm font-bold text-emerald-700">{computedGrossNet}g</span>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <input
                type="text"
                value={colorName}
                onChange={(e) => setColorName(e.target.value)}
                placeholder="颜色名称（如 岩石灰）"
                className="rounded-lg border border-slate-200 px-2.5 py-1.5 outline-none focus:border-emerald-500"
              />
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="备注信息（如防潮箱位置、实测流量等）"
                className="sm:col-span-2 rounded-lg border border-slate-200 px-2.5 py-1.5 outline-none focus:border-emerald-500"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="flex flex-wrap items-center gap-2">
                {spool.status === 'empty' ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleToggleEmpty}
                    className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 font-medium text-emerald-700 hover:bg-emerald-100"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    恢复至耗材库
                  </button>
                ) : spool.runout_confirmed === 1 ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleReconcileEmpty}
                    className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 font-medium text-amber-800 hover:bg-amber-100"
                    title="已收到打印机用完信号：置零移入已用完页面，并将初始容量回溯为累计消耗总量 a"
                  >
                    物理用完（归零并回溯纠偏）
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setActionError(null);
                      setConfirmManualEmpty((prev) => !prev);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50/70 px-2.5 py-1.5 font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-50"
                    title="尚未收到打印机自动用完信号；如已手动剪断尾料、打印完成恰好用尽或漏报断料信号，可二次确认后强制归零并回溯纠偏"
                  >
                    <AlertTriangle className="h-3.5 w-3.5" />
                    手动确认用完（强制归零纠偏）
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleDelete}
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-200 px-2.5 py-1.5 font-medium text-rose-600 hover:bg-rose-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  删除
                </button>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={handleCalibrate}
                className="rounded-lg bg-emerald-600 px-3.5 py-1.5 font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                保存修改
              </button>
            </div>

            {spool.status !== 'empty' && spool.runout_confirmed !== 1 && confirmManualEmpty && (
              <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                  <div className="space-y-1">
                    <div className="font-semibold">
                      二次确认：尚未收到打印机用完信号，确定将 {spool.spool_code} 强制归零？
                    </div>
                    <p className="text-[11px] leading-relaxed text-amber-900/90">
                      适用于手动剪断尾料、打印完成恰好耗尽或漏报断料信号的场景。确认后将把余量置为 0g、移入「已用完」页面，并按历史累计打印消耗反向回溯重算初始容量与历史余量（不会因空盘留在 AMS 而复活）。
                    </p>
                  </div>
                </div>
                <div className="mt-2.5 flex items-center justify-end gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setConfirmManualEmpty(false)}
                    className="rounded-lg border border-amber-300 bg-white px-2.5 py-1 font-medium text-amber-900 hover:bg-amber-100/60 disabled:opacity-50"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleForceManualEmpty}
                    className="rounded-lg bg-amber-600 px-3 py-1 font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
                  >
                    确认强制归零并移入「已用完」
                  </button>
                </div>
              </div>
            )}

            {actionError && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
                {actionError}
              </div>
            )}
          </div>

          {/* 工艺参数 */}
          <div className="grid grid-cols-3 gap-2 rounded-xl bg-slate-50 p-3 text-slate-600">
            <div>
              <div className="text-[11px] text-slate-400">推荐喷嘴温度</div>
              <div className="font-medium text-slate-800">
                {spool.nozzle_temp_min || spool.nozzle_temp_max
                  ? `${spool.nozzle_temp_min ?? '-'}~${spool.nozzle_temp_max ?? '-'}°C`
                  : '-'}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-400">热床 / 烘干</div>
              <div className="font-medium text-slate-800">
                {spool.bed_temp ? `${spool.bed_temp}°C` : '-'} /{' '}
                {spool.drying_temp ? `${spool.drying_temp}°C·${spool.drying_time_h ?? '-'}h` : '-'}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-400">
                {spool.status === 'empty' ? '用完归档时间' : '首次拆封'}
              </div>
              <div className="font-medium text-slate-800">
                {formatDateTime(spool.status === 'empty' ? spool.finished_at : spool.opened_at)}
              </div>
            </div>
          </div>

          {/* 最近重量流水 */}
          <div>
            <div className="mb-1.5 font-semibold text-slate-700">历史重量流水（已回溯对齐）</div>
            <div className="max-h-40 space-y-1 overflow-y-auto rounded-xl border border-slate-100 p-2">
              {logs.length === 0 ? (
                <div className="py-2 text-center text-slate-400">暂无记录</div>
              ) : (
                logs.map((l) => (
                  <div key={l.id} className="flex items-center justify-between rounded-lg px-2 py-1 hover:bg-slate-50">
                    <span className="text-slate-600">{WEIGHT_REASON_LABEL[l.reason] ?? l.reason}</span>
                    <div className="flex items-center gap-3 font-mono">
                      <span className={l.delta_g < 0 ? 'text-rose-600' : 'text-emerald-600'}>
                        {l.delta_g > 0 ? `+${l.delta_g}` : l.delta_g}g
                      </span>
                      <span className="text-slate-400">→ {l.after_weight_g}g</span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {jobs.length > 0 && (
            <div>
              <div className="mb-1.5 font-semibold text-slate-700">关联打印记录</div>
              <div className="max-h-32 space-y-1 overflow-y-auto rounded-xl border border-slate-100 p-2">
                {jobs.map((j) => (
                  <div key={j.usage_id} className="flex items-center justify-between px-2 py-1">
                    <span className="truncate text-slate-700">
                      {j.project_name} · {j.plate_name}
                    </span>
                    <span className="shrink-0 font-mono text-slate-500">-{j.used_g}g</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
