'use client';

import React, { useEffect, useState } from 'react';
import { ImageOff, ZoomIn, ZoomOut } from 'lucide-react';
import { adminFetch } from '@/lib/adminApi';

const STEPS = [100, 160, 240, 340];

/** The slip itself. It is fetched with the staff member's session and never has an address of its own. */
export default function SlipImage({ paymentRef, attached }: { paymentRef: string; attached: boolean }) {
  const [src, setSrc] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState(0);

  useEffect(() => {
    if (!attached) return;
    let alive = true;
    adminFetch<{ dataUrl: string }>(`/api/v1/admin/bank-transfer/payments/${encodeURIComponent(paymentRef)}/slip`)
      .then((r) => alive && setSrc(r.dataUrl))
      .catch((e: any) => alive && setError(e?.message || 'เปิดสลิปไม่สำเร็จ'));
    return () => { alive = false; };
  }, [paymentRef, attached]);

  if (!src) {
    return (
      <div className="flex h-64 flex-col items-center justify-center gap-2 rounded-2xl border border-white/10 bg-slate-900 p-4 text-center text-sm text-slate-300 lg:h-[calc(100dvh-230px)]">
        {attached && !error ? 'กำลังเปิดสลิป...' : <><ImageOff className="h-6 w-6 text-slate-400" />{error || 'ผู้โดยสารยังไม่ได้แนบสลิป'}</>}
      </div>
    );
  }
  const zoom = (by: number) => setStep((s) => Math.min(STEPS.length - 1, Math.max(0, s + by)));
  const button = 'flex h-11 w-11 items-center justify-center rounded-xl bg-white/5 text-white hover:bg-white/10 disabled:opacity-40';
  return (
    <div className="overflow-hidden rounded-2xl border border-white/10 bg-slate-900">
      <div className="h-[52vh] overflow-auto overscroll-contain lg:h-[calc(100dvh-230px)]" tabIndex={0} aria-label="ภาพสลิป เลื่อนดูได้">
        <img src={src} alt="สลิปที่ผู้โดยสารแนบ" onClick={() => setStep((s) => (s ? 0 : 2))}
          className={step ? 'max-w-none cursor-zoom-out' : 'h-full w-full cursor-zoom-in object-contain'} style={step ? { width: `${STEPS[step]}%` } : undefined} />
      </div>
      <div className="flex items-center justify-end gap-2 border-t border-white/10 p-2">
        <button type="button" className={button} onClick={() => zoom(-1)} disabled={!step} aria-label="ย่อสลิป"><ZoomOut className="h-5 w-5" /></button>
        <button type="button" className={button} onClick={() => zoom(1)} disabled={step === STEPS.length - 1} aria-label="ขยายสลิป"><ZoomIn className="h-5 w-5" /></button>
      </div>
    </div>
  );
}
