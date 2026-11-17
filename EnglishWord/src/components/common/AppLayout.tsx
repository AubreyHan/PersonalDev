import React, { useState, useEffect } from 'react';
import { useAuthStore } from '../../stores/useAuthStore';
import { ChangePasswordModal } from './ChangePasswordModal';
import {
  BookOpen,
  LogOut,
  KeyRound,
  Wifi,
  WifiOff,
  Sparkles,
  RotateCcw,
  Users,
  Library,
  BarChart3,
} from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';

export const AppLayout: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, logout } = useAuthStore();
  const location = useLocation();
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const [isPwdModalOpen, setIsPwdModalOpen] = useState(false);

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  if (!user) return <>{children}</>;

  const roleNameMap = {
    admin: { label: '管理员', bg: 'bg-purple-100 text-purple-700 border-purple-200' },
    user: { label: '学习者', bg: 'bg-emerald-100 text-emerald-700 border-emerald-200' },
  };

  const currentRole =
    roleNameMap[user.role] || {
      label: '学习者',
      bg: 'bg-emerald-100 text-emerald-700 border-emerald-200',
    };

  const userNavItems = [
    { path: '/words', label: '词库管理', shortLabel: '词库', icon: Library },
    { path: '/study', label: '今日学习', shortLabel: '学习', icon: Sparkles },
    { path: '/review', label: '今日复习', shortLabel: '复习', icon: RotateCcw },
    { path: '/analytics', label: '学情统计', shortLabel: '统计', icon: BarChart3 },
  ];

  return (
    <div
      className={`min-h-screen min-h-[100dvh] bg-slate-50 flex flex-col font-sans ${
        user.role !== 'admin' ? 'pb-[calc(4.25rem+env(safe-area-inset-bottom))] md:pb-0' : ''
      }`}
    >
      {/* 顶部现代化导航栏 */}
      <header className="sticky top-0 z-40 bg-white/85 backdrop-blur-md border-b border-slate-200/80 px-3 sm:px-6 pt-[env(safe-area-inset-top)]">
        <div className="max-w-7xl mx-auto h-14 sm:h-16 flex items-center justify-between gap-2 sm:gap-4">
          {/* Logo 与主标题 */}
          <Link to="/" className="flex items-center gap-2 sm:gap-2.5 group shrink-0">
            <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-gradient-to-tr from-blue-600 to-indigo-500 flex items-center justify-center text-white shadow-md shadow-blue-500/20 group-hover:scale-105 transition-transform shrink-0">
              <BookOpen className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <span className="font-bold text-base sm:text-lg text-slate-900 tracking-tight flex items-center gap-1.5 whitespace-nowrap">
                EnglishWord
                <span className="hidden lg:inline-block whitespace-nowrap text-[10px] uppercase font-bold tracking-wider px-1.5 py-0.5 rounded-full bg-blue-50 text-blue-600 border border-blue-200/60">
                  PWA
                </span>
              </span>
              <span className="text-[11px] text-slate-500 -mt-0.5 hidden xl:block whitespace-nowrap">
                离线优先 · 智能精学与艾宾浩斯复习
              </span>
            </div>
          </Link>

          {/* 桌面端导航菜单 (移动端改至底部 Dock 避免挤压溢出) */}
          <nav className="hidden md:flex items-center gap-1 lg:gap-1.5 shrink-0">
            {user.role === 'admin' ? (
              <Link
                to="/admin"
                className={`flex items-center gap-1.5 px-2.5 lg:px-3 py-1.5 rounded-xl text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                  location.pathname === '/admin'
                    ? 'bg-blue-50 text-blue-600 font-semibold'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                }`}
              >
                <Users className="w-4 h-4 shrink-0" />
                <span>用户管理</span>
              </Link>
            ) : (
              userNavItems.map((item) => {
                const Icon = item.icon;
                const active = location.pathname.startsWith(item.path);
                return (
                  <Link
                    key={item.path}
                    to={item.path}
                    className={`flex items-center gap-1.5 px-2.5 lg:px-3 py-1.5 rounded-xl text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                      active
                        ? 'bg-blue-50 text-blue-600 font-semibold'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </Link>
                );
              })
            )}
          </nav>

          {/* 右侧：离线徽标 + 用户信息 + 操作 */}
          <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
            <div
              className={`flex items-center gap-1 text-xs px-2 py-1 rounded-full border whitespace-nowrap shrink-0 ${
                isOnline
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  : 'bg-amber-50 text-amber-700 border-amber-200 animate-pulse'
              }`}
              title={isOnline ? '云端在线同步已连接' : '当前处于离线模式，本地优先读写'}
            >
              {isOnline ? <Wifi className="w-3.5 h-3.5 shrink-0" /> : <WifiOff className="w-3.5 h-3.5 shrink-0" />}
              <span className="hidden xl:inline">{isOnline ? '在线' : '离线模式'}</span>
            </div>

            <div className="flex items-center gap-1.5 sm:gap-2 pl-1.5 sm:pl-2 border-l border-slate-200 shrink-0">
              <div className="text-right hidden lg:block max-w-[130px]">
                <div className="text-sm font-medium text-slate-800 leading-tight truncate">
                  {user.displayName || user.username}
                </div>
                <div className="text-[11px] text-slate-400 truncate">@{user.username}</div>
              </div>
              <span
                className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border whitespace-nowrap shrink-0 ${currentRole.bg}`}
              >
                {currentRole.label}
              </span>

              <button
                onClick={() => setIsPwdModalOpen(true)}
                title="修改密码"
                className="p-1.5 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors shrink-0"
              >
                <KeyRound className="w-4 h-4" />
              </button>

              <button
                onClick={() => logout()}
                title="退出登录"
                className="p-1.5 rounded-xl text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors shrink-0"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* 主体页面内容 */}
      <main className="flex-1 max-w-7xl w-full mx-auto p-4 sm:p-6 lg:p-8">
        {children}
      </main>

      {/* 移动端底部固定导航栏 */}
      {user.role !== 'admin' && (
        <nav className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur-md border-t border-slate-200 px-2 pt-1.5 pb-[calc(0.375rem+env(safe-area-inset-bottom))] grid grid-cols-4 gap-1">
          {userNavItems.map((item) => {
            const Icon = item.icon;
            const active = location.pathname.startsWith(item.path);
            return (
              <Link
                key={item.path}
                to={item.path}
                className={`flex flex-col items-center justify-center py-1 rounded-xl text-[11px] font-medium transition-colors ${
                  active ? 'text-blue-600 bg-blue-50/70 font-semibold' : 'text-slate-500'
                }`}
              >
                <Icon className="w-4 h-4 mb-0.5 shrink-0" />
                <span className="whitespace-nowrap">{item.shortLabel}</span>
              </Link>
            );
          })}
        </nav>
      )}

      {/* 密码修改模态框 */}
      <ChangePasswordModal isOpen={isPwdModalOpen} onClose={() => setIsPwdModalOpen(false)} />
    </div>
  );
};
