'use client';

import React, { useEffect, useRef, useState } from 'react';
import { linkAfterPin, switchCall } from '../../lib/roleSwitch';

interface Preview { state: 'PIN' | 'READY'; phone: string; name: string }

interface SwitchGateProps {
  code: string;
  onSession: (data: any) => void;
  onPin: (phone: string) => void;
  onCancel: () => void;
}

/** Arriving from the passenger app: open this person's driver account. */
export default function SwitchGate({ code, onSession, onPin, onCancel }: SwitchGateProps) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const started = useRef(false);

  const open = async () => {
    setBusy(true);
    setError('');
    try {
      onSession(await switchCall('complete', { code }));
    } catch (err: any) {
      setError(err.message);
      setBusy(false);
    }
  };

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    switchCall<Preview>('preview', { code })
      .then((p) => {
        setPreview(p);
        // Another account on this device is never replaced without asking.
        if (p.state === 'READY' && localStorage.getItem('gozipp_saved_phone') === p.phone) void open();
      })
      .catch((err) => setError(err.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code]);

  const button = 'min-h-16 w-full rounded-2xl bg-emerald-400 px-4 text-xl font-bold text-slate-950 active:scale-[0.98] disabled:opacity-50';
  return (
    <main className="mx-auto flex h-full min-h-[100dvh] w-full max-w-md flex-col justify-center gap-6 bg-slate-950 px-6 text-white">
      <div className="text-center">
        <h1 className="text-3xl font-black">ใช้งานเป็นคนขับ</h1>
        {preview && <p className="mt-2 text-lg text-slate-300">{preview.name}<br />{preview.phone}</p>}
      </div>
      {error && <p role="alert" className="text-center text-lg text-red-300">{error}</p>}
      {!preview && !error && <p role="status" className="text-center text-lg text-slate-300">กำลังโหลด...</p>}
      {preview?.state === 'READY' && <button type="button" disabled={busy} onClick={() => void open()} className={button}>{busy ? 'กำลังโหลด...' : 'เข้าใช้งาน'}</button>}
      {preview?.state === 'PIN' && (
        <>
          <p className="text-center text-lg text-slate-300">ใส่ PIN ของบัญชีคนขับครั้งเดียว ครั้งต่อไปสลับได้เลย</p>
          <button type="button" onClick={() => { linkAfterPin(code); onPin(preview.phone); }} className={button}>ใส่ PIN</button>
        </>
      )}
      {!busy && (preview || error) && <button type="button" onClick={onCancel} className="min-h-14 w-full text-lg text-slate-300">เข้าสู่ระบบด้วยวิธีอื่น</button>}
    </main>
  );
}
