'use client';

import InstallPwaPrompt from '../InstallPwaPrompt';
import React, { useState } from 'react';
import { API_BASE_URL } from '../../constants';
import { useAuthStore } from '../../stores/authStore';
import { isWeakPin, WEAK_PIN_MESSAGE } from '../../lib/pinPolicy';
import { notify } from './feedback';
import { goToPassengerApp } from '../../lib/roleSwitch';
import PinInput, { PIN_LENGTH } from './PinInput';

type Step = 'MENU' | 'CURRENT' | 'NEW' | 'CONFIRM';
const TITLES: Record<Step, string> = {
  MENU: 'บัญชีและ PIN',
  CURRENT: 'ใส่ PIN ปัจจุบัน',
  NEW: 'ตั้ง PIN ใหม่ 6 หลัก',
  CONFIRM: 'ใส่ PIN ใหม่อีกครั้ง',
};

interface AccountSheetProps {
  name: string;
  phone: string;
  onClose: () => void;
  onLogout: () => void;
}

export default function AccountSheet({ name, phone, onClose, onLogout }: AccountSheetProps) {
  const [step, setStep] = useState<Step>('MENU');
  const [pin, setPin] = useState('');
  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const go = (next: Step, message = '') => {
    setPin('');
    setError(message);
    setStep(next);
  };

  const ride = async () => {
    setBusy(true);
    setError('');
    try {
      await goToPassengerApp();
    } catch (err: any) {
      setError(err.message);
      setBusy(false);
    }
  };

  const save = async (confirmed: string) => {
    if (confirmed !== newPin) return go('NEW', 'PIN ใหม่สองครั้งไม่ตรงกัน กรุณาตั้งใหม่');
    setBusy(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/v1/auth/change-pin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${useAuthStore.getState().token || ''}` },
        body: JSON.stringify({ currentPin, newPin }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return go('CURRENT', data.message || 'เปลี่ยน PIN ไม่สำเร็จ กรุณาลองใหม่');
      notify('เปลี่ยน PIN แล้ว ครั้งต่อไปใช้ PIN ใหม่');
      onClose();
    } catch {
      go('CURRENT', 'เชื่อมต่อไม่ได้ กรุณาตรวจสอบสัญญาณแล้วลองใหม่');
    } finally {
      setBusy(false);
    }
  };

  const next = (value: string) => {
    if (step === 'CURRENT') {
      setCurrentPin(value);
      go('NEW');
    } else if (step === 'NEW') {
      if (isWeakPin(value)) return go('NEW', WEAK_PIN_MESSAGE);
      setNewPin(value);
      go('CONFIRM');
    } else {
      void save(value);
    }
  };

  const row = 'flex min-h-14 w-full items-center justify-center rounded-2xl text-lg font-bold';
  return (
    <div className="fixed inset-0 z-[1200] flex items-end justify-center bg-black/70" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={TITLES[step]}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.key === 'Escape' && onClose()}
        className="max-h-full w-full max-w-md overflow-y-auto rounded-t-3xl border-t border-slate-700 bg-slate-900 p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-white"
      >
        <h2 className="text-xl font-bold">{TITLES[step]}</h2>
        {step === 'MENU' ? (
          <>
            <p className="mt-1 text-base text-slate-300">{name} · {phone}</p>
            <button type="button" onClick={() => go('CURRENT')} className={`${row} mt-5 bg-slate-700`}>เปลี่ยน PIN</button>
            <button type="button" onClick={() => void ride()} disabled={busy} className={`${row} mt-3 bg-slate-700`}>{busy ? 'กำลังสลับ...' : 'เรียกรถในฐานะผู้โดยสาร'}</button>
            {error && <p role="alert" className="mt-2 text-center text-base text-red-300">{error}</p>}
            <div className="mt-3"><InstallPwaPrompt mode="row" /></div>
            <button type="button" onClick={onLogout} className={`${row} mt-3 border-2 border-red-500 text-red-300`}>ออกจากระบบ</button>
          </>
        ) : (
          <div className="mt-4 flex flex-col items-center">
            {error && <p role="alert" className="mb-4 text-center text-base text-red-300">{error}</p>}
            <PinInput key={step} label={TITLES[step]} value={pin} onChange={setPin} onComplete={next} disabled={busy} />
            {step === 'CURRENT' && (
              <p className="text-center text-sm text-slate-300">
                จำไม่ได้ หรือ PIN เดิมไม่ครบ {PIN_LENGTH} หลัก ให้ออกจากระบบแล้วกด “ลืม PIN”
              </p>
            )}
          </div>
        )}
        <button type="button" onClick={onClose} disabled={busy} className={`${row} mt-3 text-slate-300`}>ปิด</button>
      </div>
    </div>
  );
}
