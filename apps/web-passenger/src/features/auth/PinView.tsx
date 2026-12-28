'use client';
import React, { useEffect, useRef, useState } from 'react';
import { Fingerprint, ShieldCheck, Loader2, KeyRound } from 'lucide-react';
import { useAuthStore } from '../../stores/authStore';
import { useUIStore } from '../../stores/uiStore';
import { useAuth } from '../../hooks/useAuth';
import { hasPasskeyHere, useWebAuthn } from '../../hooks/useWebAuthn';
import { isWeakPin, WEAK_PIN_MESSAGE } from '@/lib/pinPolicy';
import { useT } from '@/lib/i18n';
import AuthShell from './AuthShell';

interface PinViewProps {
  mode: 'SETUP' | 'LOGIN';
  userId?: string;
  phoneNumber?: string | null;
  onForgotPin?: () => void;
}

const formatThaiPhone = (raw: string): string => {
  const digits = raw.replace(/\D/g, '').slice(0, 10);
  if (digits.length > 6) return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`;
  if (digits.length > 3) return `${digits.slice(0, 3)}-${digits.slice(3)}`;
  return digits;
};

const PinView: React.FC<PinViewProps> = ({ mode, phoneNumber, onForgotPin }) => {
  const t = useT();
  const setAuthStep = useAuthStore((state) => state.setAuthStep);
  const switchAccount = useAuthStore((state) => state.switchAccount);
  const user = useAuthStore((state) => state.user);
  const targetPhone =
    phoneNumber ||
    user?.phone ||
    (typeof window !== 'undefined' ? localStorage.getItem('gozipp_saved_phone') || '' : '');
  const { isLoading } = useUIStore();
  const { setupPin, loginWithPin, redeemRecoveryTicket, error, setError } = useAuth();
  const { registerPasskey, authenticatePasskey } = useWebAuthn();

  const [showRecovery, setShowRecovery] = useState(false);
  const [recoveryTicket, setRecoveryTicket] = useState('');
  const [recoveryDone, setRecoveryDone] = useState(false);

  const [pin, setPin] = useState(['', '', '', '', '', '']);
  const [firstPin, setFirstPin] = useState<string | null>(null);
  const [showBiometricPrompt, setShowBiometricPrompt] = useState(false);

  // People who turned on face/fingerprint sign-in get the prompt straight away; the PIN stays as the fallback.
  const prompted = useRef(false);
  useEffect(() => {
    if (mode !== 'LOGIN' || prompted.current || !hasPasskeyHere(targetPhone)) return;
    if (sessionStorage.getItem('gozipp_signed_out') === 'true') return;
    prompted.current = true;
    void authenticatePasskey(targetPhone, 'PASSENGER');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const clearPin = () => {
    setPin(['', '', '', '', '', '']);
    setTimeout(() => document.getElementById('pin-0')?.focus(), 0);
  };

  const handlePinChange = (index: number, value: string) => {
    const cleaned = value.replace(/\D/g, '');
    if (!cleaned && value !== '') return;
    const newPin = [...pin];
    newPin[index] = cleaned.slice(-1);
    setPin(newPin);
    setError(null);

    if (cleaned && index < 5) {
      document.getElementById(`pin-${index + 1}`)?.focus();
    }
    submitWhenFull(newPin);
  };

  const handlePinKeyDown = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace') {
      if (!pin[index] && index > 0) {
        const newPin = [...pin];
        newPin[index - 1] = '';
        setPin(newPin);
        document.getElementById(`pin-${index - 1}`)?.focus();
      }
      return;
    }
    if (e.key === 'Enter' && pin.join('').length === 6) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const handlePinPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    e.preventDefault();
    const pasted = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
    if (!pasted) return;
    const newPin = [...pin];
    for (let i = 0; i < 6; i++) {
      newPin[i] = pasted[i] || '';
    }
    setPin(newPin);
    setError(null);
    const nextIdx = Math.min(pasted.length, 5);
    document.getElementById(`pin-${nextIdx}`)?.focus();
    submitWhenFull(newPin);
  };

  // With a recovery code open the boxes hold the new PIN, so they must not be sent as a sign-in.
  const submitWhenFull = (digits: string[]) => {
    if (!showRecovery && digits.every(Boolean)) void handleSubmit(digits.join(''));
  };

  const handleSubmit = async (pinCode = pin.join('')) => {
    if (pinCode.length < 6 || isLoading) return;

    if (mode === 'SETUP') {
      if (!firstPin) {
        if (isWeakPin(pinCode)) {
          setError(WEAK_PIN_MESSAGE);
          clearPin();
          return;
        }
        setFirstPin(pinCode);
        setError(null);
        clearPin();
        return;
      }
      if (pinCode !== firstPin) {
        setError('รหัส PIN ไม่ตรงกัน กรุณาลองอีกครั้ง');
        setFirstPin(null);
        clearPin();
        return;
      }
      const success = await setupPin(pinCode);
      if (success) {
        if (typeof window !== 'undefined') {
          sessionStorage.setItem('gozipp_pin_passed', 'true');
        }
        setShowBiometricPrompt(true);
      } else {
        clearPin();
      }
    } else if (mode === 'LOGIN') {
      if (!targetPhone) {
        setAuthStep('LOGIN');
        return;
      }
      if (!(await loginWithPin(targetPhone, pinCode))) clearPin();
    }
  };

  const handleRecoverySubmit = async () => {
    const phone = targetPhone || phoneNumber;
    if (!phone) return;
    const newPinCode = pin.join('');
    if (recoveryTicket.trim().length < 8 || newPinCode.length < 6) {
      setError('กรอกรหัสกู้ 8 หลักและตั้ง PIN 6 หลัก');
      return;
    }
    if (isWeakPin(newPinCode)) {
      setError(WEAK_PIN_MESSAGE);
      return;
    }
    const ok = await redeemRecoveryTicket(phone, recoveryTicket.trim().toUpperCase(), newPinCode);
    if (ok) {
      setRecoveryDone(true);
      setShowRecovery(false);
      setRecoveryTicket('');
      setPin(['', '', '', '', '', '']);
      setError(null);
    }
  };

  const handleSetupBiometrics = async () => {
    if (typeof window !== 'undefined') {
      sessionStorage.setItem('gozipp_pin_passed', 'true');
    }
    await registerPasskey('PASSENGER');
    setAuthStep('APP_SHELL');
  };

  const handleSkipBiometrics = () => {
    if (typeof window !== 'undefined') {
      sessionStorage.setItem('gozipp_pin_passed', 'true');
    }
    setAuthStep('APP_SHELL');
  };

  const handleLoginBiometrics = async () => {
    const phone = targetPhone || phoneNumber;
    if (!phone) return;
    await authenticatePasskey(phone, 'PASSENGER');
  };

  const handleBack = () => {
    if (mode === 'SETUP' && firstPin) {
      setFirstPin(null);
      setPin(['', '', '', '', '', '']);
      setError(null);
      return;
    }
    if (mode === 'LOGIN') {
      // Leaving keeps the saved number; only "change number" forgets it.
      window.location.href = '/';
      return;
    }
    setAuthStep('LOGIN');
  };

  if (showBiometricPrompt) {
    return (
      <AuthShell
        title={t('เปิดใช้งานสแกนใบหน้า / ลายนิ้วมือ')}
        subtitle={t('เข้าสู่ระบบครั้งถัดไปได้ทันทีโดยไม่ต้องกรอกรหัส PIN (Face ID / Touch ID / ลายนิ้วมือ)')}
        heroLogo="square"
      >
        <div className="space-y-4">
          <div className="w-20 h-20 mx-auto rounded-2xl bg-zinc-900 border border-[#A3FF3F]/40 flex items-center justify-center mb-6">
            <ShieldCheck className="w-10 h-10 text-[#A3FF3F]" aria-hidden="true" />
          </div>
          <button
            type="button"
            onClick={handleSetupBiometrics}
            disabled={isLoading}
            className="w-full py-4 px-6 rounded-2xl font-bold text-base sm:text-lg transition-all enabled:bg-[#A3FF3F] enabled:text-[#04070B] enabled:hover:bg-[#b5ff63] disabled:bg-zinc-800 disabled:text-zinc-400 disabled:border disabled:border-zinc-700"
          >
            {t('เปิดใช้งานทันที')}
          </button>
          <button
            type="button"
            onClick={handleSkipBiometrics}
            disabled={isLoading}
            className="w-full bg-zinc-900 border border-zinc-700 hover:border-zinc-500 text-white font-semibold py-4 rounded-2xl transition-colors"
          >
            {t('ไว้คราวหลัง')}
          </button>
        </div>
      </AuthShell>
    );
  }

  const title =
    mode === 'SETUP'
      ? firstPin
        ? 'ยืนยันรหัส PIN อีกครั้ง'
        : t('ตั้งรหัส PIN 6 หลัก')
      : t('กรอกรหัส PIN');

  const subtitle =
    mode === 'SETUP' ? (
      firstPin ? 'กรอกรหัสเดิมอีกครั้งให้ตรงกัน' : t('ใช้ตัวเลข 6 หลักสำหรับการเข้าใช้งานครั้งถัดไป')
    ) : targetPhone ? (
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center px-3 py-1 rounded-full bg-zinc-900 border border-zinc-700 text-white font-semibold tabular-nums text-xs">
          {formatThaiPhone(targetPhone)}
        </span>
        <button
          type="button"
          onClick={() => switchAccount()}
          className="text-xs text-[#A3FF3F] font-bold underline underline-offset-2 min-h-[44px] px-2"
        >
          {t('เปลี่ยนเบอร์')}
        </button>
      </div>
    ) : (
      t('กรอกรหัส PIN 6 หลักเพื่อเข้าใช้งาน')
    );

  return (
    <AuthShell title={title} subtitle={subtitle} onBack={handleBack} error={error}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          handleSubmit();
        }}
        noValidate
        className="space-y-6"
      >
        <div>
          <span className="sr-only">รหัส PIN 6 หลัก</span>
          <div className="flex gap-2 sm:gap-2.5 justify-center">
            {pin.map((digit, i) => (
              <input
                key={i}
                id={`pin-${i}`}
                autoFocus={i === 0}
                autoComplete="off"
                aria-label={`รหัส PIN หลักที่ ${i + 1}`}
                type="password"
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={1}
                value={digit}
                onChange={(e) => handlePinChange(i, e.target.value)}
                onKeyDown={(e) => handlePinKeyDown(i, e)}
                onPaste={handlePinPaste}
                className="w-12 h-14 sm:h-16 bg-zinc-900 rounded-xl border border-zinc-600 text-2xl font-bold text-white text-center outline-none focus:border-[#A3FF3F] focus:ring-2 focus:ring-[#A3FF3F]/25 transition-colors caret-[#A3FF3F]"
              />
            ))}
          </div>
          {recoveryDone && (
            <p className="mt-3 text-center text-xs text-[#A3FF3F] font-semibold">
              {t('ตั้ง PIN ใหม่สำเร็จ กรุณาเข้าสู่ระบบด้วย PIN ด้านบน')}
            </p>
          )}
        </div>

        <button
          type="submit"
          disabled={isLoading || pin.join('').length < 6}
          className="w-full py-4 px-6 rounded-2xl font-bold text-base sm:text-lg transition-all flex items-center justify-center gap-2 enabled:bg-[#A3FF3F] enabled:text-[#04070B] enabled:hover:bg-[#b5ff63] enabled:active:scale-[0.99] enabled:shadow-[0_8px_24px_rgba(163,255,63,0.18)] disabled:bg-zinc-800 disabled:text-zinc-400 disabled:border disabled:border-zinc-700 disabled:cursor-not-allowed"
        >
          {isLoading ? (
            <>
              <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" />
              <span>กำลังตรวจสอบ...</span>
            </>
          ) : mode === 'SETUP' ? (
            'ยืนยัน PIN'
          ) : (
            t('เข้าสู่ระบบ')
          )}
        </button>

        {mode === 'LOGIN' && (
          <div className="space-y-4 pt-2">
            <div className="flex items-center gap-3">
              <div className="h-px bg-zinc-800 flex-1" />
              <span className="text-zinc-400 text-xs font-medium">{t('หรือ')}</span>
              <div className="h-px bg-zinc-800 flex-1" />
            </div>

            <button
              type="button"
              onClick={handleLoginBiometrics}
              className="w-full bg-zinc-900 text-[#A3FF3F] border border-[#A3FF3F]/40 hover:bg-zinc-800 font-bold py-3.5 px-4 rounded-2xl flex items-center justify-center gap-2.5 transition-colors"
            >
              <Fingerprint className="w-5 h-5" aria-hidden="true" />
              <span>{t('สแกน Face ID / ลายนิ้วมือ')}</span>
            </button>

            <div className="flex flex-col items-center gap-1 pt-2">
              {onForgotPin && (
                <button
                  onClick={onForgotPin}
                  className="text-zinc-300 text-sm font-medium min-h-[44px] hover:text-[#A3FF3F] transition-colors"
                  type="button"
                >
                  {t('ลืม PIN? ขอรีเซ็ตด้วย OTP')}
                </button>
              )}

              {!showRecovery ? (
                <button
                  onClick={() => {
                    setShowRecovery(true);
                    setError(null);
                  }}
                  className="text-zinc-400 text-xs font-medium min-h-[44px] flex items-center gap-1.5 hover:text-white transition-colors"
                  type="button"
                >
                  <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{t('มีรหัสกู้จากแอดมิน (กรณีเปลี่ยนเบอร์/ซิมหาย)')}</span>
                </button>
              ) : (
                <div className="w-full bg-zinc-900 border border-zinc-700 rounded-2xl p-4 space-y-3 mt-2">
                  <label htmlFor="admin-recovery-ticket" className="block text-xs font-semibold text-zinc-200">
                    รหัสกู้จากแอดมิน 8 หลัก (แล้วตั้ง PIN ใหม่ 6 หลักด้านบน)
                  </label>
                  <input
                    id="admin-recovery-ticket"
                    type="text"
                    placeholder="เช่น A3F9K7Q2"
                    value={recoveryTicket}
                    onChange={(e) =>
                      setRecoveryTicket(
                        e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8)
                      )
                    }
                    className="w-full bg-black border border-zinc-600 p-3 rounded-xl text-center text-lg font-bold tracking-[0.25em] tabular-nums text-white outline-none focus:border-[#A3FF3F] placeholder:text-zinc-400 placeholder:tracking-normal placeholder:text-sm placeholder:font-normal"
                  />
                  <div className="flex gap-2">
                    <button
                      onClick={() => {
                        setShowRecovery(false);
                        setRecoveryTicket('');
                        setError(null);
                      }}
                      className="flex-1 bg-zinc-800 border border-zinc-700 text-zinc-200 text-sm font-semibold py-3 rounded-xl hover:bg-zinc-700 transition-colors"
                      type="button"
                    >
                      {t('ยกเลิก')}
                    </button>
                    <button
                      onClick={handleRecoverySubmit}
                      disabled={isLoading || recoveryTicket.length < 8 || pin.join('').length < 6}
                      className="flex-[2] py-3 rounded-xl font-bold text-sm transition-colors enabled:bg-[#A3FF3F] enabled:text-[#04070B] disabled:bg-zinc-800 disabled:text-zinc-400 disabled:border disabled:border-zinc-700"
                      type="button"
                    >
                      {isLoading ? 'กำลังตรวจสอบ...' : t('ใช้รหัสกู้ตั้ง PIN ใหม่')}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </form>
    </AuthShell>
  );
};

export default PinView;
