import React, { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2 } from 'lucide-react';
import { useT } from '@/lib/i18n';

type Status = 'idle' | 'checking' | 'valid' | 'validDriver' | 'invalid' | 'unknown';

/** Invite code on the sign-up form. A wrong code is pointed out, but never stops the sign-up. */
export default function ReferralCodeField({ value, onChange }: { value: string; onChange: (code: string) => void }) {
  const t = useT();
  const [status, setStatus] = useState<Status>('idle');

  useEffect(() => {
    if (!value) return setStatus('idle');
    setStatus('checking');
    const abort = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/v1/auth/referral-check?code=${encodeURIComponent(value)}`, { cache: 'no-store', signal: abort.signal });
        const data = await res.json();
        if (abort.signal.aborted) return;
        setStatus(res.ok && typeof data.valid === 'boolean' ? (!data.valid ? 'invalid' : data.inviter === 'DRIVER' ? 'validDriver' : 'valid') : 'unknown');
      } catch {
        if (!abort.signal.aborted) setStatus('unknown');
      }
    }, 600);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [value]);

  const ok = status === 'valid' || status === 'validDriver';
  const border = ok ? 'border-[#A3FF3F]' : status === 'invalid' ? 'border-amber-400' : 'border-zinc-600';
  return (
    <div>
      <label htmlFor="register-referral" className="block text-sm font-semibold text-zinc-300 mb-2">
        {t('รหัสแนะนำเพื่อน (ถ้ามี)')}
      </label>
      <div className="relative">
        <input
          id="register-referral"
          type="text"
          autoCapitalize="characters"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          maxLength={20}
          placeholder="P-XXXXXX"
          value={value}
          onChange={(e) => onChange(e.target.value.toUpperCase().trim())}
          aria-describedby="register-referral-status"
          className={`w-full bg-zinc-900 border ${border} focus:ring-2 focus:ring-[#A3FF3F]/25 pl-4 pr-12 py-3 min-h-12 rounded-2xl text-base font-semibold text-white outline-none transition-colors placeholder:text-zinc-400 placeholder:font-normal tracking-wider caret-[#A3FF3F]`}
        />
        <span className="absolute right-4 top-1/2 -translate-y-1/2" aria-hidden="true">
          {status === 'checking' && <Loader2 className="w-5 h-5 animate-spin text-zinc-400" />}
          {ok && <CheckCircle2 className="w-5 h-5 text-[#A3FF3F]" />}
          {status === 'invalid' && <AlertCircle className="w-5 h-5 text-amber-400" />}
        </span>
      </div>
      <p id="register-referral-status" role="status" className={`text-sm mt-1.5 empty:mt-0 ${ok ? 'text-[#A3FF3F]' : status === 'invalid' ? 'text-amber-300' : 'text-zinc-400'}`}>
        {status === 'valid' && t('รหัสถูกต้อง เพื่อนจะได้รางวัลเมื่อคุณนั่งเที่ยวแรก')}
        {status === 'validDriver' && t('รหัสพี่วินถูกต้อง สมัครต่อได้เลย')}
        {status === 'invalid' && t('ไม่พบรหัสนี้ ลองตรวจอีกครั้ง หรือสมัครต่อโดยไม่ใช้รหัสก็ได้')}
        {status === 'unknown' && t('ตรวจรหัสไม่ได้ตอนนี้ สมัครต่อได้เลย')}
      </p>
    </div>
  );
}
