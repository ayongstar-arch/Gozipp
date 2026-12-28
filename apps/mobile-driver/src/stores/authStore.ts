/**
 * authStore.ts — Zustand Auth State (Production)
 * Persisted to localStorage for session continuity
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import { API_BASE_URL } from '../constants';

export interface UserProfile {
  id: string;
  name: string;
  phone: string;
  email: string;
  avatarSeed: string;
  pointsBalance: number;
  freeRidesRemaining: number;
  avatarUrl?: string;
  referralCode?: string;
  role?: string;
}

type AuthStep =
  | 'ONBOARDING'
  | 'LOGIN'
  | 'LOGIN_PIN'
  | 'REGISTER'
  | 'OTP'
  | 'PENDING'
  | 'SETUP_PIN'
  | 'APP_SHELL';

interface AuthState {
  token: string | null;
  refreshToken: string | null;
  user: UserProfile | null;
  authStep: AuthStep;

  // Actions
  setToken: (token: string | null, refresh?: string | null) => void;
  setUser: (user: UserProfile | null) => void;
  setAuthStep: (step: AuthStep) => void;
  updatePointsBalance: (balance: number) => void;
  logout: () => void;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set, get) => ({
      token: null,
      refreshToken: null,
      user: null,
      authStep: 'ONBOARDING',

      setToken: (token, refreshToken = null) => set({ token, refreshToken }),
      setUser: (user) => set({ user }),
      setAuthStep: (authStep) => set({ authStep }),
      updatePointsBalance: (balance) =>
        set((state) => ({
          user: state.user ? { ...state.user, pointsBalance: balance } : null,
        })),
      logout: async () => {
        // Native apps have no session cookie, so the token to cancel goes in the body.
        const { refreshToken } = get();
        void fetch(`${API_BASE_URL}/api/v1/auth/logout`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken: refreshToken || undefined }),
        }).catch(() => {});
        localStorage.removeItem('gozipp_access_token');
        set({
          token: null,
          refreshToken: null,
          user: null,
          authStep: 'LOGIN',
        });
      },
    }),
    {
      name: 'gozipp-auth-storage',
      partialize: (state) => ({
        user: state.user,
        authStep: state.authStep === 'APP_SHELL' ? 'APP_SHELL' : 'LOGIN',
      }),
    }
  )
);
