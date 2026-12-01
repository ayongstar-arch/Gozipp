/**
 * useAuth.ts — Passenger auth hook for production
 * Flow: first-time registration uses OTP once, then all future access uses PIN.
 */
import { useState, useCallback } from 'react';
import { useAuthStore } from '../stores/authStore';
import { useUIStore } from '../stores/uiStore';
import { apiFetch } from '../services/api';
import { otpExtras, rememberOtpRequest, otpRequestIdFor } from '@/lib/otpClient';

export const useAuth = () => {
  const { setAuthStep, setUser, setOtpPurpose, user, logout: storeLogout } = useAuthStore();
  const { setIsLoading, setToastMessage } = useUIStore();
  const [error, setError] = useState<string | null>(null);

  // --- STEP 1: Request OTP for first-time registration only ---
  const requestOtp = useCallback(async (
    phoneNumber: string,
    isRegistering?: boolean,
    name?: string,
    purpose: 'REGISTER' | 'RESET_PIN' = 'REGISTER'
  ): Promise<boolean> => {
    setIsLoading(true);
    setError(null);
    try {
      if (!isRegistering && purpose !== 'RESET_PIN') {
        throw new Error('OTP ใช้เฉพาะการสมัครครั้งแรกเท่านั้น');
      }

      const otpRes = await apiFetch('/api/v1/auth/request-otp', {
        method: 'POST',
        body: JSON.stringify({ phoneNumber, purpose, ...(await otpExtras()) }),
      });
      rememberOtpRequest(phoneNumber, otpRes);

      setUser({
        id: '',
        name: name || '',
        phone: phoneNumber,
        email: '',
        avatarSeed: 'user',
        pointsBalance: 0,
        freeRidesRemaining: 3,
      });
      setOtpPurpose(purpose);
      setAuthStep('OTP');
      setToastMessage('OTP ถูกส่งไปยังเบอร์ของคุณแล้ว');
      return true;
    } catch (err: any) {
      setError(err.message);
      return false;
    } finally {
      setIsLoading(false);
    }
  }, [setAuthStep, setUser, setOtpPurpose, setIsLoading, setToastMessage]);

  // --- STEP 2: Verify OTP (first-time registration only) ---
  const verifyOtp = useCallback(async (
    phoneNumber: string,
    otp: string,
    isRegistering: boolean,
    name?: string
  ): Promise<boolean> => {
    setIsLoading(true);
    setError(null);
    try {
      if (!isRegistering) {
        throw new Error('OTP ใช้เฉพาะการสมัครครั้งแรกเท่านั้น');
      }

      const data = await apiFetch('/api/v1/auth/verify-otp', {
        method: 'POST',
        body: JSON.stringify({
          phoneNumber,
          otp,
          otpRequestId: otpRequestIdFor(phoneNumber),
          purpose: 'REGISTER',
          name: name || 'ผู้ใช้งานใหม่',
        }),
      });

      if (data.success || data.user || data.passengerId) {
        // Read active promotion points from cached config if available
        let promoPoints = 60;
        if (typeof window !== 'undefined') {
          try {
            const cached = localStorage.getItem('gozipp_promotions_config');
            if (cached) {
              const parsed = JSON.parse(cached);
              const p = parsed.find((item: any) => item.type === 'NEW_PASSENGER' && item.isActive);
              if (p && typeof p.points === 'number') promoPoints = p.points;
            }
          } catch {}
        }
        const finalBalance = (typeof data.pointsBalance === 'number' && data.pointsBalance > 0)
          ? data.pointsBalance
          : promoPoints;

        const passengerId = data.passengerId || data.user?.id || '';
        if (typeof window !== 'undefined' && passengerId) {
          localStorage.setItem('gozipp_passenger_id', passengerId);
        }

        setUser({
          id: passengerId,
          name: data.name || data.user?.name || name || '',
          phone: phoneNumber,
          email: data.user?.email || '',
          avatarSeed: (data.passengerId || data.user?.id || 'user').slice(0, 8),
          pointsBalance: finalBalance,
          freeRidesRemaining: data.freeRidesRemaining ?? 3,
        });

        try {
          const statusData = await apiFetch('/api/v1/auth/check-status', {
            method: 'POST',
            body: JSON.stringify({ phoneNumber, role: 'PASSENGER' }),
          });
          if (statusData.hasPin) {
            setAuthStep('APP_SHELL');
          } else {
            setAuthStep('SETUP_PIN');
          }
        } catch {
          setAuthStep('APP_SHELL');
        }
        return true;
      }

      return false;
    } catch (err: any) {
      setError(err.message);
      return false;
    } finally {
      setIsLoading(false);
    }
  }, [setAuthStep, setIsLoading, setUser]);

  // --- STEP 3: Setup PIN (first time) ---
  const setupPin = useCallback(async (pin: string): Promise<boolean> => {
    setIsLoading(true);
    setError(null);
    try {
      if (!/^\d{6}$/.test(pin)) {
        throw new Error('PIN ต้องเป็นตัวเลข 6 หลัก');
      }
      const userId = user?.id || (typeof window !== 'undefined' ? localStorage.getItem('gozipp_passenger_id') : undefined);
      const data = await apiFetch('/api/v1/auth/set-pin', {
        method: 'POST',
        body: JSON.stringify({ pin, role: 'PASSENGER', userId }),
      });

      if (typeof window !== 'undefined') {
        if (data?.accessToken) {
          localStorage.setItem('gozipp_access_token', data.accessToken);
        }
        if (data?.userId) {
          localStorage.setItem('gozipp_passenger_id', data.userId);
        }
        const phone = user?.phone || localStorage.getItem('gozipp_saved_phone');
        if (phone) localStorage.setItem('gozipp_saved_phone', phone);
        if (user?.name) localStorage.setItem('gozipp_saved_name', user.name);
        localStorage.setItem('gozipp_has_pin', 'true');
        sessionStorage.setItem('gozipp_pin_passed', 'true');
        sessionStorage.removeItem('gozipp_explicit_switch');
      }

      setToastMessage('ตั้ง PIN สำเร็จ!');
      return true;
    } catch (err: any) {
      setError(err.message);
      return false;
    } finally {
      setIsLoading(false);
    }
  }, [setIsLoading, setToastMessage, user?.id, user?.phone, user?.name]);

  // --- STEP 3 ALT: Login with PIN (returning user) ---
  const loginWithPin = useCallback(async (phoneNumber: string, pin: string): Promise<boolean> => {
    setIsLoading(true);
    setError(null);
    try {
      if (!/^\d{6}$/.test(pin)) {
        throw new Error('PIN ต้องเป็นตัวเลข 6 หลัก');
      }
      const data = await apiFetch('/api/v1/auth/login-pin', {
        method: 'POST',
        body: JSON.stringify({ phoneNumber, pin, role: 'PASSENGER' }),
      });

      setUser({
        id: data.user.id,
        name: data.user.name,
        phone: data.user.phone,
        email: data.user.email || '',
        avatarSeed: data.user.id.slice(0, 8),
        pointsBalance: data.user.pointsBalance ?? 0,
        freeRidesRemaining: data.user.freeRidesRemaining ?? 0,
      });
      if (typeof window !== 'undefined') {
        if (data?.accessToken) {
          localStorage.setItem('gozipp_access_token', data.accessToken);
        }
        if (data.user?.id) {
          localStorage.setItem('gozipp_passenger_id', data.user.id);
        }
        sessionStorage.setItem('gozipp_pin_passed', 'true');
        localStorage.setItem('gozipp_saved_phone', data.user.phone);
        if (data.user.name) localStorage.setItem('gozipp_saved_name', data.user.name);
        localStorage.setItem('gozipp_has_pin', 'true');
        sessionStorage.removeItem('gozipp_explicit_switch');
      }
      setAuthStep('APP_SHELL');
      return true;
    } catch (err: any) {
      if (err.message === 'REQUIRE_OTP' || err.message.includes('REQUIRE_OTP')) {
        setToastMessage('ระบบต้องการให้เริ่มยืนยันบัญชีใหม่อีกครั้ง');
        setAuthStep('LOGIN');
        return false;
      }
      setError(err.message);
      return false;
    } finally {
      setIsLoading(false);
    }
  }, [setAuthStep, setIsLoading, setUser, setToastMessage]);

  const resetPinWithOtp = useCallback(async (
    phoneNumber: string,
    otp: string,
    newPin: string
  ): Promise<boolean> => {
    setIsLoading(true);
    setError(null);
    try {
      if (!/^\d{6}$/.test(newPin)) {
        throw new Error('PIN ต้องเป็นตัวเลข 6 หลัก');
      }
      const data = await apiFetch('/api/v1/auth/verify-otp', {
        method: 'POST',
        body: JSON.stringify({
          phoneNumber,
          otp,
          otpRequestId: otpRequestIdFor(phoneNumber),
          purpose: 'RESET_PIN',
          newPin,
        }),
      });

      if (data.success || data.passengerId || data.user) {
        setUser({
          id: data.passengerId || data.user?.id,
          name: data.name || data.user?.name || '',
          phone: phoneNumber,
          email: data.user?.email || '',
          avatarSeed: (data.passengerId || data.user?.id || 'user').slice(0, 8),
          pointsBalance: data.pointsBalance ?? 0,
          freeRidesRemaining: data.freeRidesRemaining ?? 0,
        });
        setAuthStep('APP_SHELL');
        return true;
      }

      return false;
    } catch (err: any) {
      setError(err.message);
      return false;
    } finally {
      setIsLoading(false);
    }
  }, [setAuthStep, setIsLoading, setUser]);

  // --- Admin ticket recovery (lost phone/SIM): ticket issued offline by admin ---
  const redeemRecoveryTicket = useCallback(async (
    phoneNumber: string,
    ticket: string,
    newPin: string,
  ): Promise<boolean> => {
    setIsLoading(true);
    setError(null);
    try {
      if (!/^\d{6}$/.test(newPin)) {
        throw new Error('PIN ต้องเป็นตัวเลข 6 หลัก');
      }
      await apiFetch('/api/v1/auth/pin-recovery/redeem', {
        method: 'POST',
        body: JSON.stringify({ phoneNumber, ticket, newPin, role: 'PASSENGER' }),
      });
      setToastMessage('ตั้ง PIN ใหม่สำเร็จ กรุณาเข้าสู่ระบบด้วย PIN');
      return true;
    } catch (err: any) {
      setError(err.message);
      return false;
    } finally {
      setIsLoading(false);
    }
  }, [setIsLoading, setToastMessage]);

  // --- Refresh Access Token ---
  const refreshAccessToken = useCallback(async (): Promise<boolean> => {
    try {
      await apiFetch('/api/v1/auth/refresh', {
        method: 'POST',
      });
      return true;
    } catch {
      storeLogout();
      return false;
    }
  }, [storeLogout]);

  // --- Restore Session ---
  const restoreSession = useCallback(async (): Promise<boolean> => {
    const savedPhone =
      (typeof window !== 'undefined' ? localStorage.getItem('gozipp_saved_phone') : null) ||
      user?.phone ||
      useAuthStore.getState().user?.phone;
    const isExplicitSwitch =
      typeof window !== 'undefined' && sessionStorage.getItem('gozipp_explicit_switch') === 'true';

    try {
      const data = await apiFetch('/api/v1/passenger/me', {
        method: 'GET',
      });
      if (data.success && data.user) {
        setUser({
          id: data.user.id,
          name: data.user.name,
          phone: data.user.phone,
          email: data.user.email || '',
          avatarSeed: data.user.id.slice(0, 8),
          pointsBalance: data.user.pointsBalance ?? 0,
          freeRidesRemaining: data.user.freeRidesRemaining ?? 0,
        });
        if (typeof window !== 'undefined') {
          if (data.user.id) localStorage.setItem('gozipp_passenger_id', data.user.id);
          localStorage.setItem('gozipp_saved_phone', data.user.phone);
          if (data.user.name) localStorage.setItem('gozipp_saved_name', data.user.name);
          localStorage.setItem('gozipp_has_pin', 'true');
        }
        const isPinPassed = typeof window !== 'undefined' && sessionStorage.getItem('gozipp_pin_passed') === 'true';
        if (isPinPassed) {
          setAuthStep('APP_SHELL');
        } else {
          setAuthStep('LOGIN_PIN');
        }
        return true;
      }
      return false;
    } catch {
      if (savedPhone && !isExplicitSwitch) {
        if (!useAuthStore.getState().user?.phone) {
          const savedName = typeof window !== 'undefined' ? localStorage.getItem('gozipp_saved_name') || '' : '';
          setUser({
            id: '',
            name: savedName,
            phone: savedPhone,
            email: '',
            avatarSeed: 'user',
            pointsBalance: 0,
            freeRidesRemaining: 0,
          });
        }
        setAuthStep('LOGIN_PIN');
      } else if (useAuthStore.getState().authStep === 'APP_SHELL') {
        storeLogout();
      }
      return false;
    }
  }, [setUser, setAuthStep, storeLogout, user?.phone]);

  // --- Logout ---
  const logout = useCallback(async () => {
    setIsLoading(true);
    try {
      await apiFetch('/api/v1/auth/logout', { method: 'POST', body: JSON.stringify({}) });
    } catch {
      // Local logout must still complete if the network is unavailable.
    } finally {
      storeLogout();
      setToastMessage('ออกจากระบบแล้ว');
      setIsLoading(false);
    }
  }, [storeLogout, setToastMessage, setIsLoading]);

  return {
    requestOtp,
    verifyOtp,
    setupPin,
    loginWithPin,
    resetPinWithOtp,
    redeemRecoveryTicket,
    refreshAccessToken,
    restoreSession,
    logout,
    error,
    setError,
    user,
  };
};
