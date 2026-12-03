import React, { useMemo, useState } from 'react';
import { Archive, Search } from 'lucide-react';
import type { Spool } from '../api/client';
import { SpoolDetailModal } from '../components/SpoolDetailModal';
import { SpoolSwatch, StatusBadge } from '../components/SpoolSwatch';
import { formatDateTime } from '../constants/presets';

interface FinishedSpoolsPageProps {
  spools: Spool[];
  onRefresh: () => Promise<void>;
  onToast: (msg: string) => void;
}

export function FinishedSpoolsPage({ spools, onRefresh, onToast }: FinishedSpoolsPageProps) {
  const [materialFilter, setMaterialFilter] = useState('');
  const [search, setSearch] = useState('');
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

  const filtered = useMemo(() => {
    return emptySpools.filter((s) => {
      if (materialFilter && s.material !== materialFilter) return false;
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        const hay = `${s.spool_code} ${s.brand} ${s.material} ${s.sub_brand} ${s.color_name} ${s.notes}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [emptySpools, materialFilter, search]);

  const totalConsumedG = useMemo(
    () => emptySpools.reduce((sum, s) => sum + Math.max(0, s.initial_weight_g), 0),
    [emptySpools],
  );

  return (
    <div className="space-y-4">
      {/* 顶部归档汇总 */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <div className="rounded-2xl border border-slate-200/80 bg-white p-3.5 shadow-xs">
          <div className="text-xs text-slate-500">已物理用完卷数</div>
          <div className="mt-1 text-2xl font-bold text-slate-900">{emptySpools.length}</div>
        </div>
        <div className="rounded-2xl border border-slate-200/80 bg-white p-3.5 shadow-xs">
          <div className="text-xs text-slate-500">已用完累计消耗（纠偏后）</div>
          <div className="mt-1 text-2xl font-bold text-emerald-700">
            {(totalConsumedG / 1000).toFixed(2)}
            <span className="ml-1 text-xs font-normal text-slate-400">kg</span>
          </div>
        </div>
        <div className="col-span-2 rounded-2xl border border-slate-200/80 bg-white p-3.5 shadow-xs sm:col-span-1">
          <div className="text-xs text-slate-500">归档说明</div>
          <div className="mt-1 text-xs text-slate-600">
            仅展示真正物理耗尽的耗材，不占现有库存视图；点击任意卷可查看回溯后的完整历史余量或恢复启用。
          </div>
        </div>
      </div>

      {/* 筛选条 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Archive className="h-4 w-4 text-slate-500" />
          <h2 className="text-sm font-bold text-slate-900">已用完耗材档案</h2>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative w-44">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜编号/品牌/颜色..."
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

      {/* 已用完耗材卡片列表 */}
      {filtered.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-200 bg-white py-14 text-center text-sm text-slate-400">
          暂无已物理用完的耗材记录
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((sp) => {
            const nominalBase = sp.nominal_weight_g > 0 ? sp.nominal_weight_g : 1000;
            return (
              <button
                key={sp.id}
                type="button"
                onClick={() => setDetailSpoolId(sp.id)}
                className="flex flex-col rounded-2xl border border-slate-200/80 bg-white/90 p-4 text-left shadow-xs transition hover:border-slate-300 hover:bg-white hover:shadow-md"
              >
                <div className="flex w-full items-start justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-3">
                    <SpoolSwatch colorHex={sp.color_hex} percent={100} size="md" />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-xs font-semibold text-slate-500">
                          {sp.spool_code}
                        </span>
                        <span className="truncate text-sm font-semibold text-slate-800">
                          {sp.brand} {sp.sub_brand || sp.material}
                        </span>
                      </div>
                      <div className="mt-0.5 text-xs text-slate-500">
                        {sp.color_name || `#${sp.color_hex.slice(0, 6)}`} · {sp.diameter_mm}mm
                      </div>
                    </div>
                  </div>
                  <StatusBadge status="empty" />
                </div>

                <div className="mt-3 grid grid-cols-2 gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs">
                  <div>
                    <div className="text-[11px] text-slate-400">实际总消耗（已纠偏）</div>
                    <div className="font-mono font-semibold text-slate-800">
                      {Math.round(sp.initial_weight_g)}g
                      <span className="ml-1 font-normal text-slate-400">/ 标称 {nominalBase}g</span>
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-[11px] text-slate-400">用完时间</div>
                    <div className="font-medium text-slate-600">{formatDateTime(sp.finished_at ?? sp.updated_at)}</div>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}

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
