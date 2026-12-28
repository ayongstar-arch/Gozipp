/**
 * authStore.ts — Zustand Auth State (Production)
 * Persisted to localStorage for session continuity with PIN lock enforcement
 * Automatically defaults to LOGIN_PIN for registered users with a PIN
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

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
}

type AuthStep =
  | 'ONBOARDING'
  | 'LOGIN'
  | 'LOGIN_PIN'
  | 'REGISTER_METHOD'
  | 'REGISTER'
  | 'OTP'
  | 'SETUP_PIN'
  | 'APP_SHELL';

type OtpPurpose = 'REGISTER' | 'RESET_PIN' | 'VERIFY_DEVICE';

interface AuthState {
  user: UserProfile | null;
  authStep: AuthStep;
  otpPurpose: OtpPurpose;
  /** Proof that the PIN was right on a new device; the OTP step sends it back. Memory only. */
  deviceTicket: string | null;

  // Actions
  setUser: (user: UserProfile | null) => void;
  setAuthStep: (step: AuthStep) => void;
  setOtpPurpose: (purpose: OtpPurpose) => void;
  requireDeviceOtp: (ticket: string) => void;
  updatePointsBalance: (balance: number) => void;
  logout: () => void;
  switchAccount: () => void;
}

const hasVerifiedDevicePin = (): boolean =>
  typeof window !== 'undefined' &&
  Boolean(localStorage.getItem('gozipp_saved_phone')) &&
  localStorage.getItem('gozipp_has_pin') === 'true';

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      user: null,
      authStep: 'LOGIN',
      otpPurpose: 'REGISTER',
      deviceTicket: null,

      setUser: (user) => {
        if (typeof window !== 'undefined' && user?.name && localStorage.getItem('gozipp_has_pin') === 'true') {
          localStorage.setItem('gozipp_saved_name', user.name);
        }
        set({ user });
      },
      setAuthStep: (authStep) => set({ authStep }),
      setOtpPurpose: (otpPurpose) => set({ otpPurpose }),
      requireDeviceOtp: (deviceTicket) => set({ deviceTicket, otpPurpose: 'VERIFY_DEVICE', authStep: 'OTP' }),
      updatePointsBalance: (balance) =>
        set((state) => ({
          user: state.user ? { ...state.user, pointsBalance: balance } : null,
        })),
      logout: () => {
        if (typeof window !== 'undefined') {
          sessionStorage.removeItem('gozipp_pin_passed');
          localStorage.removeItem('gozipp_pin_passed');
          localStorage.removeItem('gozipp_access_token');
          // Someone who just signed out should not be met by a face scan that signs them back in.
          sessionStorage.setItem('gozipp_signed_out', 'true');
        }
        // Retain saved phone on device only when a verified PIN exists
        set(() => ({
          authStep: hasVerifiedDevicePin() ? 'LOGIN_PIN' : 'LOGIN',
          otpPurpose: 'REGISTER',
        }));
      },
      switchAccount: () => {
        if (typeof window !== 'undefined') {
          sessionStorage.removeItem('gozipp_pin_passed');
          localStorage.removeItem('gozipp_pin_passed');
          localStorage.removeItem('gozipp_access_token');
          localStorage.removeItem('gozipp_saved_phone');
          localStorage.removeItem('gozipp_saved_name');
          localStorage.removeItem('gozipp_has_pin');
          sessionStorage.setItem('gozipp_explicit_switch', 'true');
        }
        set({
          user: null,
          authStep: 'LOGIN',
          otpPurpose: 'REGISTER',
        });
      },
    }),
    {
      name: 'gozipp-auth-storage',
      partialize: (state) => ({
        user: state.user,
        // Always require PIN verification on returning sessions only if a verified PIN exists
        authStep: hasVerifiedDevicePin() ? 'LOGIN_PIN' : 'LOGIN',
      }),
    }
  )
);
