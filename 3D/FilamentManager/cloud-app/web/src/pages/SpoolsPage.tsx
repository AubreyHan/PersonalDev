import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Droplets,
  Layers,
  LayoutGrid,
  Link2,
  Plus,
  Search,
  Thermometer,
} from 'lucide-react';
import { api, type AmsSlot, type Printer, type Spool } from '../api/client';
import { SpoolDetailModal } from '../components/SpoolDetailModal';
import { Modal, SpoolSwatch, StatusBadge } from '../components/SpoolSwatch';
import {
  COMMON_BRANDS,
  COMMON_COLORS,
  comparePrimaryMaterials,
  formatDateTime,
  formatWeightKgOrG,
  getPrimaryMaterialBadgeClass,
  MATERIAL_PRESETS,
  resolveSpoolGroups,
} from '../constants/presets';

interface SpoolsPageProps {
  spools: Spool[];
  printers: Printer[];
  onRefresh: () => Promise<void>;
  onToast: (msg: string) => void;
}

interface SpoolSkuGroup {
  key: string;
  primary: string;
  secondary: string;
  brand: string;
  colorName: string;
  colorHex: string;
  diameterMm: number;
  isOfficial: number;
  totalRemainingG: number;
  totalNominalG: number;
  inUseCount: number;
  openedCount: number;
  unopenedCount: number;
  hasDriftWarning: boolean;
  hasVerifyWarning: boolean;
  hasNegative: boolean;
  hasPendingRunout: boolean;
  spools: Spool[];
}

function buildSkuKey(sp: Spool, primary: string, secondary: string): string {
  const rgbHex = (sp.color_hex || 'CCCCCCFF').slice(0, 6).toUpperCase();
  return [
    sp.brand.trim().toLowerCase(),
    primary.toLowerCase(),
    secondary.toLowerCase(),
    rgbHex,
    String(sp.diameter_mm),
  ].join('||');
}

function aggregateSpoolsToSkuGroups(spools: Spool[]): SpoolSkuGroup[] {
  const statusOrder: Record<string, number> = { in_use: 0, opened: 1, unopened: 2 };
  const map = new Map<string, SpoolSkuGroup>();

  for (const sp of spools) {
    const { primary, secondary } = resolveSpoolGroups(sp.material, sp.sub_brand);
    const key = buildSkuKey(sp, primary, secondary);
    const nominal = sp.nominal_weight_g > 0 ? sp.nominal_weight_g : 1000;
    let group = map.get(key);
    if (!group) {
      group = {
        key,
        primary,
        secondary,
        brand: sp.brand,
        colorName: sp.color_name,
        colorHex: sp.color_hex,
        diameterMm: sp.diameter_mm,
        isOfficial: sp.is_official,
        totalRemainingG: 0,
        totalNominalG: 0,
        inUseCount: 0,
        openedCount: 0,
        unopenedCount: 0,
        hasDriftWarning: false,
        hasVerifyWarning: false,
        hasNegative: false,
        hasPendingRunout: false,
        spools: [],
      };
      map.set(key, group);
    }

    if (!group.colorName && sp.color_name) {
      group.colorName = sp.color_name;
    }
    if (sp.is_official === 1) {
      group.isOfficial = 1;
    }
    group.totalRemainingG += sp.remaining_weight_g;
    group.totalNominalG += nominal;
    if (sp.status === 'in_use') group.inUseCount += 1;
    else if (sp.status === 'opened') group.openedCount += 1;
    else if (sp.status === 'unopened') group.unopenedCount += 1;
    if (sp.weight_drift_warning) group.hasDriftWarning = true;
    if (sp.weight_needs_verify === 1) group.hasVerifyWarning = true;
    if (sp.remaining_weight_g < 0) group.hasNegative = true;
    if (sp.runout_confirmed === 1) group.hasPendingRunout = true;
    group.spools.push(sp);
  }

  return Array.from(map.values())
    .map((g) => ({
      ...g,
      spools: g.spools.sort(
        (a, b) =>
          (statusOrder[a.status] ?? 9) - (statusOrder[b.status] ?? 9) ||
          a.spool_code.localeCompare(b.spool_code),
      ),
    }))
    .sort(
      (a, b) =>
        (b.inUseCount > 0 ? 1 : 0) - (a.inUseCount > 0 ? 1 : 0) ||
        b.spools.length - a.spools.length ||
        a.spools[0].spool_code.localeCompare(b.spools[0].spool_code),
    );
}

export function SpoolsPage({ spools, printers, onRefresh, onToast }: SpoolsPageProps) {
  const [statusFilter, setStatusFilter] = useState<string>('active');
  const [materialFilter, setMaterialFilter] = useState<string>('');
  const [search, setSearch] = useState<string>('');
  const [showAmsBoard, setShowAmsBoard] = useState<boolean>(true);
  const [groupedView, setGroupedView] = useState<boolean>(true);
  const [collapsedPrimary, setCollapsedPrimary] = useState<Record<string, boolean>>({});
  const [collapsedSecondary, setCollapsedSecondary] = useState<Record<string, boolean>>({});

  // Modals
  const [createOpen, setCreateOpen] = useState(false);
  const [bindTarget, setBindTarget] = useState<{ printer: Printer; amsName: string; slot: AmsSlot } | null>(null);
  const [selectedSkuKey, setSelectedSkuKey] = useState<string | null>(null);
  const [detailSpoolId, setDetailSpoolId] = useState<number | null>(null);
  const [runoutActionId, setRunoutActionId] = useState<number | null>(null);

  // 现有库存页严格排除已物理用完的耗材（status === 'empty' 归档在独立「已用完」页）
  const activeSpools = useMemo(() => spools.filter((s) => s.status !== 'empty'), [spools]);
  const pendingRunoutSpools = useMemo(
    () => activeSpools.filter((s) => s.runout_confirmed === 1),
    [activeSpools],
  );

  async function handleQuickConfirmRunout(sp: Spool) {
    if (
      !window.confirm(
        `确认 ${sp.spool_code}（${sp.brand} ${sp.sub_brand || sp.material}）已物理用完？\n系统将把余量置零、移入「已用完」页面，并将初始容量回溯为累计消耗总量。`,
      )
    ) {
      return;
    }
    setRunoutActionId(sp.id);
    try {
      const res = await api.spools.reconcileEmpty(sp.id);
      await onRefresh();
      onToast(
        `已确认 ${sp.spool_code} 用完并回溯纠偏：初始容量 ${res.old_initial_weight_g}g → ${res.new_initial_weight_g}g`,
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : '归零纠偏失败');
    } finally {
      setRunoutActionId(null);
    }
  }

  async function handleQuickDismissRunout(sp: Spool) {
    setRunoutActionId(sp.id);
    try {
      await api.spools.update(sp.id, { dismiss_runout: true });
      await onRefresh();
      onToast(`已忽略 ${sp.spool_code} 的断料标记（卡料剪断/误报）`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '操作失败');
    } finally {
      setRunoutActionId(null);
    }
  }

  const materials = useMemo(() => {
    const set = new Set<string>();
    activeSpools.forEach((s) => set.add(resolveSpoolGroups(s.material, s.sub_brand).primary));
    return Array.from(set).sort(comparePrimaryMaterials);
  }, [activeSpools]);

  const filteredSpools = useMemo(() => {
    return activeSpools.filter((s) => {
      if (statusFilter !== 'active' && s.status !== statusFilter) return false;
      if (materialFilter && resolveSpoolGroups(s.material, s.sub_brand).primary !== materialFilter) {
        return false;
      }
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        const hay = `${s.spool_code} ${s.brand} ${s.material} ${s.sub_brand} ${s.color_name} ${s.loc_printer} ${s.loc_ams} ${s.notes}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [activeSpools, statusFilter, materialFilter, search]);

  // 同类型（品牌 + 大类 + 细分系列 + 颜色 + 线径）聚合为 SKU，多卷在主界面仅展示总量，点开查看每卷明细
  const flatSkuGroups = useMemo(() => aggregateSpoolsToSkuGroups(filteredSpools), [filteredSpools]);

  const selectedSkuGroup = useMemo(
    () => (selectedSkuKey ? flatSkuGroups.find((g) => g.key === selectedSkuKey) ?? null : null),
    [flatSkuGroups, selectedSkuKey],
  );

  // 两级分组：一级按大类（PLA / PETG / ABS 等），二级按细分系列（PLA Basic / PLA Matte / PETG HF 等），系列内按同类型 SKU 聚合
  const groupedSpools = useMemo(() => {
    const primaryMap = new Map<
      string,
      {
        primary: string;
        totalCount: number;
        totalRemainingG: number;
        subGroups: Map<string, { key: string; secondary: string; totalRemainingG: number; spools: Spool[] }>;
      }
    >();

    for (const sp of filteredSpools) {
      const { primary, secondary } = resolveSpoolGroups(sp.material, sp.sub_brand);
      let pGroup = primaryMap.get(primary);
      if (!pGroup) {
        pGroup = { primary, totalCount: 0, totalRemainingG: 0, subGroups: new Map() };
        primaryMap.set(primary, pGroup);
      }
      pGroup.totalCount += 1;
      pGroup.totalRemainingG += Math.max(0, sp.remaining_weight_g);

      const subKey = `${primary}||${secondary}`;
      let sGroup = pGroup.subGroups.get(secondary);
      if (!sGroup) {
        sGroup = { key: subKey, secondary, totalRemainingG: 0, spools: [] };
        pGroup.subGroups.set(secondary, sGroup);
      }
      sGroup.totalRemainingG += Math.max(0, sp.remaining_weight_g);
      sGroup.spools.push(sp);
    }

    return Array.from(primaryMap.values())
      .sort((a, b) => comparePrimaryMaterials(a.primary, b.primary))
      .map((p) => ({
        primary: p.primary,
        totalCount: p.totalCount,
        totalRemainingG: p.totalRemainingG,
        subGroups: Array.from(p.subGroups.values())
          .sort((a, b) => a.secondary.localeCompare(b.secondary, 'zh-CN'))
          .map((sg) => ({
            ...sg,
            skuGroups: aggregateSpoolsToSkuGroups(sg.spools),
          })),
      }));
  }, [filteredSpools]);

  const stats = useMemo(() => {
    const inUse = activeSpools.filter((s) => s.status === 'in_use').length;
    const totalRemaining = activeSpools.reduce((acc, s) => acc + Math.max(0, s.remaining_weight_g), 0);
    const driftCount = activeSpools.filter((s) => s.weight_drift_warning).length;
    return { activeCount: activeSpools.length, inUse, totalRemaining, driftCount };
  }, [activeSpools]);

  const bindableNonOfficialSpools = useMemo(
    () => activeSpools.filter((s) => s.is_official === 0),
    [activeSpools],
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
                                        slot.spool
                                          ? (slot.spool.remaining_weight_g /
                                              (slot.spool.nominal_weight_g || slot.spool.initial_weight_g || 1000)) *
                                            100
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
                                          ? `${slot.spool.sub_brand || slot.spool.material}${
                                              slot.spool.color_name ? ` · ${slot.spool.color_name}` : ''
                                            }`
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

      {/* 待确认用完提醒条（方案 A：打印机报断料不自动清零，防止卡料剪断误报） */}
      {pendingRunoutSpools.length > 0 && (
        <div className="space-y-2 rounded-2xl border border-rose-200 bg-rose-50/90 p-3.5 shadow-xs">
          <div className="flex items-center gap-1.5 text-xs font-bold text-rose-800">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            打印机已报以下 {pendingRunoutSpools.length} 卷耗材断料/用完，请确认是否物理耗尽（卡料剪断重装回 AMS 会自动清除）
          </div>
          <div className="space-y-2">
            {pendingRunoutSpools.map((sp) => (
              <div
                key={sp.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white px-3 py-2 text-xs ring-1 ring-rose-100"
              >
                <button
                  type="button"
                  onClick={() => setDetailSpoolId(sp.id)}
                  className="flex min-w-0 items-center gap-2 text-left"
                >
                  <SpoolSwatch colorHex={sp.color_hex} percent={100} size="sm" />
                  <div className="min-w-0">
                    <div className="truncate font-semibold text-slate-900">
                      {sp.spool_code} · {sp.brand} {sp.sub_brand || sp.material}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      当前账面余量 {Math.round(sp.remaining_weight_g)}g · 断料上报于{' '}
                      {formatDateTime(sp.runout_confirmed_at)}
                    </div>
                  </div>
                </button>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    disabled={runoutActionId === sp.id}
                    onClick={() => void handleQuickConfirmRunout(sp)}
                    className="rounded-lg bg-rose-600 px-2.5 py-1 font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                  >
                    确认用完并纠偏
                  </button>
                  <button
                    type="button"
                    disabled={runoutActionId === sp.id}
                    onClick={() => void handleQuickDismissRunout(sp)}
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                  >
                    剪断误报
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 筛选栏 + 录入按钮 */}
      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-1.5">
          {[
            { key: 'active', label: '全部可用' },
            { key: 'in_use', label: '使用中' },
            { key: 'opened', label: '已拆封' },
            { key: 'unopened', label: '未拆封' },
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
              <option value="">全部大类</option>
              {materials.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => setGroupedView((v) => !v)}
            className={`inline-flex shrink-0 items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-medium transition ${
              groupedView
                ? 'bg-slate-900 text-white shadow-xs'
                : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
            }`}
            title={groupedView ? '当前：按材质两级分组展示（点击切换平铺）' : '当前：平铺展示（点击切换两级分组）'}
          >
            {groupedView ? <Layers className="h-3.5 w-3.5" /> : <LayoutGrid className="h-3.5 w-3.5" />}
            <span className="hidden sm:inline">{groupedView ? '分组' : '平铺'}</span>
          </button>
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

      {/* 耗材库存展示（支持按大类 -> 细分系列两级分组 或 平铺） */}
      {filteredSpools.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-200 bg-white py-12 text-center text-sm text-slate-400">
          当前筛选条件下暂无耗材记录
        </div>
      ) : groupedView ? (
        <div className="space-y-4">
          {groupedSpools.map((group) => {
            const isPrimaryCollapsed = Boolean(collapsedPrimary[group.primary]);
            return (
              <section
                key={group.primary}
                className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white/75 shadow-xs"
              >
                {/* 一级分组头：大类（PLA / PETG 等） */}
                <button
                  type="button"
                  onClick={() =>
                    setCollapsedPrimary((prev) => ({
                      ...prev,
                      [group.primary]: !prev[group.primary],
                    }))
                  }
                  className="flex w-full items-center justify-between gap-2 bg-slate-50/90 px-4 py-3 text-left transition hover:bg-slate-100/80"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`rounded-lg px-2.5 py-0.5 text-xs font-bold tracking-wide ${getPrimaryMaterialBadgeClass(group.primary)}`}
                    >
                      {group.primary}
                    </span>
                    <span className="text-xs font-semibold text-slate-700">
                      {group.totalCount} 卷
                    </span>
                    <span className="text-xs text-slate-400">
                      · {group.subGroups.length} 个细分类型 · 合计余量{' '}
                      <strong className="font-mono text-slate-700">
                        {formatWeightKgOrG(group.totalRemainingG)}
                      </strong>
                    </span>
                  </div>
                  {isPrimaryCollapsed ? (
                    <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
                  ) : (
                    <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
                  )}
                </button>

                {/* 二级分组列表：系列（PLA Basic / PLA Matte 等） */}
                {!isPrimaryCollapsed && (
                  <div className="divide-y divide-slate-100 px-4 py-2">
                    {group.subGroups.map((sub) => {
                      const isSubCollapsed = Boolean(collapsedSecondary[sub.key]);
                      return (
                        <div key={sub.key} className="py-2.5 first:pt-1.5 last:pb-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              setCollapsedSecondary((prev) => ({
                                ...prev,
                                [sub.key]: !prev[sub.key],
                              }))
                            }
                            className="mb-2.5 flex w-full items-center justify-between gap-2 text-left"
                          >
                            <div className="flex items-center gap-2">
                              <span className="h-3.5 w-1 rounded-full bg-emerald-500" />
                              <span className="text-xs font-bold text-slate-800">
                                {sub.secondary}
                              </span>
                              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                                {sub.spools.length} 卷
                              </span>
                              <span className="font-mono text-[11px] text-slate-400">
                                余 {formatWeightKgOrG(sub.totalRemainingG)}
                              </span>
                            </div>
                            {isSubCollapsed ? (
                              <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
                            ) : (
                              <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
                            )}
                          </button>

                          {!isSubCollapsed && (
                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                              {sub.skuGroups.map((sku) =>
                                sku.spools.length === 1 ? (
                                  <SpoolInventoryCard
                                    key={sku.spools[0].id}
                                    sp={sku.spools[0]}
                                    onClick={() => setDetailSpoolId(sku.spools[0].id)}
                                  />
                                ) : (
                                  <SpoolSkuSummaryCard
                                    key={sku.key}
                                    group={sku}
                                    onClick={() => setSelectedSkuKey(sku.key)}
                                  />
                                ),
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {flatSkuGroups.map((sku) =>
            sku.spools.length === 1 ? (
              <SpoolInventoryCard
                key={sku.spools[0].id}
                sp={sku.spools[0]}
                onClick={() => setDetailSpoolId(sku.spools[0].id)}
              />
            ) : (
              <SpoolSkuSummaryCard
                key={sku.key}
                group={sku}
                onClick={() => setSelectedSkuKey(sku.key)}
              />
            ),
          )}
        </div>
      )}

      {/* 弹窗 0：同类型多卷耗材明细弹窗（主界面仅展示总量，点开查看并管理每一卷） */}
      <Modal
        open={selectedSkuGroup !== null}
        title={
          selectedSkuGroup
            ? `${selectedSkuGroup.brand} ${selectedSkuGroup.secondary} · ${
                selectedSkuGroup.colorName || `#${selectedSkuGroup.colorHex.slice(0, 6)}`
              }（共 ${selectedSkuGroup.spools.length} 卷）`
            : '同类型耗材明细'
        }
        onClose={() => setSelectedSkuKey(null)}
        maxWidth="max-w-2xl"
      >
        {selectedSkuGroup && (
          <div className="space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-3.5 py-2.5">
              <div className="flex items-center gap-2.5">
                <SpoolSwatch
                  colorHex={selectedSkuGroup.colorHex}
                  percent={
                    selectedSkuGroup.totalNominalG > 0
                      ? (selectedSkuGroup.totalRemainingG / selectedSkuGroup.totalNominalG) * 100
                      : 0
                  }
                  isNegative={selectedSkuGroup.totalRemainingG < 0}
                  size="sm"
                />
                <div>
                  <div className="font-semibold text-slate-900">
                    总计余量 {formatWeightKgOrG(selectedSkuGroup.totalRemainingG)}
                    <span className="ml-1 font-normal text-slate-400">
                      / {formatWeightKgOrG(selectedSkuGroup.totalNominalG)}
                    </span>
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-500">
                    {[
                      selectedSkuGroup.inUseCount > 0 ? `${selectedSkuGroup.inUseCount} 卷使用中` : '',
                      selectedSkuGroup.openedCount > 0 ? `${selectedSkuGroup.openedCount} 卷已拆封` : '',
                      selectedSkuGroup.unopenedCount > 0
                        ? `${selectedSkuGroup.unopenedCount} 卷未拆封`
                        : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}{' '}
                    · 点击下方任意一卷查看/校准详情
                  </div>
                </div>
              </div>
              <span className="rounded-lg bg-slate-900 px-2.5 py-1 font-mono font-bold text-white">
                {selectedSkuGroup.spools.length} 卷
              </span>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {selectedSkuGroup.spools.map((sp) => (
                <SpoolInventoryCard
                  key={sp.id}
                  sp={sp}
                  onClick={() => setDetailSpoolId(sp.id)}
                />
              ))}
            </div>
          </div>
        )}
      </Modal>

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
                            (sp.remaining_weight_g / (sp.nominal_weight_g || 1000)) * 100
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

function SpoolInventoryCard({ sp, onClick }: { sp: Spool; onClick: () => void }) {
  const nominalBase = sp.nominal_weight_g > 0 ? sp.nominal_weight_g : 1000;
  const pct = Math.min(100, Math.max(0, Math.round((sp.remaining_weight_g / nominalBase) * 100)));
  const locText =
    sp.loc_printer !== '无'
      ? `${sp.loc_printer} / ${sp.loc_ams} / 槽位${sp.loc_slot}`
      : '无 / 无 / 无';

  return (
    <button
      type="button"
      onClick={onClick}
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
              {sp.color_name ? (
                <span className="font-medium text-slate-700" title={`#${sp.color_hex.slice(0, 6)}`}>
                  {sp.color_name}
                </span>
              ) : (
                <span>#{sp.color_hex.slice(0, 6)}</span>
              )}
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
            <span className="ml-1 font-normal text-slate-400">/ {Math.round(nominalBase)}g</span>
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

      {sp.runout_confirmed === 1 && sp.status !== 'empty' ? (
        <div className="mt-2.5 flex items-center gap-1.5 rounded-lg bg-rose-50 px-2.5 py-1 text-[11px] font-medium text-rose-700 ring-1 ring-rose-200/70">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          打印机已报断料：点此确认物理用完归零，或标记剪断误报
        </div>
      ) : (sp.weight_drift_warning || sp.weight_needs_verify === 1) && (
        <div className="mt-2.5 flex items-center gap-1.5 rounded-lg bg-amber-50 px-2.5 py-1 text-[11px] text-amber-800">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          {sp.weight_drift_warning
            ? `与 AMS 估算(${sp.ams_est_g}g)偏差 >15%，点此校准`
            : '新识别卷待核实：旧料可点此毛重去皮，或待 AMS 首测自动纠偏'}
        </div>
      )}
    </button>
  );
}

function SpoolSkuSummaryCard({
  group,
  onClick,
}: {
  group: SpoolSkuGroup;
  onClick: () => void;
}) {
  const pct =
    group.totalNominalG > 0
      ? Math.min(100, Math.max(0, Math.round((group.totalRemainingG / group.totalNominalG) * 100)))
      : 0;

  const inPrinterSummary = group.spools
    .filter((s) => s.loc_printer !== '无')
    .map((s) => `${s.loc_ams} 槽位${s.loc_slot}`)
    .join('、');

  const statusChips = [
    group.inUseCount > 0 ? `${group.inUseCount} 使用中` : null,
    group.openedCount > 0 ? `${group.openedCount} 已拆封` : null,
    group.unopenedCount > 0 ? `${group.unopenedCount} 未拆封` : null,
  ].filter(Boolean);

  return (
    <button
      type="button"
      onClick={onClick}
      className="flex flex-col rounded-2xl border border-slate-200/90 bg-white p-4 text-left shadow-xs transition hover:border-emerald-400 hover:shadow-md"
    >
      <div className="flex w-full items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-3">
          <SpoolSwatch
            colorHex={group.colorHex}
            percent={pct}
            isNegative={group.totalRemainingG < 0}
            size="md"
          />
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold text-slate-900">
              {group.brand} {group.secondary}
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
              <span>{group.colorName || `#${group.colorHex.slice(0, 6)}`}</span>
              <span>·</span>
              <span>{group.diameterMm}mm</span>
              {group.isOfficial === 1 ? (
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

        <span className="shrink-0 rounded-xl bg-slate-900 px-2.5 py-1 text-white">
          <span className="font-mono text-sm font-bold leading-none">{group.spools.length}</span>
          <span className="ml-0.5 text-[11px] font-medium text-slate-300">卷</span>
        </span>
      </div>

      {/* 状态分布与在机位置汇总 */}
      <div className="mt-3 flex w-full flex-wrap items-center justify-between gap-1.5 text-[11px] text-slate-500">
        <span className="truncate font-medium text-slate-600">
          {inPrinterSummary ? `在机：${inPrinterSummary}` : '当前均未在机'}
        </span>
        <span className="shrink-0 text-slate-400">{statusChips.join(' · ')}</span>
      </div>

      {/* 合并总余量进度条 */}
      <div className="mt-3 w-full">
        <div className="mb-1 flex items-center justify-between gap-2 text-xs">
          <span
            className={`font-semibold ${
              group.totalRemainingG < 0 ? 'text-rose-600' : 'text-slate-900'
            }`}
          >
            总计 {formatWeightKgOrG(group.totalRemainingG)}
            <span className="ml-1 font-normal text-slate-400">
              / {formatWeightKgOrG(group.totalNominalG)}
            </span>
          </span>
          <span className="inline-flex items-center gap-1 font-medium text-slate-500">
            {pct}%
            <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
          </span>
        </div>
        <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
          <div
            className={`h-full rounded-full transition-all ${
              group.totalRemainingG < 0 || pct <= 15
                ? 'bg-rose-500'
                : pct <= 35
                  ? 'bg-amber-500'
                  : 'bg-emerald-500'
            }`}
            style={{ width: `${pct}%` }}
          />
        </div>
      </div>

      {group.hasPendingRunout ? (
        <div className="mt-2.5 flex items-center gap-1.5 rounded-lg bg-rose-50 px-2.5 py-1 text-[11px] font-medium text-rose-700 ring-1 ring-rose-200/70">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          含打印机已报断料/待确认线轴，点击展开处理
        </div>
      ) : (group.hasDriftWarning || group.hasVerifyWarning || group.hasNegative) && (
        <div className="mt-2.5 flex items-center gap-1.5 rounded-lg bg-amber-50 px-2.5 py-1 text-[11px] text-amber-800">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          {group.hasDriftWarning
            ? '含余量偏差 >15% 的线轴，点击展开查看每卷'
            : group.hasNegative
              ? '含超额使用线轴，点击展开查看每卷'
              : '含待核实新识别卷，点击展开查看每卷'}
        </div>
      )}
    </button>
  );
}
