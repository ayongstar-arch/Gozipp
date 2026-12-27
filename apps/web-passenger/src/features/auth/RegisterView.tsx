'use client';
import React, { useState, useEffect } from 'react';
import { Gift, RotateCcw, HelpCircle, ChevronDown, ChevronUp, Loader2, Clock } from 'lucide-react';
import { useAuthStore } from '../../stores/authStore';
import { useUIStore } from '../../stores/uiStore';
import { useAuth } from '../../hooks/useAuth';
import { useFirebasePhoneAuth } from '../../hooks/useFirebasePhoneAuth';
import { otpExtras, rememberOtpRequest, otpRequestIdFor, getConsent, listenForSmsOtp, resolveOtpProvider } from '@/lib/otpClient';
import ConsentCheckboxes from '@/components/ConsentCheckboxes';
import { useT } from '@/lib/i18n';
import AuthShell from './AuthShell';

const formatThaiPhone = (raw: string): string => {
  const digits = raw.replace(/\D/g, '').slice(0, 10);
  if (digits.length > 6) {
    return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`;
  }
  if (digits.length > 3) {
    return `${digits.slice(0, 3)}-${digits.slice(3)}`;
  }
  return digits;
};

const RegisterView: React.FC = () => {
  const t = useT();
  const setAuthStep = useAuthStore((state) => state.setAuthStep);
  const user = useAuthStore((state) => state.user);
  const setUser = useAuthStore((state) => state.setUser);
  const { isLoading: authLoading, setIsLoading, setToastMessage } = useUIStore();
  const { error: backendError, setError: setBackendError } = useAuth();
  const {
    isLoading: firebaseLoading,
    error: firebaseError,
    setError: setFirebaseError,
    initRecaptcha,
    sendOtp,
    verifyOtp: verifyFirebaseOtp,
  } = useFirebasePhoneAuth();

  const [formData, setFormData] = useState(() => ({
    name: user?.name || '',
    phone: user?.phone ? formatThaiPhone(user.phone) : '',
  }));
  const [referralCode, setReferralCode] = useState('');

  // OTP Flow States
  const [otpStep, setOtpStep] = useState(false);
  const [otpDigits, setOtpDigits] = useState(['', '', '', '', '', '']);
  const [countdown, setCountdown] = useState(60);
  const [isResending, setIsResending] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [usedBackendFallback, setUsedBackendFallback] = useState(false);
  const [acceptTerms, setAcceptTerms] = useState(false);

  // Pre-fill phone if user arrived from LoginView smart routing
  useEffect(() => {
    if (user?.phone && !formData.phone) {
      setFormData((prev) => ({
        ...prev,
        phone: formatThaiPhone(user.phone),
      }));
    }
  }, [user?.phone, formData.phone]);

  // Auto-fill the code from the SMS (WebOTP) while the OTP step is shown.
  useEffect(() => (otpStep ? listenForSmsOtp((code) => setOtpDigits(code.split(''))) : undefined), [otpStep]);

  const isLoading = authLoading || firebaseLoading;
  const error = firebaseError || backendError;
  const setError = (msg: string | null) => {
    setFirebaseError(msg);
    setBackendError(msg);
  };

  const [otpProvider, setOtpProvider] = useState<'firebase' | 'thaibulksms'>(
    (process.env.NEXT_PUBLIC_OTP_PROVIDER || 'thaibulksms').toLowerCase() === 'firebase' ? 'firebase' : 'thaibulksms',
  );
  const useFirebaseOtp = otpProvider !== 'thaibulksms';

  // Resolve runtime OTP provider from backend and read stored referral code
  useEffect(() => {
    let cancelled = false;
    resolveOtpProvider().then((provider) => {
      if (!cancelled) setOtpProvider(provider);
    });
    if (typeof window !== 'undefined') {
      const storedRef = localStorage.getItem('gozipp_referrer_code');
      if (storedRef) {
        setReferralCode(storedRef);
      }
    }
    return () => {
      cancelled = true;
    };
  }, []);

  // Initialize reCAPTCHA only when Firebase OTP mode is active
  useEffect(() => {
    if (useFirebaseOtp) {
      initRecaptcha('recaptcha-container');
    }
  }, [initRecaptcha, useFirebaseOtp]);

  // Live Countdown Timer for Resend OTP
  useEffect(() => {
    if (otpStep && countdown > 0) {
      const timer = setTimeout(() => setCountdown((c) => c - 1), 1000);
      return () => clearTimeout(timer);
    }
  }, [otpStep, countdown]);

  // STEP 1: Send OTP via configured provider (ThaiBulkSMS default; Firebase fallback-enabled)
  const handleSendOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    const phoneNumber = formData.phone.replace(/\D/g, '');
    const name = formData.name.trim();
    if (name.length < 2) return setError('กรุณากรอกชื่อ-นามสกุล');
    if (!/^0[689]\d{8}$/.test(phoneNumber)) {
      return setError('กรุณากรอกเบอร์โทรศัพท์มือถือไทย 10 หลักที่ขึ้นต้นด้วย 06, 08 หรือ 09');
    }

    setError(null);
    const activeProvider = await resolveOtpProvider();
    setOtpProvider(activeProvider);
    const shouldUseFirebase = activeProvider !== 'thaibulksms';

    let success = false;
    if (shouldUseFirebase) {
      try {
        success = await sendOtp(phoneNumber);
      } catch (fbErr) {
        console.warn('Firebase sendOtp error, attempting backend fallback:', fbErr);
      }
    }

    // Primary path for ThaiBulkSMS, or fallback when Firebase fails/exhausts quota
    if (!success) {
      setIsLoading(true);
      try {
        const res = await fetch('/api/v1/auth/request-otp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ phoneNumber, purpose: 'REGISTER', ...(await otpExtras()) }),
        });
        const data = await res.json();
        rememberOtpRequest(phoneNumber, data);
        if (res.ok && data.success) {
          success = true;
          setUsedBackendFallback(true);
        } else {
          setError(data.message || data.error || t('ไม่สามารถส่ง OTP ได้ กรุณารอสักครู่แล้วลองใหม่'));
        }
      } catch (err: any) {
        setError(err?.message || 'เกิดข้อผิดพลาดในการเชื่อมต่อเซิร์ฟเวอร์');
      } finally {
        setIsLoading(false);
      }
    }

    if (success) {
      setOtpStep(true);
      setCountdown(60);
      setOtpDigits(['', '', '', '', '', '']);
      setToastMessage('OTP ถูกส่งไปยังเบอร์ของคุณแล้ว');
      setTimeout(() => {
        document.getElementById('otp-0')?.focus();
      }, 100);
    }
  };

  // RESEND OTP
  const handleResendOtp = async () => {
    if (countdown > 0 || isResending) return;
    setIsResending(true);
    setError(null);
    const phoneNumber = formData.phone.replace(/\D/g, '');

    try {
      const activeProvider = await resolveOtpProvider();
      setOtpProvider(activeProvider);
      const shouldUseFirebase = activeProvider !== 'thaibulksms';

      let sent = false;
      if (shouldUseFirebase) {
        try {
          sent = await sendOtp(phoneNumber);
        } catch (fbErr) {
          console.warn('Firebase resend error, attempting backend fallback:', fbErr);
        }
      }

      if (!sent) {
        try {
          const res = await fetch('/api/v1/auth/request-otp', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ phoneNumber, purpose: 'REGISTER', ...(await otpExtras()) }),
          });
          const data = await res.json();
          rememberOtpRequest(phoneNumber, data);
          if (res.ok && data.success) {
            sent = true;
            setUsedBackendFallback(true);
          } else {
            setError(data.message || data.error || t('ไม่สามารถส่ง OTP ได้ กรุณารอสักครู่แล้วลองใหม่'));
          }
        } catch (err: any) {
          setError(err?.message || 'เกิดข้อผิดพลาดในการเชื่อมต่อเซิร์ฟเวอร์');
        }
      }

      if (sent) {
        setCountdown(60);
        setOtpDigits(['', '', '', '', '', '']);
        setToastMessage(`ส่งรหัส OTP ใหม่ไปยัง ${formData.phone} เรียบร้อยแล้ว`);
        setTimeout(() => {
          document.getElementById('otp-0')?.focus();
        }, 100);
      }
    } finally {
      setIsResending(false);
    }
  };

  const handleOtpChange = (index: number, value: string) => {
    if (isNaN(Number(value))) return;
    const newOtp = [...otpDigits];
    newOtp[index] = value.substring(value.length - 1);
    setOtpDigits(newOtp);
    setError(null);

    if (value && index < 5) {
      document.getElementById(`otp-${index + 1}`)?.focus();
    }
  };

  const handleKeyDown = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace') {
      if (!otpDigits[index] && index > 0) {
        const newOtp = [...otpDigits];
        newOtp[index - 1] = '';
        setOtpDigits(newOtp);
        document.getElementById(`otp-${index - 1}`)?.focus();
      }
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    e.preventDefault();
    const pasted = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
    if (!pasted) return;
    const newOtp = [...otpDigits];
    for (let i = 0; i < 6; i++) {
      newOtp[i] = pasted[i] || '';
    }
    setOtpDigits(newOtp);
    setError(null);
    const nextIdx = Math.min(pasted.length, 5);
    document.getElementById(`otp-${nextIdx}`)?.focus();
  };

  const completeAuthSuccess = (data: any, phoneNumber: string) => {
    setUser({
      id: data.passengerId || data.user?.id || '',
      name: data.name || data.user?.name || formData.name,
      phone: phoneNumber,
      email: data.user?.email || '',
      avatarSeed: (data.passengerId || data.user?.id || 'user').slice(0, 8),
      pointsBalance: Number(data.pointsBalance ?? data.user?.pointsBalance) || 0,
      freeRidesRemaining: data.freeRidesRemaining ?? 3,
    });

    if ((data.passengerId || data.user?.id) && typeof window !== 'undefined') {
      localStorage.setItem('gozipp_passenger_id', data.passengerId || data.user?.id);
    }

    if (data.hasPin) {
      setAuthStep('APP_SHELL');
    } else {
      setAuthStep('SETUP_PIN');
    }
    setToastMessage('ลงทะเบียนสำเร็จ!');
  };

  // STEP 2: Verify OTP
  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    const code = otpDigits.join('');
    if (code.length !== 6) return setError('กรุณากรอกรหัส OTP 6 หลัก');

    const phoneNumber = formData.phone.replace(/\D/g, '');

    const activeProvider = await resolveOtpProvider();
    const shouldUseFirebase = activeProvider !== 'thaibulksms';

    if (usedBackendFallback || !shouldUseFirebase) {
      try {
        setIsLoading(true);
        const res = await fetch('/api/v1/auth/verify-otp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-client-platform': 'web' },
          credentials: 'include',
          body: JSON.stringify({
            phoneNumber,
            otp: code,
            otpRequestId: otpRequestIdFor(phoneNumber),
            purpose: 'REGISTER',
            name: formData.name.trim(),
            referralCode: referralCode.trim().toUpperCase() || undefined,
          }),
        });
        const data = await res.json();
        if (res.ok && (data.success || data.user || data.passengerId)) {
          completeAuthSuccess(data, phoneNumber);
        } else {
          setError(data.message || data.error || t('รหัส OTP ไม่ถูกต้อง กรุณาลองใหม่'));
        }
      } catch {
        setError('เกิดข้อผิดพลาดในการตรวจสอบ OTP');
      } finally {
        setIsLoading(false);
      }
      return;
    }

    const idToken = await verifyFirebaseOtp(code);
    if (idToken) {
      try {
        setIsLoading(true);
        const res = await fetch('/api/v1/auth/firebase-verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-client-platform': 'web' },
          credentials: 'include',
          body: JSON.stringify({
            idToken,
            phoneNumber,
            name: formData.name.trim(),
            role: 'PASSENGER',
            ...getConsent(),
            purpose: 'REGISTER',
            referralCode: referralCode.trim().toUpperCase() || undefined,
          }),
        });
        const data = await res.json();

        if (data.success || data.user || data.passengerId) {
          completeAuthSuccess(data, phoneNumber);
        } else {
          setError(data.message || t('ไม่สามารถลงทะเบียนได้ กรุณาลองใหม่'));
        }
      } catch {
        setError('เกิดข้อผิดพลาดในการเชื่อมต่อเซิร์ฟเวอร์');
      } finally {
        setIsLoading(false);
      }
    } else {
      try {
        const res = await fetch('/api/v1/auth/verify-otp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-client-platform': 'web' },
          credentials: 'include',
          body: JSON.stringify({
            phoneNumber,
            otp: code,
            otpRequestId: otpRequestIdFor(phoneNumber),
            purpose: 'REGISTER',
            name: formData.name.trim(),
            referralCode: referralCode.trim().toUpperCase() || undefined,
          }),
        });
        const data = await res.json();
        if (res.ok && (data.success || data.user || data.passengerId)) {
          completeAuthSuccess(data, phoneNumber);
          return;
        }
      } catch {
        // Error state already set by verifyFirebaseOtp
      }
    }
  };

  return (
    <AuthShell
      title={otpStep ? t('ยืนยันรหัส OTP') : t('สมัครใช้งานผู้โดยสาร')}
      subtitle={
        otpStep ? (
          <>
            ส่งรหัส 6 หลักไปที่{' '}
            <span className="text-[#A3FF3F] font-semibold tabular-nums">{formData.phone}</span>
          </>
        ) : (
          t('ระบุชื่อสำหรับให้คนขับติดต่อ และยืนยันเบอร์ด้วย OTP ครั้งเดียว')
        )
      }
      onBack={() => {
        if (otpStep) {
          setOtpStep(false);
          setOtpDigits(['', '', '', '', '', '']);
          setError(null);
        } else {
          setAuthStep('LOGIN');
        }
      }}
      error={error}
    >
      {/* Invisible reCAPTCHA container */}
      <div id="recaptcha-container" />

      <form onSubmit={otpStep ? handleVerifyOtp : handleSendOtp} noValidate className="space-y-5">
        {!otpStep ? (
          <div className="space-y-4">
            <div>
              <label htmlFor="register-name" className="block text-sm font-semibold text-zinc-200 mb-2">
                {t('ชื่อ-นามสกุล')}
              </label>
              <input
                id="register-name"
                type="text"
                autoComplete="name"
                placeholder="เช่น สมชาย ใจดี"
                value={formData.name}
                onChange={(e) => {
                  setFormData({ ...formData, name: e.target.value });
                  setError(null);
                }}
                className="w-full bg-zinc-900 border border-zinc-600 focus:border-[#A3FF3F] focus:ring-2 focus:ring-[#A3FF3F]/25 px-4 py-3.5 rounded-2xl text-base sm:text-lg font-medium text-white outline-none transition-colors placeholder:text-zinc-400 caret-[#A3FF3F]"
                required
              />
            </div>

            <div>
              <label htmlFor="register-phone" className="block text-sm font-semibold text-zinc-200 mb-2">
                {t('เบอร์โทรศัพท์')}
              </label>
              <input
                id="register-phone"
                type="tel"
                inputMode="tel"
                autoComplete="tel-national"
                maxLength={12}
                placeholder="081-234-5678"
                value={formData.phone}
                onChange={(e) => {
                  setFormData({ ...formData, phone: formatThaiPhone(e.target.value) });
                  setError(null);
                }}
                className="w-full bg-zinc-900 border border-zinc-600 focus:border-[#A3FF3F] focus:ring-2 focus:ring-[#A3FF3F]/25 px-4 py-3.5 rounded-2xl text-lg sm:text-xl font-bold tracking-[0.06em] tabular-nums text-white outline-none transition-colors placeholder:text-zinc-400 placeholder:font-normal placeholder:tracking-normal caret-[#A3FF3F]"
                required
              />
            </div>

            {referralCode ? (
              <div className="flex items-center justify-between gap-2 p-3.5 rounded-2xl bg-zinc-900 border border-[#A3FF3F]/40 text-xs">
                <div className="flex items-center gap-2 text-zinc-200">
                  <Gift className="w-4 h-4 text-[#A3FF3F] shrink-0" aria-hidden="true" />
                  <span>
                    {t('รหัสแนะนำ:')} <strong className="text-white tracking-wider">{referralCode}</strong>
                  </span>
                </div>
                <span className="bg-[#A3FF3F]/15 text-[#A3FF3F] px-2.5 py-1 rounded-full font-bold shrink-0">
                  {t('ผูกสิทธิ์แล้ว')}
                </span>
              </div>
            ) : (
              <div>
                <label htmlFor="register-referral" className="block text-sm font-semibold text-zinc-300 mb-2">
                  {t('รหัสแนะนำเพื่อน (ถ้ามี)')}
                </label>
                <input
                  id="register-referral"
                  type="text"
                  placeholder="เช่น P-XXXXXX หรือเว้นว่างไว้"
                  value={referralCode}
                  onChange={(e) => setReferralCode(e.target.value.toUpperCase().trim())}
                  className="w-full bg-zinc-900 border border-zinc-600 focus:border-[#A3FF3F] focus:ring-2 focus:ring-[#A3FF3F]/25 px-4 py-3 rounded-2xl text-sm font-semibold text-white outline-none transition-colors placeholder:text-zinc-400 placeholder:font-normal tracking-wider caret-[#A3FF3F]"
                />
              </div>
            )}

            <div className="pt-2">
              <ConsentCheckboxes theme="dark" onChange={setAcceptTerms} />
            </div>
          </div>
        ) : (
          <div className="space-y-6">
            {/* 6-Digit OTP Input Boxes */}
            <div className="flex gap-2 sm:gap-2.5 justify-center py-1">
              {otpDigits.map((digit, i) => (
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

            {/* Countdown and Resend OTP */}
            <div className="flex flex-col items-center gap-3">
              {countdown > 0 ? (
                <div className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-zinc-900 border border-zinc-700 text-xs text-zinc-300">
                  <Clock className="w-4 h-4 text-[#A3FF3F]" aria-hidden="true" />
                  <span>{t('ขอรหัสใหม่ได้ในอีก')}</span>
                  <strong className="text-white tabular-nums font-bold">{countdown}</strong>
                  <span>{t('วินาที')}</span>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={handleResendOtp}
                  disabled={isResending}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-zinc-900 border border-[#A3FF3F]/60 hover:bg-zinc-800 text-[#A3FF3F] font-bold text-xs transition-colors min-h-[44px]"
                >
                  <RotateCcw
                    className={`w-4 h-4 ${isResending ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  <span>{isResending ? 'กำลังส่งรหัส OTP ใหม่...' : t('ขอรับรหัส OTP อีกครั้ง')}</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setOtpStep(false);
                  setOtpDigits(['', '', '', '', '', '']);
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
                    <span className="text-[#A3FF3F] tabular-nums">{formData.phone}</span> หากเบอร์ผิดกดแก้ไขด้านบนได้ทันที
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
          </div>
        )}

        <button
          type="submit"
          disabled={isLoading || (otpStep && otpDigits.join('').length < 6) || (!otpStep && !acceptTerms)}
          className="w-full py-4 px-6 rounded-2xl font-bold text-base sm:text-lg transition-all flex items-center justify-center gap-2 enabled:bg-[#A3FF3F] enabled:text-[#04070B] enabled:hover:bg-[#b5ff63] enabled:active:scale-[0.99] enabled:shadow-[0_8px_24px_rgba(163,255,63,0.18)] disabled:bg-zinc-800 disabled:text-zinc-400 disabled:border disabled:border-zinc-700 disabled:cursor-not-allowed"
        >
          {isLoading ? (
            <>
              <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" />
              <span>กำลังดำเนินการ...</span>
            </>
          ) : otpStep ? (
            t('ยืนยันรหัส OTP')
          ) : (
            t('ขอรับรหัส OTP')
          )}
        </button>
      </form>
    </AuthShell>
  );
};

export default RegisterView;
