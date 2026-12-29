'use client';

import React, { useCallback, useEffect, useState } from 'react';
import ConsentCheckboxes from '@/components/ConsentCheckboxes';
import { useAuth } from '@/hooks/useAuth';
import { useT } from '@/lib/i18n';
import { getConsent } from '@/lib/otpClient';
import { linkAfterPin } from '@/lib/roleSwitch';
import { apiFetch } from '@/services/api';
import { useAuthStore } from '@/stores/authStore';

interface Preview { state: 'NEW' | 'PIN' | 'READY'; phone: string; name: string }

/** Arriving from the driver app: open this person's passenger account, making it on the first visit. */
export default function SwitchView({ code, onDone }: { code: string; onDone: () => void }) {
  const t = useT();
  const { restoreSession } = useAuth();
  const { setUser, setAuthStep } = useAuthStore();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const open = useCallback(async (p: Preview) => {
    setBusy(true);
    setError('');
    try {
      const { hasPin } = await apiFetch<{ hasPin: boolean }>('/api/v1/auth/switch/complete', {
        method: 'POST', body: JSON.stringify({ code, ...(p.state === 'NEW' && getConsent()) }),
      });
      localStorage.setItem('gozipp_saved_phone', p.phone);
      if (hasPin) localStorage.setItem('gozipp_has_pin', 'true');
      else localStorage.removeItem('gozipp_has_pin');
      sessionStorage.setItem('gozipp_pin_passed', 'true');
      sessionStorage.removeItem('gozipp_explicit_switch');
      sessionStorage.removeItem('gozipp_signed_out');
      await restoreSession(); // goes on to the app, or to PIN setup for a new account
      onDone();
    } catch (err: any) {
      setError(err.message);
      setBusy(false);
    }
  }, [code, onDone, restoreSession]);

  useEffect(() => {
    let active = true;
    apiFetch<Preview>('/api/v1/auth/switch/preview', { method: 'POST', body: JSON.stringify({ code }) })
      .then((p) => {
        if (!active) return;
        setPreview(p);
        // Another account on this device is never replaced without asking.
        if (p.state === 'READY' && localStorage.getItem('gozipp_saved_phone') === p.phone) void open(p);
      })
      .catch((err) => active && setError(err.message));
    return () => { active = false; };
  }, [code, open]);

  const enterPin = () => {
    if (!preview) return;
    linkAfterPin(code);
    localStorage.setItem('gozipp_saved_phone', preview.phone);
    localStorage.setItem('gozipp_has_pin', 'true');
    sessionStorage.removeItem('gozipp_explicit_switch');
    sessionStorage.removeItem('gozipp_pin_passed');
    setUser({ id: '', name: preview.name, phone: preview.phone, email: '', avatarSeed: 'user', pointsBalance: 0, freeRidesRemaining: 0 });
    setAuthStep('LOGIN_PIN');
    onDone();
  };

  const button = 'min-h-14 w-full rounded-2xl bg-[#A3FF3F] px-4 text-lg font-bold text-black active:scale-[0.98] disabled:opacity-40';
  return (
    <main className="mx-auto flex min-h-[100dvh] w-full max-w-md flex-col justify-center gap-6 bg-black px-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] text-white">
      <div className="text-center">
        <img src="/brand/logo-gozipp-square-transparent.png" alt="GOZIPP" className="mx-auto h-20 w-20 object-contain" />
        <h1 className="mt-4 text-2xl font-bold">{t('ใช้งานเป็นผู้โดยสาร')}</h1>
        {preview && <p className="mt-2 text-lg text-zinc-300">{preview.name}<br />{preview.phone}</p>}
      </div>
      {error && <p role="alert" className="text-center text-base text-red-300">{error}</p>}
      {!preview && !error && <p role="status" className="text-center text-base text-zinc-300">{t('กำลังโหลด...')}</p>}
      {preview?.state === 'NEW' && (
        <>
          <p className="text-center text-base text-zinc-300">{t('ใช้ชื่อและเบอร์เดิมได้เลย แค่ยอมรับเงื่อนไขแล้วตั้ง PIN')}</p>
          <ConsentCheckboxes onChange={setAccepted} />
          <button type="button" disabled={!accepted || busy} onClick={() => void open(preview)} className={button}>{t('ยอมรับและตั้ง PIN')}</button>
        </>
      )}
      {preview?.state === 'READY' && <button type="button" disabled={busy} onClick={() => void open(preview)} className={button}>{busy ? t('กำลังโหลด...') : t('เข้าใช้งาน')}</button>}
      {preview?.state === 'PIN' && (
        <>
          <p className="text-center text-base text-zinc-300">{t('เบอร์นี้มีบัญชีผู้โดยสารอยู่แล้ว ใส่ PIN ของบัญชีผู้โดยสารครั้งเดียว ครั้งต่อไปสลับได้เลย')}</p>
          <button type="button" onClick={enterPin} className={button}>{t('ใส่ PIN')}</button>
        </>
      )}
      {!busy && (preview || error) && (
        <button type="button" onClick={() => { void restoreSession(); onDone(); }} className="min-h-12 w-full text-base text-zinc-300">{t('เข้าสู่ระบบด้วยวิธีอื่น')}</button>
      )}
    </main>
  );
}
