import React from 'react';
import { X } from 'lucide-react';
import { rgbaHexToCss, STATUS_META } from '../constants/presets';

export function SpoolSwatch({
  colorHex,
  size = 'md',
}: {
  colorHex?: string | null;
  size?: 'sm' | 'md' | 'lg';
}) {
  const cssColor = rgbaHexToCss(colorHex);
  const dim =
    size === 'sm' ? 'h-5 w-5 border-[4px]' : size === 'lg' ? 'h-12 w-12 border-[9px]' : 'h-9 w-9 border-[7px]';
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center rounded-full bg-white shadow-inner ring-1 ring-slate-300/80 ${dim}`}
      style={{ borderColor: cssColor }}
      title={`#${(colorHex ?? '').replace(/^#/, '')}`}
    >
      <span className="h-1.5 w-1.5 rounded-full bg-slate-300" />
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
