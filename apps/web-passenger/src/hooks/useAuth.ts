/**
 * useAuth.ts — Passenger auth hook for production
 * Flow: first-time registration uses OTP once, then all future access uses PIN.
 */
import { useState, useCallback } from 'react';
import { useAuthStore } from '../stores/authStore';
import { useUIStore } from '../stores/uiStore';
import { apiFetch, ApiError, refreshSession } from '../services/api';
import { socket } from '../services/socket';
import { otpExtras, rememberOtpRequest, otpRequestIdFor } from '@/lib/otpClient';

export const useAuth = () => {
  const { setAuthStep, setUser, setOtpPurpose, requireDeviceOtp, user, logout: storeLogout } = useAuthStore();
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
          pointsBalance: Number(data.pointsBalance ?? data.user?.pointsBalance) || 0,
          freeRidesRemaining: data.freeRidesRemaining ?? 3,
        });

        try {
          const statusData = await apiFetch('/api/v1/auth/check-status', {
            method: 'POST',
            body: JSON.stringify({ phoneNumber, role: 'PASSENGER' }),
          });
          setAuthStep(statusData.hasPin ? 'APP_SHELL' : 'SETUP_PIN');
        } catch {
          // OTP never opens an account that already has a PIN, so this one still needs its first.
          setAuthStep('SETUP_PIN');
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
  const openAccount = useCallback((data: any) => {
    setUser({
      id: data.user.id,
      name: data.user.name,
      phone: data.user.phone,
      email: data.user.email || '',
      avatarSeed: data.user.id.slice(0, 8),
      pointsBalance: data.user.pointsBalance ?? 0,
      freeRidesRemaining: data.user.freeRidesRemaining ?? 0,
      referralCode: data.user.referralCode,
    });
    if (typeof window !== 'undefined') {
      localStorage.setItem('gozipp_passenger_id', data.user.id);
      localStorage.setItem('gozipp_saved_phone', data.user.phone);
      if (data.user.name) localStorage.setItem('gozipp_saved_name', data.user.name);
      localStorage.setItem('gozipp_has_pin', 'true');
      sessionStorage.setItem('gozipp_pin_passed', 'true');
      sessionStorage.removeItem('gozipp_explicit_switch');
      sessionStorage.removeItem('gozipp_signed_out');
    }
    setAuthStep('APP_SHELL');
  }, [setAuthStep, setUser]);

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

      openAccount(data);
      return true;
    } catch (err: any) {
      if (err instanceof ApiError && err.data?.deviceTicket) {
        requireDeviceOtp(err.data.deviceTicket);
        return false;
      }
      if (err instanceof ApiError && err.data?.code === 'PIN_NOT_SET') {
        // This device wrongly remembers a PIN; the phone step leads to OTP and then PIN setup.
        localStorage.removeItem('gozipp_has_pin');
        setToastMessage(err.message, 'warning');
        setAuthStep('LOGIN');
        return false;
      }
      setError(err.message);
      return false;
    } finally {
      setIsLoading(false);
    }
  }, [openAccount, requireDeviceOtp, setAuthStep, setIsLoading, setToastMessage]);

  // --- New device: the PIN was right, now prove the phone number by OTP ---
  const deviceOtpFailed = useCallback((err: any) => {
    if (err instanceof ApiError && err.data?.code === 'DEVICE_TICKET_EXPIRED') {
      setToastMessage(err.message, 'warning');
      setAuthStep('LOGIN_PIN');
    }
    setError(err.message);
    return false;
  }, [setAuthStep, setToastMessage]);

  const requestDeviceOtp = useCallback(async (phoneNumber: string): Promise<boolean> => {
    setIsLoading(true);
    setError(null);
    try {
      const deviceTicket = useAuthStore.getState().deviceTicket;
      const res = await apiFetch('/api/v1/auth/request-otp', {
        method: 'POST',
        body: JSON.stringify({ phoneNumber, purpose: 'VERIFY_DEVICE', deviceTicket, ...(await otpExtras()) }),
      });
      rememberOtpRequest(phoneNumber, res);
      return true;
    } catch (err: any) {
      return deviceOtpFailed(err);
    } finally {
      setIsLoading(false);
    }
  }, [deviceOtpFailed, setIsLoading]);

  const verifyDeviceOtp = useCallback(async (phoneNumber: string, proof: { otp: string } | { idToken: string }): Promise<boolean> => {
    setIsLoading(true);
    setError(null);
    try {
      const data = await apiFetch('/api/v1/auth/verify-otp', {
        method: 'POST',
        body: JSON.stringify({
          phoneNumber,
          purpose: 'VERIFY_DEVICE',
          deviceTicket: useAuthStore.getState().deviceTicket,
          otpRequestId: otpRequestIdFor(phoneNumber),
          ...proof,
        }),
      });
      openAccount(data);
      setToastMessage('ยืนยันเครื่องนี้แล้ว ครั้งต่อไปใช้แค่ PIN');
      return true;
    } catch (err: any) {
      return deviceOtpFailed(err);
    } finally {
      setIsLoading(false);
    }
  }, [deviceOtpFailed, openAccount, setIsLoading, setToastMessage]);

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
        const passengerId = data.passengerId || data.user?.id || '';
        const name = data.name || data.user?.name || '';
        if (typeof window !== 'undefined') {
          if (passengerId) localStorage.setItem('gozipp_passenger_id', passengerId);
          localStorage.setItem('gozipp_saved_phone', phoneNumber);
          if (name) localStorage.setItem('gozipp_saved_name', name);
          localStorage.setItem('gozipp_has_pin', 'true');
          sessionStorage.setItem('gozipp_pin_passed', 'true');
          sessionStorage.removeItem('gozipp_explicit_switch');
        }
        setUser({
          id: passengerId,
          name,
          phone: phoneNumber,
          email: data.user?.email || '',
          avatarSeed: (passengerId || 'user').slice(0, 8),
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
    if ((await refreshSession()) === 'ok') return true;
    storeLogout();
    return false;
  }, [storeLogout]);

  // --- Restore Session ---
  const restoreSession = useCallback(async (): Promise<boolean> => {
    const savedPhone = typeof window !== 'undefined' ? localStorage.getItem('gozipp_saved_phone') : null;
    const hasPin = typeof window !== 'undefined' && localStorage.getItem('gozipp_has_pin') === 'true';
    const isExplicitSwitch =
      typeof window !== 'undefined' && sessionStorage.getItem('gozipp_explicit_switch') === 'true';

    try {
      const data = await apiFetch('/api/v1/passenger/me', {
        method: 'GET',
      });
      if (data.success && data.user) {
        // Signed up by OTP but closed the app before choosing a PIN: finish that step now.
        const needsPin = data.user.hasPin === false;
        if (typeof window !== 'undefined') {
          if (data.user.id) localStorage.setItem('gozipp_passenger_id', data.user.id);
          localStorage.setItem('gozipp_saved_phone', data.user.phone);
          if (data.user.name) localStorage.setItem('gozipp_saved_name', data.user.name);
          if (needsPin) localStorage.removeItem('gozipp_has_pin');
          else localStorage.setItem('gozipp_has_pin', 'true');
        }
        setUser({
          id: data.user.id,
          name: data.user.name,
          phone: data.user.phone,
          email: data.user.email || '',
          avatarSeed: data.user.id.slice(0, 8),
          pointsBalance: data.user.pointsBalance ?? 0,
          freeRidesRemaining: data.user.freeRidesRemaining ?? 0,
          referralCode: data.user.referralCode,
        });
        const isPinPassed = typeof window !== 'undefined' && sessionStorage.getItem('gozipp_pin_passed') === 'true';
        if (needsPin) {
          setAuthStep('SETUP_PIN');
        } else if (isPinPassed) {
          setAuthStep('APP_SHELL');
        } else {
          setAuthStep('LOGIN_PIN');
        }
        return true;
      }
      return false;
    } catch {
      if (savedPhone && hasPin && !isExplicitSwitch) {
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
      } else if (!hasPin && useAuthStore.getState().authStep === 'LOGIN_PIN') {
        setAuthStep('LOGIN');
      } else if (useAuthStore.getState().authStep === 'APP_SHELL') {
        storeLogout();
      }
      return false;
    }
  }, [setUser, setAuthStep, storeLogout]);

  // --- Logout ---
  const logout = useCallback(async () => {
    setIsLoading(true);
    try {
      await apiFetch('/api/v1/auth/logout', { method: 'POST', body: JSON.stringify({}) });
    } catch {
      // Local logout must still complete if the network is unavailable.
    } finally {
      socket.disconnect?.();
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
    requestDeviceOtp,
    verifyDeviceOtp,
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
