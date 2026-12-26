import React, { useState } from 'react';
import { useAdminStore } from '../../stores/adminStore';
import { useUIStore } from '../../stores/uiStore';
import { useAdminAuth } from '../../hooks/useAdminAuth';
import { APP_LOGO_PATH } from '@/constants';
import { AlertCircle, ArrowLeft, Check, Copy, Eye, EyeOff, ShieldCheck } from 'lucide-react';
import LocalQrCode from '@/components/auth/LocalQrCode';

/**
 * Admin login — username/password + TOTP MFA against the real backend.
 * First login forces Authenticator enrollment (server returns otpauth URL).
 */
const LoginView: React.FC = () => {
  const { isLoading } = useUIStore();
  const { login, verifyMfa, activateMfa, error, setError } = useAdminAuth();
  const setActiveSection = useAdminStore((s) => s.setActiveSection);

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [mfaCode, setMfaCode] = useState('');
  const [challengeToken, setChallengeToken] = useState<string | null>(null);
  const [setup, setSetup] = useState<{ setupToken: string; otpauthUrl: string } | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);

  const isMfaStep = Boolean(challengeToken || setup);

  const handlePasswordLogin = async () => {
    if (!username.trim() || !password) return setError('กรุณากรอกชื่อผู้ใช้และรหัสผ่าน');
    const res = await login(username.trim(), password);
    if (!res.ok) return;
    if (res.loggedIn) {
      setActiveSection('dashboard');
    } else if ('mfa' in res) {
      setChallengeToken(res.challengeToken);
    } else if ('setup' in res) {
      setSetup({ setupToken: res.setupToken, otpauthUrl: res.otpauthUrl });
    }
  };

  const handleMfa = async () => {
    if (mfaCode.length < 6 || !challengeToken) return;
    if (await verifyMfa(challengeToken, mfaCode)) setActiveSection('dashboard');
  };

  const handleActivate = async () => {
    if (mfaCode.length < 6 || !setup) return;
    if (await activateMfa(setup.setupToken, mfaCode)) setActiveSection('dashboard');
  };

  const getSetupSecret = (otpauthUrl: string): string | null => {
    try {
      return new URL(otpauthUrl).searchParams.get('secret');
    } catch {
      return null;
    }
  };

  const handleCopySecret = async (secretKey: string) => {
    try {
      await navigator.clipboard.writeText(secretKey);
      setCopiedSecret(true);
      setTimeout(() => setCopiedSecret(false), 2000);
    } catch {}
  };

  const setupSecret = setup ? getSetupSecret(setup.otpauthUrl) : null;

  return (
    <div className="min-h-[100dvh] w-full bg-slate-950 text-slate-50 flex flex-col justify-center items-center px-4 py-8 sm:px-6 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))]">
      <div className="w-full max-w-[420px]">
        <div className="w-full rounded-2xl border border-white/10 bg-slate-900/90 p-6 sm:p-8">
          {/* Header */}
          <div className="w-12 h-12 rounded-xl bg-slate-950 border border-emerald-500/30 p-2 flex items-center justify-center mb-5">
            <img src={APP_LOGO_PATH} className="w-full h-full object-contain" alt="GOZIPP" />
          </div>

          <h1 className="text-2xl font-bold tracking-tight text-white">Admin Console</h1>
          <p className="text-sm text-slate-400 mt-1.5 leading-relaxed">
            สำหรับเจ้าหน้าที่ GOZIPP เท่านั้น — ยืนยันตัวตน 2 ชั้นทุกครั้ง
          </p>

          {/* 2-Step Status Indicator */}
          <div className="mt-5 mb-6 flex items-center gap-2 text-xs font-medium">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 border transition-colors ${
                !isMfaStep
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                  : 'border-white/10 bg-slate-950/60 text-slate-400'
              }`}
            >
              {isMfaStep ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <span>1.</span>}
              <span>บัญชีผู้ใช้</span>
            </span>
            <span className="h-px flex-1 bg-white/10" aria-hidden="true" />
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 border transition-colors ${
                isMfaStep
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                  : 'border-white/10 bg-slate-950/60 text-slate-500'
              }`}
            >
              <span>2. รหัส 2FA</span>
            </span>
          </div>

          {error && (
            <div
              role="alert"
              className="mb-5 flex items-start gap-2.5 rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-3 text-sm text-red-300"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
              <span className="leading-snug">{error}</span>
            </div>
          )}

          {/* Step 1: Password Login */}
          {!challengeToken && !setup && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handlePasswordLogin();
              }}
              className="space-y-4"
            >
              <div>
                <label htmlFor="admin-username" className="block text-xs font-semibold text-slate-300 mb-2">
                  ชื่อผู้ใช้
                </label>
                <input
                  id="admin-username"
                  type="text"
                  autoComplete="username"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder="กรอกชื่อผู้ใช้"
                  className="h-12 w-full rounded-xl border border-white/10 bg-slate-950 px-4 text-base font-medium text-white placeholder:text-slate-500 outline-none transition-colors focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
                  value={username}
                  onChange={(e) => {
                    setUsername(e.target.value);
                    setError(null);
                  }}
                />
              </div>

              <div>
                <label htmlFor="admin-password" className="block text-xs font-semibold text-slate-300 mb-2">
                  รหัสผ่าน
                </label>
                <div className="relative">
                  <input
                    id="admin-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    placeholder="กรอกรหัสผ่าน"
                    className="h-12 w-full rounded-xl border border-white/10 bg-slate-950 pl-4 pr-12 text-base font-medium text-white placeholder:text-slate-500 outline-none transition-colors focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      setError(null);
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 h-9 w-9 rounded-lg flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/5 transition-colors"
                    aria-label={showPassword ? 'ซ่อนรหัสผ่าน' : 'แสดงรหัสผ่าน'}
                  >
                    {showPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={isLoading}
                className="h-12 w-full rounded-xl bg-emerald-500 hover:bg-emerald-400 active:bg-emerald-600 text-slate-950 font-bold text-base transition-colors disabled:opacity-50 disabled:cursor-not-allowed mt-2"
              >
                {isLoading ? 'กำลังตรวจสอบ...' : 'ถัดไป'}
              </button>
            </form>
          )}

          {/* Step 2: Existing TOTP Verification */}
          {challengeToken && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleMfa();
              }}
              className="space-y-4"
            >
              <div>
                <label htmlFor="admin-mfa-code" className="block text-sm text-slate-300 mb-3">
                  กรอกรหัส 6 หลักจากแอป Authenticator
                </label>
                <input
                  id="admin-mfa-code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  placeholder="000000"
                  autoFocus
                  className="h-14 w-full rounded-xl border border-white/10 bg-slate-950 px-3 text-center text-2xl sm:text-3xl font-bold tracking-[0.35em] sm:tracking-[0.5em] tabular-nums text-white placeholder:text-slate-600 outline-none transition-colors focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
                  value={mfaCode}
                  onChange={(e) => {
                    setMfaCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                    setError(null);
                  }}
                />
              </div>

              <button
                type="submit"
                disabled={isLoading || mfaCode.length < 6}
                className="h-12 w-full rounded-xl bg-emerald-500 hover:bg-emerald-400 active:bg-emerald-600 text-slate-950 font-bold text-base transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isLoading ? 'กำลังยืนยัน...' : 'ยืนยันและเข้าสู่ระบบ'}
              </button>

              <button
                type="button"
                onClick={() => {
                  setChallengeToken(null);
                  setMfaCode('');
                  setError(null);
                }}
                className="min-h-[44px] w-full rounded-xl text-sm font-medium text-slate-400 hover:text-white hover:bg-white/5 transition-colors flex items-center justify-center gap-1.5"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>ย้อนกลับ</span>
              </button>
            </form>
          )}

          {/* Step 2 (First Login): Local TOTP Enrollment */}
          {setup && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleActivate();
              }}
              className="space-y-4"
            >
              <div className="text-center">
                <p className="text-sm font-medium text-slate-300 mb-3">
                  สแกน QR Code ด้วยแอป Authenticator
                </p>
                <div className="inline-block rounded-xl bg-white p-3 mx-auto">
                  <LocalQrCode
                    value={setup.otpauthUrl}
                    size={160}
                    className="w-40 h-40 mx-auto"
                  />
                </div>
              </div>

              {setupSecret && (
                <div>
                  <p className="text-xs text-slate-400 text-center mb-1.5">
                    หรือกรอกรหัส Setup Key ด้วยตนเอง
                  </p>
                  <div className="flex items-center gap-2 rounded-xl border border-white/10 bg-slate-950 p-2.5">
                    <code className="flex-1 min-w-0 font-mono text-emerald-400 font-semibold text-xs sm:text-sm tracking-wider text-center break-all select-all">
                      {setupSecret}
                    </code>
                    <button
                      type="button"
                      onClick={() => void handleCopySecret(setupSecret)}
                      className="h-9 w-9 shrink-0 rounded-lg border border-white/10 bg-white/5 hover:bg-white/10 flex items-center justify-center text-slate-300 hover:text-white transition-colors"
                      aria-label="คัดลอก Setup Key"
                    >
                      {copiedSecret ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
              )}

              <div>
                <label htmlFor="admin-setup-code" className="block text-xs text-slate-400 text-center mb-2">
                  เมื่อผูกสำเร็จแล้ว กรอกรหัส OTP 6 หลักจากแอป
                </label>
                <input
                  id="admin-setup-code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  placeholder="000000"
                  autoFocus
                  className="h-14 w-full rounded-xl border border-white/10 bg-slate-950 px-3 text-center text-2xl sm:text-3xl font-bold tracking-[0.35em] sm:tracking-[0.5em] tabular-nums text-white placeholder:text-slate-600 outline-none transition-colors focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
                  value={mfaCode}
                  onChange={(e) => {
                    setMfaCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                    setError(null);
                  }}
                />
              </div>

              <button
                type="submit"
                disabled={isLoading || mfaCode.length < 6}
                className="h-12 w-full rounded-xl bg-emerald-500 hover:bg-emerald-400 active:bg-emerald-600 text-slate-950 font-bold text-base transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isLoading ? 'กำลังเปิดใช้งาน...' : 'เปิดใช้งานและเข้าสู่ระบบ'}
              </button>

              <button
                type="button"
                onClick={() => {
                  setSetup(null);
                  setMfaCode('');
                  setError(null);
                }}
                className="min-h-[44px] w-full rounded-xl text-sm font-medium text-slate-400 hover:text-white hover:bg-white/5 transition-colors flex items-center justify-center gap-1.5"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>ย้อนกลับ</span>
              </button>
            </form>
          )}
        </div>

        <p className="mt-5 flex items-center justify-center gap-1.5 text-center text-xs text-slate-500">
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-500/80 shrink-0" />
          <span>Protected by HttpOnly Session &amp; TOTP MFA • GOZIPP Control Center</span>
        </p>
      </div>
    </div>
  );
};

export default LoginView;
