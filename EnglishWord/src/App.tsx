import React from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { useAuthStore } from './stores/useAuthStore';
import { AppLayout } from './components/common/AppLayout';
import { LoginPage } from './pages/LoginPage';
import { AdminDashboard } from './pages/admin/AdminDashboard';
import { TeacherWordList } from './pages/teacher/TeacherWordList';
import { TeacherAnalytics } from './pages/teacher/TeacherAnalytics';
import { StudyPage } from './pages/student/StudyPage';
import { ReviewPage } from './pages/student/ReviewPage';
import type { UserRole } from '@shared/types';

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
    // 角色不匹配，重定向到该角色的主页面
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
              <Navigate to="/words" replace />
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
            <ProtectedRoute allowedRoles={['user', 'teacher', 'student']}>
              <TeacherWordList />
            </ProtectedRoute>
          }
        />
        <Route
          path="/study"
          element={
            <ProtectedRoute allowedRoles={['user', 'teacher', 'student']}>
              <StudyPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/review"
          element={
            <ProtectedRoute allowedRoles={['user', 'teacher', 'student']}>
              <ReviewPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/analytics"
          element={
            <ProtectedRoute allowedRoles={['user', 'teacher', 'student']}>
              <TeacherAnalytics />
            </ProtectedRoute>
          }
        />

        {/* 历史路由平滑重定向 */}
        <Route path="/teacher/words" element={<Navigate to="/words" replace />} />
        <Route path="/teacher/analytics" element={<Navigate to="/analytics" replace />} />
        <Route path="/student/home" element={<Navigate to="/words" replace />} />
        <Route path="/student/study" element={<Navigate to="/study" replace />} />
        <Route path="/student/review" element={<Navigate to="/review" replace />} />

        {/* 未知路由回退 */}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
};

export default App;
