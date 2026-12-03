import React, { useMemo, useState } from 'react';
import { Archive, ChevronRight, Search } from 'lucide-react';
import type { Spool } from '../api/client';
import { SpoolDetailModal } from '../components/SpoolDetailModal';
import { Modal, SpoolSwatch } from '../components/SpoolSwatch';
import { formatDateTime } from '../constants/presets';

interface FinishedSpoolsPageProps {
  spools: Spool[];
  onRefresh: () => Promise<void>;
  onToast: (msg: string) => void;
}

interface FinishedModelGroup {
  key: string;
  brand: string;
  material: string;
  subBrand: string;
  modelName: string;
  colorName: string;
  colorHex: string;
  diameterMm: number;
  count: number;
  totalConsumedG: number;
  totalNominalG: number;
  latestFinishedAt: string;
  spools: Spool[];
}

function formatConsumedWeight(grams: number): string {
  const rounded = Math.round(grams);
  if (rounded >= 1000) {
    return `${(rounded / 1000).toFixed(2)} kg`;
  }
  return `${rounded} g`;
}

export function FinishedSpoolsPage({ spools, onRefresh, onToast }: FinishedSpoolsPageProps) {
  const [materialFilter, setMaterialFilter] = useState('');
  const [search, setSearch] = useState('');
  const [selectedGroupKey, setSelectedGroupKey] = useState<string | null>(null);
  const [detailSpoolId, setDetailSpoolId] = useState<number | null>(null);

  const emptySpools = useMemo(
    () =>
      spools
        .filter((s) => s.status === 'empty')
        .sort((a, b) => (b.finished_at ?? b.updated_at).localeCompare(a.finished_at ?? a.updated_at)),
    [spools],
  );

  const materials = useMemo(() => {
    const set = new Set<string>();
    emptySpools.forEach((s) => set.add(s.material));
    return Array.from(set).sort();
  }, [emptySpools]);

  const modelGroups = useMemo<FinishedModelGroup[]>(() => {
    const map = new Map<string, FinishedModelGroup>();

    for (const sp of emptySpools) {
      const rgbHex = (sp.color_hex || 'CCCCCCFF').slice(0, 6).toUpperCase();
      const series = (sp.sub_brand || sp.material).trim();
      const key = [
        sp.brand.trim().toLowerCase(),
        series.toLowerCase(),
        rgbHex,
        String(sp.diameter_mm),
      ].join('||');

      const finishedAt = sp.finished_at ?? sp.updated_at;
      const consumedG = Math.max(0, sp.initial_weight_g);
      const nominalG = sp.nominal_weight_g > 0 ? sp.nominal_weight_g : 1000;

      const existing = map.get(key);
      if (existing) {
        existing.count += 1;
        existing.totalConsumedG += consumedG;
        existing.totalNominalG += nominalG;
        if (!existing.colorName && sp.color_name) {
          existing.colorName = sp.color_name;
        }
        if (finishedAt > existing.latestFinishedAt) {
          existing.latestFinishedAt = finishedAt;
        }
        existing.spools.push(sp);
      } else {
        map.set(key, {
          key,
          brand: sp.brand,
          material: sp.material,
          subBrand: sp.sub_brand,
          modelName: `${sp.brand} ${series}`.trim(),
          colorName: sp.color_name,
          colorHex: sp.color_hex,
          diameterMm: sp.diameter_mm,
          count: 1,
          totalConsumedG: consumedG,
          totalNominalG: nominalG,
          latestFinishedAt: finishedAt,
          spools: [sp],
        });
      }
    }

    return Array.from(map.values()).sort(
      (a, b) =>
        b.count - a.count || b.latestFinishedAt.localeCompare(a.latestFinishedAt),
    );
  }, [emptySpools]);

  const filteredGroups = useMemo(() => {
    return modelGroups.filter((g) => {
      if (materialFilter && g.material !== materialFilter) return false;
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        const hay = `${g.modelName} ${g.material} ${g.colorName} ${g.colorHex} ${g.spools.map((s) => s.spool_code).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [modelGroups, materialFilter, search]);

  const selectedGroup = useMemo(
    () => (selectedGroupKey ? modelGroups.find((g) => g.key === selectedGroupKey) ?? null : null),
    [modelGroups, selectedGroupKey],
  );

  const totalConsumedG = useMemo(
    () => emptySpools.reduce((sum, s) => sum + Math.max(0, s.initial_weight_g), 0),
    [emptySpools],
  );

  return (
    <div className="space-y-4">
      {/* 顶部归档汇总 */}
      <div className="grid grid-cols-3 gap-3">
        <div className="rounded-2xl border border-slate-200/80 bg-white p-3.5 shadow-xs">
          <div className="text-xs text-slate-500">已用完型号</div>
          <div className="mt-1 text-2xl font-bold text-slate-900">
            {modelGroups.length}
            <span className="ml-1 text-xs font-normal text-slate-400">种</span>
          </div>
        </div>
        <div className="rounded-2xl border border-slate-200/80 bg-white p-3.5 shadow-xs">
          <div className="text-xs text-slate-500">已用完总卷数</div>
          <div className="mt-1 text-2xl font-bold text-slate-900">
            {emptySpools.length}
            <span className="ml-1 text-xs font-normal text-slate-400">卷</span>
          </div>
        </div>
        <div className="rounded-2xl border border-slate-200/80 bg-white p-3.5 shadow-xs">
          <div className="text-xs text-slate-500">累计消耗（纠偏后）</div>
          <div className="mt-1 text-2xl font-bold text-emerald-700">
            {(totalConsumedG / 1000).toFixed(2)}
            <span className="ml-1 text-xs font-normal text-slate-400">kg</span>
          </div>
        </div>
      </div>

      {/* 筛选条 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Archive className="h-4 w-4 text-slate-500" />
          <h2 className="text-sm font-bold text-slate-900">已用完耗材（按型号汇总）</h2>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative w-44">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜品牌/型号/颜色..."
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
        </div>
      </div>

      {/* 按型号聚合卡片列表 */}
      {filteredGroups.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-200 bg-white py-14 text-center text-sm text-slate-400">
          暂无已物理用完的耗材记录
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {filteredGroups.map((group) => (
            <button
              key={group.key}
              type="button"
              onClick={() => setSelectedGroupKey(group.key)}
              className="flex flex-col rounded-2xl border border-slate-200/80 bg-white p-4 text-left shadow-xs transition hover:border-emerald-300 hover:shadow-md"
            >
              <div className="flex w-full items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                  <SpoolSwatch colorHex={group.colorHex} percent={100} size="md" />
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold text-slate-900">
                      {group.modelName}
                    </div>
                    <div className="mt-0.5 truncate text-xs text-slate-500">
                      {group.colorName || `#${group.colorHex.slice(0, 6)}`} · {group.diameterMm}mm
                    </div>
                  </div>
                </div>

                <div className="shrink-0 rounded-xl bg-slate-900 px-2.5 py-1 text-right text-white">
                  <span className="font-mono text-base font-bold leading-none">{group.count}</span>
                  <span className="ml-0.5 text-[11px] font-medium text-slate-300">卷</span>
                </div>
              </div>

              <div className="mt-3 flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2 text-xs">
                <div>
                  <span className="text-[11px] text-slate-400">累计消耗 </span>
                  <span className="font-mono font-semibold text-slate-800">
                    {formatConsumedWeight(group.totalConsumedG)}
                  </span>
                </div>
                <div className="text-[11px] text-slate-500">
                  最近 {formatDateTime(group.latestFinishedAt)}
                </div>
              </div>
            </button>
          ))}
        </div>
      )}

      {/* 点击型号卡片后展示该型号下的归档记录（支持溯源或误标恢复） */}
      <Modal
        open={selectedGroup !== null}
        title={selectedGroup ? `${selectedGroup.modelName} · 共 ${selectedGroup.count} 卷` : '型号明细'}
        onClose={() => setSelectedGroupKey(null)}
      >
        {selectedGroup && (
          <div className="space-y-3 text-xs">
            <div className="flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2.5">
              <div className="flex items-center gap-2.5">
                <SpoolSwatch colorHex={selectedGroup.colorHex} percent={100} size="sm" />
                <div>
                  <div className="font-semibold text-slate-800">
                    {selectedGroup.colorName || `#${selectedGroup.colorHex.slice(0, 6)}`} ·{' '}
                    {selectedGroup.diameterMm}mm
                  </div>
                  <div className="text-[11px] text-slate-500">
                    累计消耗 {formatConsumedWeight(selectedGroup.totalConsumedG)}（标称{' '}
                    {formatConsumedWeight(selectedGroup.totalNominalG)}）
                  </div>
                </div>
              </div>
              <span className="rounded-lg bg-slate-900 px-2 py-0.5 font-mono font-semibold text-white">
                {selectedGroup.count} 卷
              </span>
            </div>

            <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
              {selectedGroup.spools.map((sp) => (
                <button
                  key={sp.id}
                  type="button"
                  onClick={() => setDetailSpoolId(sp.id)}
                  className="flex w-full items-center justify-between px-3 py-2.5 text-left transition hover:bg-slate-50"
                >
                  <div>
                    <div className="font-mono font-semibold text-slate-800">{sp.spool_code}</div>
                    <div className="text-[11px] text-slate-500">
                      用完于 {formatDateTime(sp.finished_at ?? sp.updated_at)}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-semibold text-slate-700">
                      {Math.round(sp.initial_weight_g)}g
                    </span>
                    <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}
      </Modal>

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
