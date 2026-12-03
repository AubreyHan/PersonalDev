import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Droplets,
  Link2,
  Plus,
  RotateCcw,
  Scale,
  Search,
  Thermometer,
  Trash2,
} from 'lucide-react';
import {
  api,
  type AmsSlot,
  type Printer,
  type Spool,
  type SpoolRecentJob,
  type WeightLog,
} from '../api/client';
import { Modal, SpoolSwatch, StatusBadge } from '../components/SpoolSwatch';
import {
  COMMON_BRANDS,
  COMMON_COLORS,
  formatDateTime,
  MATERIAL_PRESETS,
  WEIGHT_REASON_LABEL,
} from '../constants/presets';

interface SpoolsPageProps {
  spools: Spool[];
  printers: Printer[];
  onRefresh: () => Promise<void>;
  onToast: (msg: string) => void;
}

export function SpoolsPage({ spools, printers, onRefresh, onToast }: SpoolsPageProps) {
  const [statusFilter, setStatusFilter] = useState<string>('active');
  const [materialFilter, setMaterialFilter] = useState<string>('');
  const [search, setSearch] = useState<string>('');
  const [showAmsBoard, setShowAmsBoard] = useState<boolean>(true);

  // Modals
  const [createOpen, setCreateOpen] = useState(false);
  const [bindTarget, setBindTarget] = useState<{ printer: Printer; amsName: string; slot: AmsSlot } | null>(null);
  const [detailSpoolId, setDetailSpoolId] = useState<number | null>(null);

  const materials = useMemo(() => {
    const set = new Set<string>();
    spools.forEach((s) => set.add(s.material));
    return Array.from(set).sort();
  }, [spools]);

  const filteredSpools = useMemo(() => {
    return spools.filter((s) => {
      if (statusFilter === 'active' && s.status === 'empty') return false;
      if (statusFilter !== 'all' && statusFilter !== 'active' && s.status !== statusFilter) return false;
      if (materialFilter && s.material !== materialFilter) return false;
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        const hay = `${s.spool_code} ${s.brand} ${s.material} ${s.sub_brand} ${s.color_name} ${s.loc_printer} ${s.loc_ams} ${s.notes}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [spools, statusFilter, materialFilter, search]);

  const stats = useMemo(() => {
    const active = spools.filter((s) => s.status !== 'empty');
    const inUse = active.filter((s) => s.status === 'in_use').length;
    const totalRemaining = active.reduce((acc, s) => acc + s.remaining_weight_g, 0);
    const driftCount = active.filter((s) => s.weight_drift_warning).length;
    return { activeCount: active.length, inUse, totalRemaining, driftCount };
  }, [spools]);

  const bindableNonOfficialSpools = useMemo(
    () => spools.filter((s) => s.status !== 'empty' && s.is_official === 0),
    [spools],
  );

  async function handleBindSlot(spoolId: number | null) {
    if (!bindTarget) return;
    try {
      await api.printers.bindSlot(
        bindTarget.printer.id,
        bindTarget.slot.ams_id,
        bindTarget.slot.slot_id,
        spoolId,
      );
      setBindTarget(null);
      await onRefresh();
      onToast(spoolId ? '已绑定非拓竹耗材到 AMS 槽位' : '已解除槽位绑定');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '绑定操作失败');
    }
  }

  return (
    <div className="space-y-4">
      {/* 顶部统计卡片 */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-2xl border border-slate-200/80 bg-white p-3.5 shadow-xs">
          <div className="text-xs text-slate-500">可用耗材卷</div>
          <div className="mt-1 text-2xl font-bold text-slate-900">{stats.activeCount}</div>
        </div>
        <div className="rounded-2xl border border-slate-200/80 bg-white p-3.5 shadow-xs">
          <div className="text-xs text-slate-500">当前在机 (AMS)</div>
          <div className="mt-1 text-2xl font-bold text-emerald-600">{stats.inUse}</div>
        </div>
        <div className="rounded-2xl border border-slate-200/80 bg-white p-3.5 shadow-xs">
          <div className="text-xs text-slate-500">总计余量</div>
          <div className="mt-1 text-2xl font-bold text-slate-900">
            {(stats.totalRemaining / 1000).toFixed(2)}
            <span className="ml-1 text-xs font-normal text-slate-400">kg</span>
          </div>
        </div>
        <div className="rounded-2xl border border-slate-200/80 bg-white p-3.5 shadow-xs">
          <div className="text-xs text-slate-500">余量偏差提醒</div>
          <div className={`mt-1 text-2xl font-bold ${stats.driftCount > 0 ? 'text-amber-600' : 'text-slate-400'}`}>
            {stats.driftCount}
          </div>
        </div>
      </div>

      {/* AMS 实时槽位看板 */}
      <div className="rounded-2xl border border-slate-200/80 bg-white shadow-xs">
        <button
          type="button"
          onClick={() => setShowAmsBoard((v) => !v)}
          className="flex w-full items-center justify-between px-4 py-3 text-left"
        >
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold text-slate-900">AMS 实时槽位看板</span>
            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600">
              {printers.length} 台设备
            </span>
          </div>
          {showAmsBoard ? (
            <ChevronUp className="h-4 w-4 text-slate-400" />
          ) : (
            <ChevronDown className="h-4 w-4 text-slate-400" />
          )}
        </button>

        {showAmsBoard && (
          <div className="border-t border-slate-100 px-4 py-3.5">
            {printers.length === 0 ? (
              <div className="rounded-xl bg-slate-50 p-4 text-center text-xs text-slate-500">
                暂未收到边缘采集端上报的打印机快照。部署 ESXi 采集端后，拓竹 P3C / AMS 3P 的 7 个槽位将自动在此实时显示。
              </div>
            ) : (
              <div className="space-y-4">
                {printers.map((printer) => (
                  <div key={printer.id} className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span
                          className={`h-2.5 w-2.5 rounded-full ${
                            printer.is_online ? 'bg-emerald-500 ring-4 ring-emerald-100' : 'bg-slate-300'
                          }`}
                        />
                        <span className="text-sm font-semibold text-slate-900">{printer.name}</span>
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-500">
                          {printer.model}
                        </span>
                        {printer.last_gcode_state && (
                          <span className="text-xs text-slate-400">{printer.last_gcode_state}</span>
                        )}
                      </div>
                      <span className="text-[11px] text-slate-400">
                        {printer.is_online ? '在线' : '离线'} · 更新于 {formatDateTime(printer.last_seen_at)}
                      </span>
                    </div>

                    {printer.ams_units.map((unit) => (
                      <div key={unit.ams_id} className="rounded-xl bg-slate-50/90 p-3">
                        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="font-medium text-slate-700">
                            {unit.name}（{unit.slot_count} 槽）
                          </span>
                          <div className="flex items-center gap-3 text-slate-500">
                            {unit.temp !== null && (
                              <span className="inline-flex items-center gap-1">
                                <Thermometer className="h-3.5 w-3.5 text-orange-500" />
                                {unit.temp}°C
                              </span>
                            )}
                            {unit.humidity !== null && (
                              <span className="inline-flex items-center gap-1">
                                <Droplets className="h-3.5 w-3.5 text-sky-500" />
                                湿度 {unit.humidity}
                              </span>
                            )}
                            {unit.dry_time ? (
                              <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-800">
                                烘干中 剩 {unit.dry_time}m
                              </span>
                            ) : null}
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
                          {unit.slots.map((slot) => {
                            const isManualCandidate = !slot.is_empty && slot.binding_mode !== 'auto_rfid';
                            return (
                              <button
                                key={slot.slot_id}
                                type="button"
                                onClick={() => {
                                  if (slot.spool && slot.binding_mode === 'auto_rfid') {
                                    setDetailSpoolId(slot.spool.id);
                                  } else if (isManualCandidate) {
                                    setBindTarget({ printer, amsName: unit.name, slot });
                                  }
                                }}
                                className={`flex flex-col items-start rounded-xl border p-2.5 text-left transition ${
                                  slot.is_empty
                                    ? 'cursor-default border-dashed border-slate-200 bg-white/50 text-slate-400'
                                    : slot.is_empty_spool_waiting_removal
                                      ? 'border-amber-300 bg-amber-50 hover:border-amber-400'
                                      : isManualCandidate
                                        ? 'border-sky-200 bg-white hover:border-sky-400 hover:shadow-xs'
                                        : 'border-slate-200 bg-white hover:border-emerald-400 hover:shadow-xs'
                                }`}
                              >
                                <div className="flex w-full items-center justify-between text-[11px]">
                                  <span className="font-semibold text-slate-500">槽位 {slot.slot_id}</span>
                                  {slot.is_empty_spool_waiting_removal ? (
                                    <span className="rounded bg-amber-200/80 px-1 text-[10px] font-medium text-amber-900">
                                      空盘待取
                                    </span>
                                  ) : slot.binding_mode === 'manual' ? (
                                    <span className="rounded bg-sky-100 px-1 text-[10px] font-medium text-sky-700">
                                      手绑
                                    </span>
                                  ) : slot.binding_mode === 'auto_rfid' ? (
                                    <span className="rounded bg-emerald-100 px-1 text-[10px] font-medium text-emerald-700">
                                      RFID
                                    </span>
                                  ) : !slot.is_empty ? (
                                    <span className="inline-flex items-center gap-0.5 rounded bg-amber-100 px-1 text-[10px] font-medium text-amber-800">
                                      <Link2 className="h-2.5 w-2.5" />
                                      待绑
                                    </span>
                                  ) : null}
                                </div>

                                {slot.is_empty ? (
                                  <div className="mt-3 text-xs text-slate-300">空槽</div>
                                ) : (
                                  <div className="mt-2 flex w-full items-center gap-2">
                                    <SpoolSwatch
                                      colorHex={slot.spool?.color_hex ?? slot.raw_color_hex}
                                      percent={
                                        slot.spool && slot.spool.initial_weight_g > 0
                                          ? (slot.spool.remaining_weight_g / slot.spool.initial_weight_g) * 100
                                          : slot.remain_pct !== null && slot.remain_pct >= 0
                                            ? slot.remain_pct
                                            : 100
                                      }
                                      isNegative={Boolean(slot.spool && slot.spool.remaining_weight_g < 0)}
                                      size="sm"
                                    />
                                    <div className="min-w-0 flex-1">
                                      <div className="truncate text-xs font-medium text-slate-900">
                                        {slot.spool
                                          ? slot.spool.sub_brand || slot.spool.material
                                          : slot.raw_material || '无 RFID 耗材'}
                                      </div>
                                      <div className="truncate text-[11px] text-slate-500">
                                        {slot.spool
                                          ? `${slot.spool.spool_code} · ${Math.round(slot.spool.remaining_weight_g)}g${
                                              slot.remain_pct !== null && slot.remain_pct >= 0
                                                ? ` · AMS ${slot.remain_pct}%`
                                                : ''
                                            }`
                                          : '点击绑定非拓竹'}
                                      </div>
                                    </div>
                                  </div>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* 筛选栏 + 录入按钮 */}
      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-1.5">
          {[
            { key: 'active', label: '全部可用' },
            { key: 'in_use', label: '使用中' },
            { key: 'opened', label: '已拆封' },
            { key: 'unopened', label: '未拆封' },
            { key: 'empty', label: '已用完' },
            { key: 'all', label: '全部' },
          ].map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setStatusFilter(tab.key)}
              className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                statusFilter === tab.key
                  ? 'bg-slate-900 text-white shadow-xs'
                  : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <div className="relative flex-1 sm:w-44">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜编号/颜色/位置..."
              className="w-full rounded-xl border border-slate-200 bg-white py-1.5 pl-8 pr-2.5 text-xs outline-none focus:border-emerald-500"
            />
          </div>
          {materials.length > 0 && (
            <select
              value={materialFilter}
              onChange={(e) => setMaterialFilter(e.target.value)}
              className="rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 outline-none focus:border-emerald-500"
            >
              <option value="">全部材质</option>
              {materials.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white shadow-xs transition hover:bg-emerald-700"
          >
            <Plus className="h-3.5 w-3.5" />
            录入非拓竹
          </button>
        </div>
      </div>

      {/* 耗材库存卡片网格 */}
      {filteredSpools.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-200 bg-white py-12 text-center text-sm text-slate-400">
          当前筛选条件下暂无耗材记录
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {filteredSpools.map((sp) => {
            const pct =
              sp.initial_weight_g > 0
                ? Math.min(100, Math.max(0, Math.round((sp.remaining_weight_g / sp.initial_weight_g) * 100)))
                : 0;
            const locText =
              sp.loc_printer !== '无'
                ? `${sp.loc_printer} / ${sp.loc_ams} / 槽位${sp.loc_slot}`
                : '无 / 无 / 无';

            return (
              <button
                key={sp.id}
                type="button"
                onClick={() => setDetailSpoolId(sp.id)}
                className="flex flex-col rounded-2xl border border-slate-200/80 bg-white p-4 text-left shadow-xs transition hover:border-emerald-300 hover:shadow-md"
              >
                <div className="flex w-full items-start justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-3">
                    <SpoolSwatch
                      colorHex={sp.color_hex}
                      percent={pct}
                      isNegative={sp.remaining_weight_g < 0}
                      size="md"
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-xs font-semibold text-slate-500">
                          {sp.spool_code}
                        </span>
                        <span className="truncate text-sm font-semibold text-slate-900">
                          {sp.brand} {sp.sub_brand || sp.material}
                        </span>
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                        <span>{sp.color_name || `#${sp.color_hex.slice(0, 6)}`}</span>
                        <span>·</span>
                        <span>{sp.diameter_mm}mm</span>
                        {sp.is_official === 1 ? (
                          <span className="rounded bg-emerald-50 px-1 text-[10px] text-emerald-700">
                            拓竹 RFID
                          </span>
                        ) : (
                          <span className="rounded bg-slate-100 px-1 text-[10px] text-slate-600">
                            手动录入
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <StatusBadge status={sp.status} />
                </div>

                <div className="mt-3 flex w-full items-center justify-between text-xs text-slate-600">
                  <span className="truncate font-medium">位置：{locText}</span>
                </div>

                {/* 余量进度条（支持负余量超额展示） */}
                <div className="mt-3 w-full">
                  <div className="mb-1 flex items-center justify-between gap-2 text-xs">
                    <span
                      className={`font-semibold ${
                        sp.remaining_weight_g < 0 ? 'text-rose-600' : 'text-slate-900'
                      }`}
                    >
                      {Math.round(sp.remaining_weight_g)}g
                      <span className="ml-1 font-normal text-slate-400">
                        / {Math.round(sp.initial_weight_g)}g
                      </span>
                      {sp.remaining_weight_g < 0 && (
                        <span className="ml-1.5 rounded bg-rose-50 px-1 py-0.5 text-[10px] font-medium text-rose-600 ring-1 ring-rose-200">
                          超额使用
                        </span>
                      )}
                    </span>
                    <div className="flex items-center gap-1.5">
                      {sp.ams_remain_pct !== null && (
                        <span
                          className="rounded bg-sky-50 px-1.5 py-0.5 text-[11px] font-medium text-sky-700"
                          title={`AMS 估算约 ${sp.ams_est_g ?? '-'}g`}
                        >
                          AMS {sp.ams_remain_pct}%
                        </span>
                      )}
                      <span className="font-medium text-slate-500">{pct}%</span>
                    </div>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                    <div
                      className={`h-full rounded-full transition-all ${
                        sp.remaining_weight_g < 0 || pct <= 15
                          ? 'bg-rose-500'
                          : pct <= 35
                            ? 'bg-amber-500'
                            : 'bg-emerald-500'
                      }`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>

                {(sp.weight_drift_warning || sp.weight_needs_verify === 1) && (
                  <div className="mt-2.5 flex items-center gap-1.5 rounded-lg bg-amber-50 px-2.5 py-1 text-[11px] text-amber-800">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    {sp.weight_drift_warning
                      ? `与 AMS 估算(${sp.ams_est_g}g)偏差 >15%，点此校准`
                      : '新识别卷待核实：旧料可点此毛重去皮，或待 AMS 首测自动纠偏'}
                  </div>
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* 弹窗 1：手工录入非拓竹耗材 */}
      <CreateSpoolModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={async (count) => {
          setCreateOpen(false);
          await onRefresh();
          onToast(`已成功录入 ${count} 卷非拓竹耗材`);
        }}
      />

      {/* 弹窗 2：无 RFID 槽位绑定非拓竹耗材 */}
      <Modal
        open={Boolean(bindTarget)}
        title={
          bindTarget
            ? `绑定槽位：${bindTarget.printer.name} / ${bindTarget.amsName} / 槽位 ${bindTarget.slot.slot_id}`
            : ''
        }
        onClose={() => setBindTarget(null)}
      >
        {bindTarget && (
          <div className="space-y-3">
            <div className="rounded-xl bg-slate-50 p-3 text-xs text-slate-600">
              设备上报该槽位为无 RFID 耗材（{bindTarget.slot.raw_material || '未知材质'}），请选择对应的手动录入耗材进行绑定，绑定后打印完毕将自动精准扣减余量。
            </div>

            {bindTarget.slot.binding_mode === 'manual' && (
              <button
                type="button"
                onClick={() => handleBindSlot(null)}
                className="w-full rounded-xl border border-rose-200 bg-rose-50 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100"
              >
                解除当前手动绑定（归位为 无/无/无）
              </button>
            )}

            {bindableNonOfficialSpools.length === 0 ? (
              <div className="py-6 text-center text-xs text-slate-400">
                暂无可绑定的非拓竹耗材，请先点击「录入非拓竹」添加。
              </div>
            ) : (
              <div className="max-h-72 space-y-2 overflow-y-auto">
                {bindableNonOfficialSpools.map((sp) => {
                  const isCurrent = bindTarget.slot.spool_id === sp.id;
                  return (
                    <button
                      key={sp.id}
                      type="button"
                      onClick={() => handleBindSlot(sp.id)}
                      className={`flex w-full items-center justify-between rounded-xl border p-3 text-left transition ${
                        isCurrent
                          ? 'border-emerald-400 bg-emerald-50/50'
                          : 'border-slate-200 hover:border-emerald-300 hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center gap-2.5">
                        <SpoolSwatch
                          colorHex={sp.color_hex}
                          percent={
                            sp.initial_weight_g > 0
                              ? (sp.remaining_weight_g / sp.initial_weight_g) * 100
                              : 100
                          }
                          isNegative={sp.remaining_weight_g < 0}
                          size="sm"
                        />
                        <div>
                          <div className="text-sm font-medium text-slate-900">
                            {sp.spool_code} · {sp.brand} {sp.sub_brand || sp.material}
                          </div>
                          <div className="text-xs text-slate-500">
                            {sp.color_name || sp.color_hex} · 余 {Math.round(sp.remaining_weight_g)}g
                          </div>
                        </div>
                      </div>
                      {isCurrent && <CheckCircle2 className="h-4 w-4 text-emerald-600" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* 弹窗 3：单卷详情与校准 */}
      <SpoolDetailModal
        spoolId={detailSpoolId}
        onClose={() => setDetailSpoolId(null)}
        onMutated={async (msg) => {
          await onRefresh();
          onToast(msg);
        }}
      />
    </div>
  );
}

function CreateSpoolModal({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (count: number) => Promise<void>;
}) {
  const defaultPreset = MATERIAL_PRESETS[0];
  const [brand, setBrand] = useState('eSUN');
  const [material, setMaterial] = useState(defaultPreset.material);
  const [subBrand, setSubBrand] = useState(defaultPreset.sub_brand);
  const [colorName, setColorName] = useState('哑光黑');
  const [colorHex, setColorHex] = useState('#1E293B');
  const [diameterMm, setDiameterMm] = useState(defaultPreset.diameter_mm);
  const [initialWeight, setInitialWeight] = useState(1000);
  const [tareWeight, setTareWeight] = useState(defaultPreset.tare_weight_g);
  const [status, setStatus] = useState<'unopened' | 'opened'>('unopened');
  const [quantity, setQuantity] = useState(1);
  const [nozzleMin, setNozzleMin] = useState(defaultPreset.nozzle_temp_min);
  const [nozzleMax, setNozzleMax] = useState(defaultPreset.nozzle_temp_max);
  const [bedTemp, setBedTemp] = useState(defaultPreset.bed_temp);
  const [dryingTemp, setDryingTemp] = useState(defaultPreset.drying_temp);
  const [dryingTimeH, setDryingTimeH] = useState(defaultPreset.drying_time_h);
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  function applyPreset(presetLabel: string) {
    const p = MATERIAL_PRESETS.find((item) => item.label === presetLabel);
    if (!p) return;
    setMaterial(p.material);
    setSubBrand(p.sub_brand);
    setDiameterMm(p.diameter_mm);
    setTareWeight(p.tare_weight_g);
    setNozzleMin(p.nozzle_temp_min);
    setNozzleMax(p.nozzle_temp_max);
    setBedTemp(p.bed_temp);
    setDryingTemp(p.drying_temp);
    setDryingTimeH(p.drying_time_h);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const res = await api.spools.create({
        brand,
        material,
        sub_brand: subBrand,
        color_name: colorName,
        color_hex: colorHex,
        diameter_mm: diameterMm,
        initial_weight_g: initialWeight,
        tare_weight_g: tareWeight,
        status,
        quantity,
        nozzle_temp_min: nozzleMin,
        nozzle_temp_max: nozzleMax,
        bed_temp: bedTemp,
        drying_temp: dryingTemp,
        drying_time_h: dryingTimeH,
        notes,
      });
      await onCreated(res.spools.length);
    } catch (err) {
      setError(err instanceof Error ? err.message : '录入失败');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal open={open} title="手工录入非拓竹耗材" onClose={onClose}>
      <form onSubmit={handleSubmit} className="space-y-4 text-xs">
        {/* 材质预设一键套用 */}
        <div>
          <label className="mb-1.5 block font-medium text-slate-600">快速套用材质预设</label>
          <div className="flex flex-wrap gap-1.5">
            {MATERIAL_PRESETS.map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => applyPreset(p.label)}
                className={`rounded-lg px-2.5 py-1 transition ${
                  subBrand === p.sub_brand && diameterMm === p.diameter_mm
                    ? 'bg-emerald-600 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="mb-1 block font-medium text-slate-600">品牌 *</label>
            <input
              list="common-brands"
              required
              value={brand}
              onChange={(e) => setBrand(e.target.value)}
              className="w-full rounded-xl border border-slate-200 px-3 py-2 outline-none focus:border-emerald-500"
            />
            <datalist id="common-brands">
              {COMMON_BRANDS.map((b) => (
                <option key={b} value={b} />
              ))}
            </datalist>
          </div>
          <div>
            <label className="mb-1 block font-medium text-slate-600">材质大类 *</label>
            <input
              required
              value={material}
              onChange={(e) => setMaterial(e.target.value)}
              className="w-full rounded-xl border border-slate-200 px-3 py-2 outline-none focus:border-emerald-500"
            />
          </div>
          <div>
            <label className="mb-1 block font-medium text-slate-600">子系列</label>
            <input
              value={subBrand}
              onChange={(e) => setSubBrand(e.target.value)}
              placeholder="如 PLA+ / PETG HF"
              className="w-full rounded-xl border border-slate-200 px-3 py-2 outline-none focus:border-emerald-500"
            />
          </div>
          <div>
            <label className="mb-1 block font-medium text-slate-600">线径</label>
            <select
              value={diameterMm}
              onChange={(e) => setDiameterMm(Number(e.target.value))}
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 outline-none focus:border-emerald-500"
            >
              <option value={1.75}>1.75 mm（标准）</option>
              <option value={2.85}>2.85 mm（P3C 柔性 TPU）</option>
            </select>
          </div>
        </div>

        {/* 颜色选择 */}
        <div>
          <label className="mb-1.5 block font-medium text-slate-600">颜色 *</label>
          <div className="mb-2 flex flex-wrap gap-1.5">
            {COMMON_COLORS.map((c) => (
              <button
                key={c.name}
                type="button"
                onClick={() => {
                  setColorName(c.name);
                  setColorHex(c.hex);
                }}
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] ${
                  colorHex.toUpperCase() === c.hex.toUpperCase()
                    ? 'border-emerald-500 bg-emerald-50 font-semibold text-emerald-800'
                    : 'border-slate-200 bg-white text-slate-600'
                }`}
              >
                <span
                  className="h-3 w-3 rounded-full border border-slate-300"
                  style={{ backgroundColor: c.hex }}
                />
                {c.name}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <input
              type="color"
              value={colorHex}
              onChange={(e) => setColorHex(e.target.value)}
              className="h-9 w-12 cursor-pointer rounded-lg border border-slate-200 bg-white p-0.5"
            />
            <input
              type="text"
              value={colorName}
              onChange={(e) => setColorName(e.target.value)}
              placeholder="颜色名称（如 玉石白）"
              className="flex-1 rounded-xl border border-slate-200 px-3 py-2 outline-none focus:border-emerald-500"
            />
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2.5">
          <div>
            <label className="mb-1 block font-medium text-slate-600">标称净重(g) *</label>
            <input
              type="number"
              required
              min={50}
              step={50}
              value={initialWeight}
              onChange={(e) => setInitialWeight(Number(e.target.value))}
              className="w-full rounded-xl border border-slate-200 px-3 py-2 outline-none focus:border-emerald-500"
            />
          </div>
          <div>
            <label className="mb-1 block font-medium text-slate-600">入库卷数</label>
            <input
              type="number"
              min={1}
              max={20}
              value={quantity}
              onChange={(e) => setQuantity(Number(e.target.value))}
              className="w-full rounded-xl border border-slate-200 px-3 py-2 outline-none focus:border-emerald-500"
            />
          </div>
          <div>
            <label className="mb-1 block font-medium text-slate-600">初始状态</label>
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value as 'unopened' | 'opened')}
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 outline-none focus:border-emerald-500"
            >
              <option value="unopened">未拆封</option>
              <option value="opened">已拆封</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-4 gap-2 rounded-xl bg-slate-50 p-3">
          <div>
            <label className="mb-1 block text-[11px] text-slate-500">喷嘴下限</label>
            <input
              type="number"
              value={nozzleMin}
              onChange={(e) => setNozzleMin(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-slate-500">喷嘴上限</label>
            <input
              type="number"
              value={nozzleMax}
              onChange={(e) => setNozzleMax(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-slate-500">热床(°C)</label>
            <input
              type="number"
              value={bedTemp}
              onChange={(e) => setBedTemp(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-slate-500">空盘重(g)</label>
            <input
              type="number"
              value={tareWeight}
              onChange={(e) => setTareWeight(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1"
            />
          </div>
        </div>

        <div>
          <label className="mb-1 block font-medium text-slate-600">备注</label>
          <input
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="例如：干燥箱 A 存放 / 打印参数备忘"
            className="w-full rounded-xl border border-slate-200 px-3 py-2 outline-none focus:border-emerald-500"
          />
        </div>

        {error && <div className="rounded-lg bg-rose-50 px-3 py-2 text-rose-600">{error}</div>}

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-slate-200 px-4 py-2 font-medium text-slate-600 hover:bg-slate-50"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="rounded-xl bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            {submitting ? '入库中...' : `确认入库${quantity > 1 ? ` (${quantity} 卷)` : ''}`}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function SpoolDetailModal({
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
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);

  React.useEffect(() => {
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
        setNotes(res.spool.notes ?? '');
      })
      .finally(() => setLoading(false));
  }, [spoolId]);

  async function reloadDetail() {
    if (!spoolId) return;
    const res = await api.spools.get(spoolId);
    setSpool(res.spool);
    setLogs(res.weight_logs);
    setJobs(res.recent_jobs);
    const tare = res.spool.tare_weight_g ?? 250;
    setCalWeight(String(res.spool.remaining_weight_g));
    setTareWeight(String(tare));
    setGrossWeight(String(Math.round((res.spool.remaining_weight_g + tare) * 100) / 100));
  }

  const computedGrossNet = Math.max(
    0,
    Math.round(((Number(grossWeight) || 0) - (Number(tareWeight) || 0)) * 100) / 100,
  );

  async function handleCalibrate() {
    if (!spool) return;
    const tareNum = Number(tareWeight);
    const val = calMode === 'gross' ? computedGrossNet : Number(calWeight);
    if (!Number.isFinite(val) || val < 0) return;
    setBusy(true);
    try {
      await api.spools.update(spool.id, {
        remaining_weight_g: val,
        ...(Number.isFinite(tareNum) && tareNum >= 0 ? { tare_weight_g: tareNum } : {}),
        notes,
      });
      await reloadDetail();
      await onMutated(
        calMode === 'gross'
          ? `已按毛重去皮校准剩余净重为 ${val}g`
          : '已保存余量校准与备注',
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
        `确认 ${spool.spool_code} 已彻底用完？\n系统将把余量置零，并按历次打印消耗反向回溯重算历史余量直至初始入库容量。`,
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
          : `已归零并回溯纠偏：初始容量 ${res.old_initial_weight_g}g → ${res.new_initial_weight_g}g`,
      );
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
      await onMutated('已按 AMS 估算对齐余量');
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
      await onMutated(nextStatus === 'empty' ? '已标记为已用完（不会因空盘留在 AMS 而复活）' : '已恢复为已拆封');
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete() {
    if (!spool) return;
    if (!window.confirm(`确认删除 ${spool.spool_code}？历史打印项目汇总不会丢失。`)) return;
    setBusy(true);
    try {
      await api.spools.delete(spool.id);
      onClose();
      await onMutated(`已删除 ${spool.spool_code}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={spoolId !== null} title={spool ? `${spool.spool_code} 耗材详情` : '加载中...'} onClose={onClose} maxWidth="max-w-xl">
      {loading || !spool ? (
        <div className="py-10 text-center text-sm text-slate-400">正在加载耗材档案...</div>
      ) : (
        <div className="space-y-4 text-xs">
          <div className="flex items-center justify-between rounded-xl bg-slate-50 p-3.5">
            <div className="flex items-center gap-3">
              <SpoolSwatch
                colorHex={spool.color_hex}
                percent={
                  spool.initial_weight_g > 0
                    ? (spool.remaining_weight_g / spool.initial_weight_g) * 100
                    : 100
                }
                isNegative={spool.remaining_weight_g < 0}
                size="lg"
              />
              <div>
                <div className="text-base font-bold text-slate-900">
                  {spool.brand} {spool.sub_brand || spool.material}
                </div>
                <div className="mt-0.5 text-slate-500">
                  {spool.color_name || `#${spool.color_hex.slice(0, 6)}`} · {spool.diameter_mm}mm ·{' '}
                  {spool.loc_printer !== '无'
                    ? `${spool.loc_printer} / ${spool.loc_ams} / 槽位${spool.loc_slot}`
                    : '位置：无 / 无 / 无'}
                </div>
              </div>
            </div>
            <StatusBadge status={spool.status} />
          </div>

          {/* 称重校准与 AMS 对齐 */}
          <div className="rounded-xl border border-slate-200 p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 font-semibold text-slate-800">
                <Scale className="h-3.5 w-3.5 text-emerald-600" />
                余量校准与备注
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

            {spool.weight_needs_verify === 1 && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-amber-50 px-2.5 py-2 text-[11px] text-amber-900">
                <span>
                  该卷首次由 AMS 识别，若是其他设备用过的旧料，请切换「电子秤毛重去皮」称重或等 AMS 首测自动纠偏。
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
                  min={0}
                  value={calWeight}
                  onChange={(e) => setCalWeight(e.target.value)}
                  className="w-28 rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono text-sm"
                />
                <span className="text-slate-500">g / 标称 {spool.initial_weight_g}g</span>
                {spool.ams_remain_pct !== null && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleAlignAms}
                    className="ml-auto rounded-lg bg-amber-50 px-2.5 py-1.5 font-medium text-amber-800 ring-1 ring-amber-200 hover:bg-amber-100"
                  >
                    一键对齐 AMS ({spool.ams_remain_pct}%)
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
                  <span className="text-slate-500">自动去皮计算剩余净重：</span>
                  <span className="font-mono text-sm font-bold text-emerald-700">{computedGrossNet}g</span>
                </div>
              </div>
            )}
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="备注信息（如防潮箱位置、实测流量等）"
              className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 outline-none focus:border-emerald-500"
            />
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleToggleEmpty}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 font-medium text-slate-700 hover:bg-slate-50"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  {spool.status === 'empty' ? '恢复启用' : '标记已用完'}
                </button>
                {(spool.status !== 'empty' || spool.remaining_weight_g !== 0) && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleReconcileEmpty}
                    className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 font-medium text-amber-800 hover:bg-amber-100"
                    title="置零并按历次打印消耗反向回溯修正历史余量及初始入库容量"
                  >
                    断料归零并回溯纠偏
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
              <div className="text-[11px] text-slate-400">首次拆封</div>
              <div className="font-medium text-slate-800">{formatDateTime(spool.opened_at)}</div>
            </div>
          </div>

          {/* 最近重量流水 */}
          <div>
            <div className="mb-1.5 font-semibold text-slate-700">最近重量流水</div>
            <div className="max-h-36 space-y-1 overflow-y-auto rounded-xl border border-slate-100 p-2">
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
