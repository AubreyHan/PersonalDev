import React, { useEffect, useState } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { useAuthStore } from './stores/useAuthStore';
import { hasPendingStudyWords } from './stores/useStudyStore';
import { triggerSync } from './db/syncEngine';
import { AppLayout } from './components/common/AppLayout';
import { LoginPage } from './pages/LoginPage';
import { AdminDashboard } from './pages/admin/AdminDashboard';
import { WordLibraryPage } from './pages/words/WordLibraryPage';
import { StudyPage } from './pages/study/StudyPage';
import { ReviewPage } from './pages/review/ReviewPage';
import { AnalyticsPage } from './pages/analytics/AnalyticsPage';
import type { UserRole } from '@shared/types';

// 常规成员首页智能分发：有未学/待学新词时自动直接进入学习阶段
const UserHomeRedirect: React.FC = () => {
  const [target, setTarget] = useState<'/study' | '/words' | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      if (typeof navigator === 'undefined' || navigator.onLine) {
        await triggerSync().catch(() => {});
      }
      const hasPending = await hasPendingStudyWords().catch(() => false);
      if (active) {
        setTarget(hasPending ? '/study' : '/words');
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  if (!target) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-slate-400 text-sm">
        正在同步个人词库...
      </div>
    );
  }
  return <Navigate to={target} replace />;
};

// 路由守卫高阶组件
const ProtectedRoute: React.FC<{
  children: React.ReactNode;
  allowedRoles?: UserRole[];
}> = ({ children, allowedRoles }) => {
  const { user } = useAuthStore();

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  if (allowedRoles && !allowedRoles.includes(user.role)) {
    if (user.role === 'admin') return <Navigate to="/admin" replace />;
    return <Navigate to="/words" replace />;
  }

  return <AppLayout>{children}</AppLayout>;
};

export const App: React.FC = () => {
  const { user } = useAuthStore();

  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<LoginPage />} />

        {/* 根路径路由分发 */}
        <Route
          path="/"
          element={
            !user ? (
              <Navigate to="/login" replace />
            ) : user.role === 'admin' ? (
              <Navigate to="/admin" replace />
            ) : (
              <UserHomeRedirect />
            )
          }
        />

        {/* Admin 路由 */}
        <Route
          path="/admin"
          element={
            <ProtectedRoute allowedRoles={['admin']}>
              <AdminDashboard />
            </ProtectedRoute>
          }
        />

        {/* User 专属词库与学习复习路由 */}
        <Route
          path="/words"
          element={
            <ProtectedRoute allowedRoles={['user']}>
              <WordLibraryPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/study"
          element={
            <ProtectedRoute allowedRoles={['user']}>
              <StudyPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/review"
          element={
            <ProtectedRoute allowedRoles={['user']}>
              <ReviewPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/analytics"
          element={
            <ProtectedRoute allowedRoles={['user']}>
              <AnalyticsPage />
            </ProtectedRoute>
          }
        />

        {/* 未知路由回退 */}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
};

export default App;
