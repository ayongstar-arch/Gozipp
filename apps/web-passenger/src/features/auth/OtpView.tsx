'use client';
import React, { useState, useEffect } from 'react';
import { RotateCcw, HelpCircle, ChevronDown, ChevronUp, Loader2, Clock } from 'lucide-react';
import { useAuthStore } from '../../stores/authStore';
import { useUIStore } from '../../stores/uiStore';
import { useAuth } from '../../hooks/useAuth';
import { listenForSmsOtp } from '@/lib/otpClient';
import { useT } from '@/lib/i18n';
import AuthShell from './AuthShell';

const formatThaiPhone = (raw: string): string => {
  const digits = raw.replace(/\D/g, '').slice(0, 10);
  if (digits.length > 6) return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`;
  if (digits.length > 3) return `${digits.slice(0, 3)}-${digits.slice(3)}`;
  return digits;
};

const OtpView: React.FC<{ phoneNumber: string; isRegistering: boolean; name?: string }> = ({
  phoneNumber,
  isRegistering,
  name,
}) => {
  const t = useT();
  const setAuthStep = useAuthStore((state) => state.setAuthStep);
  const otpPurpose = useAuthStore((state) => state.otpPurpose);
  const { isLoading, setToastMessage } = useUIStore();
  const { verifyOtp, requestOtp, resetPinWithOtp, error, setError } = useAuth();

  const [otpCode, setOtpCode] = useState(['', '', '', '', '', '']);
  const [countdown, setCountdown] = useState(60);
  const [newPin, setNewPin] = useState('');
  const [isResending, setIsResending] = useState(false);
  const [showHelp, setShowHelp] = useState(false);

  // Auto-fill the code from the SMS (WebOTP).
  useEffect(() => listenForSmsOtp((code) => setOtpCode(code.split(''))), []);

  useEffect(() => {
    if (countdown > 0) {
      const timer = setTimeout(() => setCountdown((c) => c - 1), 1000);
      return () => clearTimeout(timer);
    }
  }, [countdown]);

  const handleOtpChange = (index: number, value: string) => {
    const cleaned = value.replace(/\D/g, '');
    if (!cleaned && value !== '') return;
    const newOtp = [...otpCode];
    newOtp[index] = cleaned.slice(-1);
    setOtpCode(newOtp);
    setError(null);

    if (cleaned && index < 5) {
      document.getElementById(`otp-${index + 1}`)?.focus();
    }
  };

  const handleKeyDown = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace') {
      if (!otpCode[index] && index > 0) {
        const newOtp = [...otpCode];
        newOtp[index - 1] = '';
        setOtpCode(newOtp);
        document.getElementById(`otp-${index - 1}`)?.focus();
      }
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    e.preventDefault();
    const pastedData = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
    if (!pastedData) return;
    const newOtp = [...otpCode];
    for (let i = 0; i < 6; i++) {
      newOtp[i] = pastedData[i] || '';
    }
    setOtpCode(newOtp);
    setError(null);
    const nextIndex = Math.min(pastedData.length, 5);
    document.getElementById(`otp-${nextIndex}`)?.focus();
  };

  const handleResend = async () => {
    if (countdown > 0 || isResending) return;
    setIsResending(true);
    setError(null);
    try {
      const ok = await requestOtp(phoneNumber, otpPurpose !== 'RESET_PIN', name, otpPurpose);
      if (ok) {
        setCountdown(60);
        setOtpCode(['', '', '', '', '', '']);
        setToastMessage(`ส่งรหัส OTP ใหม่ไปยัง ${formatThaiPhone(phoneNumber)} เรียบร้อยแล้ว`);
        setTimeout(() => {
          document.getElementById('otp-0')?.focus();
        }, 100);
      }
    } finally {
      setIsResending(false);
    }
  };

  const handleVerify = async () => {
    const code = otpCode.join('');
    if (code.length < 6) return;
    if (otpPurpose === 'RESET_PIN') {
      await resetPinWithOtp(phoneNumber, code, newPin);
      return;
    }
    await verifyOtp(phoneNumber, code, isRegistering, name);
  };

  const displayPhone = formatThaiPhone(phoneNumber);

  return (
    <AuthShell
      title={otpPurpose === 'RESET_PIN' ? 'ยืนยัน OTP เพื่อรีเซ็ต PIN' : t('ยืนยันรหัส OTP')}
      subtitle={
        <>
          ระบบได้ส่งรหัสยืนยัน 6 หลักไปที่{' '}
          <span className="text-[#A3FF3F] font-semibold tabular-nums">{displayPhone}</span>
        </>
      }
      onBack={() => {
        setAuthStep(otpPurpose === 'RESET_PIN' ? 'LOGIN_PIN' : 'REGISTER');
        setError(null);
      }}
      error={error}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          handleVerify();
        }}
        noValidate
        className="space-y-6"
      >
        <div className="flex gap-2 sm:gap-2.5 justify-center">
          {otpCode.map((digit, i) => (
            <input
              key={i}
              id={`otp-${i}`}
              aria-label={`รหัส OTP หลักที่ ${i + 1}`}
              type="text"
              inputMode="numeric"
              autoComplete={i === 0 ? 'one-time-code' : 'off'}
              pattern="[0-9]*"
              maxLength={1}
              value={digit}
              onChange={(e) => handleOtpChange(i, e.target.value)}
              onKeyDown={(e) => handleKeyDown(i, e)}
              onPaste={handlePaste}
              className="w-12 h-14 sm:h-16 bg-zinc-900 rounded-xl border border-zinc-600 text-2xl font-bold tabular-nums text-white text-center outline-none focus:border-[#A3FF3F] focus:ring-2 focus:ring-[#A3FF3F]/25 transition-colors caret-[#A3FF3F]"
            />
          ))}
        </div>

        {otpPurpose === 'RESET_PIN' && (
          <div>
            <label htmlFor="reset-new-pin" className="block text-sm font-semibold text-zinc-200 mb-2">
              {t('กำหนด PIN ใหม่ 6 หลัก')}
            </label>
            <input
              id="reset-new-pin"
              type="password"
              inputMode="numeric"
              maxLength={6}
              value={newPin}
              onChange={(e) => setNewPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
              className="w-full bg-zinc-900 rounded-2xl border border-zinc-600 p-4 text-white text-center text-xl tracking-[0.4em] font-bold tabular-nums outline-none focus:border-[#A3FF3F] focus:ring-2 focus:ring-[#A3FF3F]/25 placeholder:text-zinc-400"
              placeholder="••••••"
            />
          </div>
        )}

        <button
          type="submit"
          disabled={isLoading || otpCode.join('').length < 6 || (otpPurpose === 'RESET_PIN' && newPin.length < 6)}
          className="w-full py-4 px-6 rounded-2xl font-bold text-base sm:text-lg transition-all flex items-center justify-center gap-2 enabled:bg-[#A3FF3F] enabled:text-[#04070B] enabled:hover:bg-[#b5ff63] enabled:active:scale-[0.99] enabled:shadow-[0_8px_24px_rgba(163,255,63,0.18)] disabled:bg-zinc-800 disabled:text-zinc-400 disabled:border disabled:border-zinc-700 disabled:cursor-not-allowed"
        >
          {isLoading ? (
            <>
              <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" />
              <span>กำลังตรวจสอบ...</span>
            </>
          ) : (
            t('ยืนยันรหัส OTP')
          )}
        </button>

        {/* Resend OTP */}
        <div className="flex flex-col items-center gap-3">
          {countdown > 0 ? (
            <div className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-zinc-900 border border-zinc-700 text-xs text-zinc-300">
              <Clock className="w-4 h-4 text-[#A3FF3F]" aria-hidden="true" />
              <span>{t('ขอรหัส OTP ใหม่ได้ในอีก')}</span>
              <strong className="text-white tabular-nums font-bold">{countdown}</strong>
              <span>{t('วินาที')}</span>
            </div>
          ) : (
            <button
              type="button"
              onClick={handleResend}
              disabled={isResending}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-zinc-900 border border-[#A3FF3F]/60 hover:bg-zinc-800 text-[#A3FF3F] font-bold text-xs transition-colors min-h-[44px]"
            >
              <RotateCcw className={`w-4 h-4 ${isResending ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>{isResending ? 'กำลังส่งรหัส OTP ใหม่...' : t('ขอรับรหัส OTP อีกครั้ง')}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              setAuthStep(otpPurpose === 'RESET_PIN' ? 'LOGIN_PIN' : 'REGISTER');
              setError(null);
            }}
            className="text-xs text-zinc-300 hover:text-white transition-colors min-h-[44px] flex items-center gap-1.5"
          >
            <span>{t('เบอร์โทรศัพท์ไม่ถูกต้อง?')}</span>
            <span className="text-[#A3FF3F] font-bold underline underline-offset-2">{t('แก้ไขเบอร์โทรศัพท์')}</span>
          </button>
        </div>

        {/* Troubleshooting Accordion */}
        <div className="border-t border-zinc-800 pt-4">
          <button
            type="button"
            onClick={() => setShowHelp(!showHelp)}
            aria-expanded={showHelp}
            className="text-xs text-zinc-300 hover:text-white flex items-center justify-between w-full font-medium py-2 min-h-[44px] transition-colors"
          >
            <span className="flex items-center gap-2">
              <HelpCircle className="w-4 h-4 text-zinc-400" aria-hidden="true" />
              <span>{t('ไม่ได้รับรหัส OTP? แตะเพื่อดูวิธีแก้ไข')}</span>
            </span>
            {showHelp ? (
              <ChevronUp className="w-4 h-4 text-zinc-400" aria-hidden="true" />
            ) : (
              <ChevronDown className="w-4 h-4 text-zinc-400" aria-hidden="true" />
            )}
          </button>

          {showHelp && (
            <div className="bg-zinc-900 rounded-2xl p-4 mt-2 border border-zinc-700 text-xs text-zinc-300 space-y-2.5 leading-relaxed">
              <p>
                <strong className="text-white">{t('ตรวจสอบเบอร์โทร:')}</strong> ระบบส่งไปที่{' '}
                <span className="text-[#A3FF3F] tabular-nums">{displayPhone}</span> หากเบอร์ผิดกดแก้ไขด้านบนได้ทันที
              </p>
              <p>
                <strong className="text-white">{t('สัญญาณมือถือ:')}</strong> ตรวจสอบว่าสัญญาณปกติ และไม่ได้เปิดโหมดเครื่องบิน
              </p>
              <p>
                <strong className="text-white">{t('กล่องข้อความขยะ:')}</strong> ตรวจสอบในโฟลเดอร์ SMS สแปม หรือรายการเบอร์ที่ถูกบล็อก
              </p>
              <p>
                <strong className="text-white">{t('ความล่าช้าของเครือข่าย:')}</strong> เครือข่ายอาจใช้เวลา 1–2 นาที เมื่อหมดเวลานับถอยหลังกดขอรหัสใหม่ได้ทันที
              </p>
            </div>
          )}
        </div>
      </form>
    </AuthShell>
  );
};

export default OtpView;
