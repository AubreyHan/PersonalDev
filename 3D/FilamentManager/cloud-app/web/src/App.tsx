import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Archive, Disc3, FolderKanban, RefreshCw, Settings } from 'lucide-react';
import {
  api,
  ApiError,
  type Printer,
  type ProjectSummary,
  type Spool,
} from './api/client';
import { FinishedSpoolsPage } from './pages/FinishedSpoolsPage';
import { LoginPage } from './pages/LoginPage';
import { ProjectsPage } from './pages/ProjectsPage';
import { SettingsPage } from './pages/SettingsPage';
import { SpoolsPage } from './pages/SpoolsPage';

type TabKey = 'spools' | 'finished' | 'projects' | 'settings';

export function App() {
  const [authState, setAuthState] = useState<'checking' | 'authed' | 'unauthed'>('checking');
  const [activeTab, setActiveTab] = useState<TabKey>('spools');
  const [spools, setSpools] = useState<Spool[]>([]);
  const [printers, setPrinters] = useState<Printer[]>([]);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [projectTrashCount, setProjectTrashCount] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 3200);
  }, []);

  const refreshAll = useCallback(async () => {
    setRefreshing(true);
    try {
      const [spRes, prRes, pjRes] = await Promise.all([
        api.spools.list(),
        api.printers.list(),
        api.projects.list(),
      ]);
      setSpools(spRes.spools);
      setPrinters(prRes.printers);
      setProjects(pjRes.projects);
      setProjectTrashCount(pjRes.trash_count ?? 0);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setAuthState('unauthed');
      } else {
        showToast(err instanceof Error ? err.message : '数据加载失败');
      }
    } finally {
      setRefreshing(false);
    }
  }, [showToast]);

  useEffect(() => {
    api.auth
      .me()
      .then(() => {
        setAuthState('authed');
      })
      .catch(() => {
        setAuthState('unauthed');
      });
  }, []);

  useEffect(() => {
    if (authState === 'authed') {
      void refreshAll();
    }
  }, [authState, refreshAll]);

  const finishedCount = useMemo(
    () => spools.filter((s) => s.status === 'empty').length,
    [spools],
  );

  async function handleLogout() {
    await api.auth.logout().catch(() => undefined);
    setAuthState('unauthed');
  }

  if (authState === 'checking') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-400">
        正在加载 FilamentManager...
      </div>
    );
  }

  if (authState === 'unauthed') {
    return <LoginPage onSuccess={() => setAuthState('authed')} />;
  }

  const navItems: Array<{ key: TabKey; label: string; icon: React.ReactNode; badge?: number }> = [
    { key: 'spools', label: '耗材库', icon: <Disc3 className="h-4 w-4" /> },
    {
      key: 'finished',
      label: '已用完',
      icon: <Archive className="h-4 w-4" />,
      badge: finishedCount > 0 ? finishedCount : undefined,
    },
    { key: 'projects', label: '打印项目', icon: <FolderKanban className="h-4 w-4" /> },
    { key: 'settings', label: '设备与设置', icon: <Settings className="h-4 w-4" /> },
  ];

  return (
    <div className="min-h-screen bg-slate-50 pb-20 sm:pb-8">
      {/* 顶部导航栏 */}
      <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-white/90 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4">
          <div className="flex items-center gap-6">
            <div className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-slate-900 text-emerald-400">
                <Disc3 className="h-5 w-5" />
              </div>
              <span className="text-sm font-bold tracking-tight text-slate-900">
                FilamentManager
              </span>
            </div>

            {/* 桌面端 Tab 导航 */}
            <nav className="hidden items-center gap-1 sm:flex">
              {navItems.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setActiveTab(item.key)}
                  className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
                    activeTab === item.key
                      ? 'bg-emerald-50 text-emerald-700'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {item.icon}
                  {item.label}
                  {item.badge !== undefined && (
                    <span className="rounded-full bg-slate-200/80 px-1.5 py-0.2 text-[10px] text-slate-700">
                      {item.badge}
                    </span>
                  )}
                </button>
              ))}
            </nav>
          </div>

          <button
            type="button"
            onClick={() => void refreshAll()}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 transition hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            刷新
          </button>
        </div>
      </header>

      {/* 主内容区域 */}
      <main className="mx-auto max-w-6xl px-4 py-4 sm:py-6">
        {activeTab === 'spools' && (
          <SpoolsPage
            spools={spools}
            printers={printers}
            onRefresh={refreshAll}
            onToast={showToast}
          />
        )}
        {activeTab === 'finished' && (
          <FinishedSpoolsPage spools={spools} onRefresh={refreshAll} onToast={showToast} />
        )}
        {activeTab === 'projects' && (
          <ProjectsPage
            projects={projects}
            trashCount={projectTrashCount}
            onRefresh={refreshAll}
            onToast={showToast}
          />
        )}
        {activeTab === 'settings' && (
          <SettingsPage
            printers={printers}
            onRefresh={refreshAll}
            onLogout={handleLogout}
            onToast={showToast}
          />
        )}
      </main>

      {/* 移动端底部 Tab 栏 */}
      <nav className="fixed bottom-0 left-0 right-0 z-30 border-t border-slate-200 bg-white/95 backdrop-blur-md sm:hidden">
        <div className="grid grid-cols-4">
          {navItems.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setActiveTab(item.key)}
              className={`flex flex-col items-center justify-center gap-0.5 py-2.5 text-[11px] font-medium ${
                activeTab === item.key ? 'text-emerald-600' : 'text-slate-500'
              }`}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      </nav>

      {/* 全局 Toast */}
      {toast && (
        <div className="fixed left-1/2 top-16 z-50 -translate-x-1/2 rounded-full bg-slate-900 px-4 py-2 text-xs font-medium text-white shadow-lg">
          {toast}
        </div>
      )}
    </div>
  );
}
