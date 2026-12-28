'use client';
import React, { useState, useEffect } from 'react';
import { Phone, X, ShieldCheck, ArrowRight, Loader2 } from 'lucide-react';
import { useAuthStore } from '../../stores/authStore';
import { useUIStore } from '../../stores/uiStore';
import { useAuth } from '../../hooks/useAuth';
import { apiFetch } from '../../services/api';
import { useT } from '@/lib/i18n';
import AuthShell from './AuthShell';

const formatThaiPhone = (raw: string): string => {
  const digits = raw.replace(/\D/g, '').slice(0, 10);
  if (digits.length <= 3) return digits;
  if (digits.length <= 6) return `${digits.slice(0, 3)}-${digits.slice(3)}`;
  return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`;
};

const LoginView: React.FC = () => {
  const t = useT();
  const setAuthStep = useAuthStore((state) => state.setAuthStep);
  const setUser = useAuthStore((state) => state.setUser);
  const { isLoading, setToastMessage, setIsLoading } = useUIStore();
  const { error, setError } = useAuth();
  const [phone, setPhone] = useState('');
  const [networkFailed, setNetworkFailed] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const savedPhone = localStorage.getItem('gozipp_saved_phone');
    const hasPin = localStorage.getItem('gozipp_has_pin') === 'true';
    const explicitSwitch = sessionStorage.getItem('gozipp_explicit_switch') === 'true';
    if (savedPhone && hasPin && !explicitSwitch) {
      const savedName = localStorage.getItem('gozipp_saved_name') || '';
      setUser({
        id: '',
        name: savedName,
        phone: savedPhone,
        email: '',
        avatarSeed: 'user',
        pointsBalance: 0,
        freeRidesRemaining: 0,
      });
      setAuthStep('LOGIN_PIN');
    }
  }, [setAuthStep, setUser]);

  const rawDigits = phone.replace(/\D/g, '');
  const isValidThaiMobile = /^0[689]\d{8}$/.test(rawDigits);

  const handlePhoneChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const formatted = formatThaiPhone(e.target.value);
    setPhone(formatted);
    setError(null);
    setNetworkFailed(false);
  };

  const handleClear = () => {
    setPhone('');
    setError(null);
    setNetworkFailed(false);
    document.getElementById('passenger-phone')?.focus();
  };

  const handleLogin = async () => {
    if (!isValidThaiMobile) {
      setError('กรุณากรอกเบอร์มือถือไทย 10 หลักที่ขึ้นต้นด้วย 06, 08 หรือ 09');
      return;
    }

    setError(null);
    setNetworkFailed(false);
    setIsLoading(true);
    try {
      const statusData = await apiFetch('/api/v1/auth/check-status', {
        method: 'POST',
        body: JSON.stringify({ phoneNumber: rawDigits, role: 'PASSENGER' }),
      });

      const exists = Boolean(statusData.isRegistered || statusData.exists);
      if (exists && statusData.hasPin) {
        if (typeof window !== 'undefined') {
          localStorage.setItem('gozipp_saved_phone', rawDigits);
          localStorage.setItem('gozipp_has_pin', 'true');
          sessionStorage.removeItem('gozipp_explicit_switch');
        }
        setUser({
          id: '',
          name: '',
          phone: rawDigits,
          email: '',
          avatarSeed: 'user',
          pointsBalance: 0,
          freeRidesRemaining: 0,
        });
        setAuthStep('LOGIN_PIN');
        return;
      }

      setUser({
        id: '',
        name: '',
        phone: rawDigits,
        email: '',
        avatarSeed: 'user',
        pointsBalance: 0,
        freeRidesRemaining: 0,
      });
      setToastMessage(
        !exists
          ? 'เบอร์ใหม่ — กรอกชื่อและยืนยัน OTP ครั้งแรกเพื่อเริ่มใช้งาน'
          : 'กรุณายืนยัน OTP และตั้งรหัส PIN 6 หลักก่อนเข้าใช้งาน'
      );
      setAuthStep('REGISTER');
    } catch (e) {
      console.error('Status check failed', e);
      setNetworkFailed(true);
      setError('เชื่อมต่อระบบไม่ได้ชั่วคราว กรุณาตรวจสอบสัญญาณอินเทอร์เน็ตแล้วกดลองใหม่');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <AuthShell
      title={t('เข้าสู่ระบบหรือสมัครใช้งาน')}
      subtitle={t('กรอกเบอร์มือถือไทย 10 หลัก ระบบจะตรวจสอบบัญชีให้อัตโนมัติ')}
      onBack={() => {
        if (typeof window !== 'undefined') {
          window.location.href = '/';
        }
      }}
      backLabel="กลับหน้าหลัก"
      error={error}
      onRetry={networkFailed ? () => handleLogin() : undefined}
      footer={
        <div className="flex items-start gap-2.5 text-xs text-zinc-400 leading-relaxed">
          <ShieldCheck className="w-4 h-4 text-[#A3FF3F] shrink-0 mt-0.5" aria-hidden="true" />
          <p>
            ยืนยันเบอร์ด้วย OTP ครั้งแรกในแต่ละเครื่อง ครั้งถัดไปเข้าใช้งานเร็วด้วยรหัส PIN 6 หลัก • จ่ายค่าโดยสารตรงกับคนขับ 100%
          </p>
        </div>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          handleLogin();
        }}
        noValidate
        className="space-y-5"
      >
        <div>
          <label
            htmlFor="passenger-phone"
            className="block text-sm font-semibold text-zinc-200 mb-2"
          >
            {t('เบอร์โทรศัพท์มือถือ')}
          </label>
          <div className="relative flex items-center">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute left-0 inset-y-0 pl-4 pr-2.5 flex items-center gap-1.5 text-zinc-300 text-sm font-semibold border-r border-zinc-700 my-3"
            >
              <Phone className="w-4 h-4 text-[#A3FF3F]" />
              <span>TH</span>
            </div>
            <input
              id="passenger-phone"
              name="tel"
              type="tel"
              inputMode="tel"
              autoComplete="tel-national"
              maxLength={12}
              placeholder="081-234-5678"
              value={phone}
              onChange={handlePhoneChange}
              aria-invalid={Boolean(error)}
              aria-describedby="phone-hint"
              className="w-full bg-zinc-900 border border-zinc-600 focus:border-[#A3FF3F] focus:ring-2 focus:ring-[#A3FF3F]/25 rounded-2xl pl-[5.5rem] pr-12 py-4 text-xl sm:text-2xl font-bold tracking-[0.06em] tabular-nums text-white placeholder:text-zinc-400 placeholder:font-normal placeholder:tracking-normal outline-none transition-colors caret-[#A3FF3F]"
            />
            {phone.length > 0 && (
              <button
                type="button"
                onClick={handleClear}
                aria-label="ล้างเบอร์โทรศัพท์"
                className="absolute right-1.5 w-11 h-11 min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center text-zinc-400 hover:text-white hover:bg-zinc-800 transition-colors"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            )}
          </div>
          <div id="phone-hint" className="mt-2 flex items-center justify-between text-xs">
            <span className="text-zinc-400">ขึ้นต้นด้วย 06, 08 หรือ 09</span>
            <span
              className={`tabular-nums font-semibold ${
                isValidThaiMobile ? 'text-[#A3FF3F]' : 'text-zinc-400'
              }`}
            >
              {rawDigits.length}/10 หลัก
            </span>
          </div>
        </div>

        <button
          type="submit"
          disabled={isLoading || rawDigits.length < 10}
          className="w-full py-4 px-6 rounded-2xl font-bold text-base sm:text-lg transition-all flex items-center justify-center gap-2 enabled:bg-[#A3FF3F] enabled:text-[#04070B] enabled:hover:bg-[#b5ff63] enabled:active:scale-[0.99] enabled:shadow-[0_8px_24px_rgba(163,255,63,0.18)] disabled:bg-zinc-800 disabled:text-zinc-400 disabled:border disabled:border-zinc-700 disabled:cursor-not-allowed"
        >
          {isLoading ? (
            <>
              <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" />
              <span>กำลังตรวจสอบเบอร์...</span>
            </>
          ) : (
            <>
              <span>{t('ดำเนินการต่อ')}</span>
              <ArrowRight className="w-5 h-5" aria-hidden="true" />
            </>
          )}
        </button>
      </form>
    </AuthShell>
  );
};

export default LoginView;
