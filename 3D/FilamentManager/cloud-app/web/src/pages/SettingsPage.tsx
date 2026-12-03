import React, { useState } from 'react';
import {
  AlertCircle,
  Check,
  KeyRound,
  LogOut,
  Pencil,
  Printer as PrinterIcon,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { api, type Printer } from '../api/client';
import { formatDateTime } from '../constants/presets';

interface SettingsPageProps {
  printers: Printer[];
  onRefresh: () => Promise<void>;
  onLogout: () => Promise<void>;
  onToast: (msg: string) => void;
}

export function SettingsPage({ printers, onRefresh, onLogout, onToast }: SettingsPageProps) {
  const [editingPrinter, setEditingPrinter] = useState<{ id: string; name: string } | null>(null);
  const [editingAms, setEditingAms] = useState<{ printerId: string; amsId: string; name: string } | null>(null);

  // Change password state
  const [currentPwd, setCurrentPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [confirmPwd, setConfirmPwd] = useState('');
  const [pwdError, setPwdError] = useState('');
  const [pwdSaving, setPwdSaving] = useState(false);

  async function savePrinterName() {
    if (!editingPrinter || !editingPrinter.name.trim()) return;
    try {
      const res = await api.printers.rename(editingPrinter.id, editingPrinter.name.trim());
      setEditingPrinter(null);
      await onRefresh();
      onToast(`打印机已重命名为「${res.name}」，同步更新 ${res.updated_spools_count} 卷在机库存`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '重命名失败');
    }
  }

  async function saveAmsName() {
    if (!editingAms || !editingAms.name.trim()) return;
    try {
      const res = await api.printers.renameAms(
        editingAms.printerId,
        editingAms.amsId,
        editingAms.name.trim(),
      );
      setEditingAms(null);
      await onRefresh();
      onToast(`AMS 已重命名为「${res.name}」，同步更新 ${res.updated_spools_count} 卷在机库存`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '重命名失败');
    }
  }

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    setPwdError('');
    if (newPwd.length < 6) {
      setPwdError('新密码长度至少 6 位');
      return;
    }
    if (newPwd !== confirmPwd) {
      setPwdError('两次输入的新密码不一致');
      return;
    }
    setPwdSaving(true);
    try {
      await api.auth.changePassword(currentPwd, newPwd);
      setCurrentPwd('');
      setNewPwd('');
      setConfirmPwd('');
      onToast('管理员密码已修改，其他旧设备会话已自动失效');
    } catch (err) {
      setPwdError(err instanceof Error ? err.message : '修改密码失败');
    } finally {
      setPwdSaving(false);
    }
  }

  return (
    <div className="space-y-5">
      {/* 打印机与 AMS 命名与诊断 */}
      <section className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs">
        <div className="mb-3 flex items-center justify-between">
          <div>
            <h2 className="text-sm font-bold text-slate-900">设备状态与自定义命名</h2>
            <p className="text-xs text-slate-500">
              给打印机与 AMS 起易记的名字，所有库存与项目报表立即同步显示，且不被边缘上报覆盖
            </p>
          </div>
        </div>

        {printers.length === 0 ? (
          <div className="rounded-xl bg-slate-50 p-4 text-center text-xs text-slate-500">
            暂未检测到在线设备。请在 ESXi 上启动 `edge-agent` 采集端并指向本服务地址。
          </div>
        ) : (
          <div className="space-y-3">
            {printers.map((p) => {
              const isEditingThisPrinter = editingPrinter?.id === p.id;
              return (
                <div key={p.id} className="rounded-xl border border-slate-200 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <PrinterIcon className="h-4 w-4 text-slate-600" />
                      {isEditingThisPrinter ? (
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            autoFocus
                            value={editingPrinter.name}
                            onChange={(e) =>
                              setEditingPrinter({ ...editingPrinter, name: e.target.value })
                            }
                            className="rounded-lg border border-emerald-400 px-2 py-1 text-xs outline-none"
                          />
                          <button
                            type="button"
                            onClick={savePrinterName}
                            className="inline-flex items-center gap-0.5 rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white"
                          >
                            <Check className="h-3.5 w-3.5" />
                            保存
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingPrinter(null)}
                            className="rounded-lg bg-slate-100 px-2 py-1 text-xs text-slate-600"
                          >
                            取消
                          </button>
                        </div>
                      ) : (
                        <>
                          <span className="text-sm font-semibold text-slate-900">{p.name}</span>
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-500">
                            {p.model}
                          </span>
                          <button
                            type="button"
                            onClick={() => setEditingPrinter({ id: p.id, name: p.name })}
                            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                            title="重命名打印机"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                        </>
                      )}
                    </div>

                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium ${
                        p.is_online
                          ? 'bg-emerald-50 text-emerald-700'
                          : 'bg-slate-100 text-slate-500'
                      }`}
                    >
                      {p.is_online ? <Wifi className="h-3 w-3" /> : <WifiOff className="h-3 w-3" />}
                      {p.is_online ? '在线' : '离线'}
                    </span>
                  </div>

                  <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-500">
                    <span>最近心跳：{formatDateTime(p.last_seen_at)}</span>
                    <span>打印状态：{p.last_gcode_state ?? '-'}</span>
                    <span className="font-mono text-slate-400">SN: {p.serial}</span>
                  </div>

                  {p.last_sync_error && (
                    <div className="mt-2 flex items-center gap-1.5 rounded-lg bg-rose-50 px-2.5 py-1.5 text-xs text-rose-700">
                      <AlertCircle className="h-4 w-4 shrink-0" />
                      采集诊断告警：{p.last_sync_error}
                    </div>
                  )}

                  {/* 挂载的 AMS 单元列表 */}
                  {p.ams_units.length > 0 && (
                    <div className="mt-3 space-y-1.5 border-t border-slate-100 pt-2.5">
                      <div className="text-[11px] font-medium text-slate-500">挂载的 AMS 单元</div>
                      {p.ams_units.map((u) => {
                        const isEditingThisAms =
                          editingAms?.printerId === p.id && editingAms?.amsId === u.ams_id;
                        return (
                          <div
                            key={u.ams_id}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2 text-xs"
                          >
                            {isEditingThisAms ? (
                              <div className="flex items-center gap-1.5">
                                <input
                                  type="text"
                                  autoFocus
                                  value={editingAms.name}
                                  onChange={(e) =>
                                    setEditingAms({ ...editingAms, name: e.target.value })
                                  }
                                  className="rounded-lg border border-emerald-400 bg-white px-2 py-1 text-xs outline-none"
                                />
                                <button
                                  type="button"
                                  onClick={saveAmsName}
                                  className="rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white"
                                >
                                  保存
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingAms(null)}
                                  className="rounded-lg bg-slate-200 px-2 py-1 text-xs text-slate-600"
                                >
                                  取消
                                </button>
                              </div>
                            ) : (
                              <div className="flex items-center gap-2">
                                <span className="font-medium text-slate-800">{u.name}</span>
                                <span className="font-mono text-[11px] text-slate-400">
                                  ({u.ams_id} · {u.slot_count} 槽)
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setEditingAms({
                                      printerId: p.id,
                                      amsId: u.ams_id,
                                      name: u.name,
                                    })
                                  }
                                  className="rounded p-1 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
                                  title="重命名 AMS"
                                >
                                  <Pencil className="h-3 w-3" />
                                </button>
                              </div>
                            )}
                            <span className="text-[11px] text-slate-500">
                              {u.temp !== null ? `${u.temp}°C` : ''}
                              {u.humidity !== null ? ` · 湿度 ${u.humidity}` : ''}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 修改主密码 */}
      <section className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs">
        <div className="mb-3 flex items-center gap-2">
          <KeyRound className="h-4 w-4 text-slate-600" />
          <h2 className="text-sm font-bold text-slate-900">修改访问主密码</h2>
        </div>

        <form onSubmit={handleChangePassword} className="max-w-sm space-y-3 text-xs">
          <input
            type="password"
            required
            placeholder="当前密码"
            value={currentPwd}
            onChange={(e) => setCurrentPwd(e.target.value)}
            className="w-full rounded-xl border border-slate-200 px-3 py-2 outline-none focus:border-emerald-500"
          />
          <input
            type="password"
            required
            placeholder="新密码（至少 6 位）"
            value={newPwd}
            onChange={(e) => setNewPwd(e.target.value)}
            className="w-full rounded-xl border border-slate-200 px-3 py-2 outline-none focus:border-emerald-500"
          />
          <input
            type="password"
            required
            placeholder="再次确认新密码"
            value={confirmPwd}
            onChange={(e) => setConfirmPwd(e.target.value)}
            className="w-full rounded-xl border border-slate-200 px-3 py-2 outline-none focus:border-emerald-500"
          />
          {pwdError && <div className="text-rose-600">{pwdError}</div>}
          <button
            type="submit"
            disabled={pwdSaving}
            className="rounded-xl bg-slate-900 px-4 py-2 font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {pwdSaving ? '保存中...' : '更新密码'}
          </button>
        </form>
      </section>

      {/* 退出登录 */}
      <div className="flex justify-end">
        <button
          type="button"
          onClick={onLogout}
          className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-white px-4 py-2 text-xs font-semibold text-rose-600 hover:bg-rose-50"
        >
          <LogOut className="h-4 w-4" />
          退出当前登录
        </button>
      </div>
    </div>
  );
}
