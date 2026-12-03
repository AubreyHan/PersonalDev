import React from 'react';
import { X } from 'lucide-react';
import { rgbaHexToCss, STATUS_META } from '../constants/presets';

function isVeryLightColor(hexCss: string): boolean {
  const m = hexCss.replace(/^#/, '');
  if (m.length !== 6) return false;
  const r = parseInt(m.slice(0, 2), 16);
  const g = parseInt(m.slice(2, 4), 16);
  const b = parseInt(m.slice(4, 6), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.88;
}

export function SpoolSwatch({
  colorHex,
  percent,
  isNegative = false,
  size = 'md',
}: {
  colorHex?: string | null;
  /** 0~100 剩余百分比；不传时默认显示 100% 满圈 */
  percent?: number | null;
  isNegative?: boolean;
  size?: 'sm' | 'md' | 'lg';
}) {
  const cssColor = rgbaHexToCss(colorHex);
  const clampedPct =
    percent === undefined || percent === null
      ? 100
      : Math.min(100, Math.max(0, percent));

  const radius = 13.5;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - clampedPct / 100);
  const lightFilament = isVeryLightColor(cssColor);
  const trackColor = lightFilament ? '#cbd5e1' : '#e2e8f0';

  const dim =
    size === 'sm' ? 'h-6 w-6' : size === 'lg' ? 'h-12 w-12' : 'h-10 w-10';

  const titleText =
    percent !== undefined && percent !== null
      ? `#${(colorHex ?? '').replace(/^#/, '')} · 余量 ${Math.round(clampedPct)}%`
      : `#${(colorHex ?? '').replace(/^#/, '')}`;

  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center ${dim}`}
      title={titleText}
    >
      <svg viewBox="0 0 40 40" className="h-full w-full" aria-hidden="true">
        {/* 外圈料盘边缘（超额负余量时显示醒目玫红细环） */}
        <circle
          cx="20"
          cy="20"
          r="18.8"
          fill="#ffffff"
          stroke={isNegative ? '#f43f5e' : '#cbd5e1'}
          strokeWidth={isNegative ? '1.6' : '1.1'}
        />

        {/* 空余轨道底环 */}
        <circle
          cx="20"
          cy="20"
          r={radius}
          fill="none"
          stroke={trackColor}
          strokeWidth="8.2"
        />

        {/* 按余量百分比从 12 点钟方向顺时针填充耗材真实颜色 */}
        {clampedPct > 0 && (
          <circle
            cx="20"
            cy="20"
            r={radius}
            fill="none"
            stroke={cssColor}
            strokeWidth="8.2"
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
            strokeLinecap="butt"
            transform="rotate(-90 20 20)"
          />
        )}

        {/* 浅色/白色耗材增加极细边缘分隔，避免与白底融为一体 */}
        {lightFilament && clampedPct > 0 && (
          <circle
            cx="20"
            cy="20"
            r="17.5"
            fill="none"
            stroke="#94a3b8"
            strokeWidth="0.6"
            strokeDasharray={2 * Math.PI * 17.5}
            strokeDashoffset={2 * Math.PI * 17.5 * (1 - clampedPct / 100)}
            transform="rotate(-90 20 20)"
          />
        )}

        {/* 中心料盘轴心 */}
        <circle
          cx="20"
          cy="20"
          r="8.8"
          fill="#ffffff"
          stroke="#cbd5e1"
          strokeWidth="1"
        />
        <circle cx="20" cy="20" r="3" fill="#cbd5e1" />
      </svg>
    </span>
  );
}

export function StatusBadge({ status }: { status: string }) {
  const meta = STATUS_META[status] ?? {
    label: status,
    badgeClass: 'bg-slate-100 text-slate-600',
  };
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${meta.badgeClass}`}>
      {meta.label}
    </span>
  );
}

export function Modal({
  open,
  title,
  onClose,
  children,
  maxWidth = 'max-w-lg',
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  maxWidth?: string;
}) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/50 p-0 backdrop-blur-[1px] sm:items-center sm:p-4">
      <div
        className={`flex max-h-[90vh] w-full ${maxWidth} flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl`}
      >
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5">
          <h3 className="text-base font-semibold text-slate-900">{title}</h3>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600"
            aria-label="关闭"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="overflow-y-auto px-5 py-4">{children}</div>
      </div>
    </div>
  );
}
