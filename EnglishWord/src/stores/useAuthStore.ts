import { create } from 'zustand';
import {
  apiRequest,
  getStoredToken,
  getStoredUser,
  setStoredAuth,
  clearStoredAuth,
  clearStoredDbOwner,
  registerUnauthorizedHandler,
} from '../services/apiClient';
import { clearAllLocalUserData } from '../db';
import { ensureLocalDbIsolation, triggerSync } from '../db/syncEngine';
import { useStudyStore } from './useStudyStore';
import { useReviewStore } from './useReviewStore';
import type { User } from '../../shared/types';

interface LogoutOptions {
  skipRemoteFlush?: boolean;
}

interface AuthState {
  token: string | null;
  user: User | null;
  isLoading: boolean;
  login: (username: string, pass: string) => Promise<User>;
  logout: (options?: LogoutOptions) => Promise<void>;
  updateUserDisplayName: (name: string) => void;
}

export const useAuthStore = create<AuthState>((set) => ({
  token: getStoredToken(),
  user: getStoredUser(),
  isLoading: false,

  login: async (username: string, pass: string) => {
    set({ isLoading: true });
    try {
      const data = await apiRequest('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username, password: pass }),
      });

      const loggedInUser: User = data.user;
      await ensureLocalDbIsolation(loggedInUser.id);
      setStoredAuth(data.token, loggedInUser);

      useStudyStore.getState().resetStore();
      useReviewStore.getState().resetStore();

      set({ token: data.token, user: loggedInUser, isLoading: false });

      if (loggedInUser.role !== 'admin') {
        await triggerSync().catch(() => {});
      }

      return loggedInUser;
    } catch (err) {
      set({ isLoading: false });
      throw err;
    }
  },

  logout: async (options?: LogoutOptions) => {
    const canFlush =
      !options?.skipRemoteFlush &&
      typeof navigator !== 'undefined' &&
      navigator.onLine &&
      !!getStoredToken();

    if (canFlush) {
      try {
        await Promise.race([
          triggerSync(),
          new Promise((resolve) => setTimeout(resolve, 800)),
        ]);
      } catch {
        // 忽略登出前最佳努力同步异常
      }
    }

    await clearAllLocalUserData().catch(() => {});
    clearStoredDbOwner();
    clearStoredAuth();
    useStudyStore.getState().resetStore();
    useReviewStore.getState().resetStore();

    set({ token: null, user: null });
  },

  updateUserDisplayName: (displayName: string) => {
    set((state) => {
      if (!state.user) return state;
      const updated = { ...state.user, displayName };
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('english_word_user', JSON.stringify(updated));
      }
      return { user: updated };
    });
  },
}));

registerUnauthorizedHandler(() => {
  useAuthStore.getState().logout({ skipRemoteFlush: true }).catch(() => {});
});
