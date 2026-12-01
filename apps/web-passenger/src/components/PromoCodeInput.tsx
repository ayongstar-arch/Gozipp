'use client';
import React, { useState } from 'react';
import { apiFetch } from '../services/api';
import { setPendingPromo, getPendingPromo } from '@/lib/pendingPromo';

/** Coupon field on the booking screen. The server re-validates the code when the ride is requested. */
export default function PromoCodeInput() {
  const [open, setOpen] = useState(!!getPendingPromo());
  const [code, setCode] = useState(getPendingPromo() || '');
  const [applied, setApplied] = useState<{ code: string; points: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const apply = async () => {
    const c = code.trim().toUpperCase();
    if (!c) return;
    setBusy(true); setError(null);
    try {
      const res = await apiFetch('/api/v1/passenger/promotions/validate', { method: 'POST', body: JSON.stringify({ code: c }) });
      setApplied({ code: c, points: Number(res?.discountPoints) || 0 });
      setPendingPromo(c);
    } catch (e: any) {
      setApplied(null); setPendingPromo(null);
      setError(e.message || 'ใช้โค้ดนี้ไม่ได้');
    } finally { setBusy(false); }
  };

  const remove = () => { setApplied(null); setCode(''); setPendingPromo(null); setError(null); };

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="mb-2 text-sm font-semibold text-emerald-700 underline underline-offset-2">
        มีโค้ดส่วนลด?
      </button>
    );
  }
  return (
    <div className="mb-2 rounded-2xl border border-slate-200 bg-white p-3">
      {applied ? (
        <div className="flex items-center justify-between text-sm">
          <span>โค้ด <b>{applied.code}</b> ลดค่าบริการ {applied.points} แต้ม</span>
          <button type="button" onClick={remove} className="font-semibold text-red-500">ลบ</button>
        </div>
      ) : (
        <div className="flex gap-2">
          <input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={40} placeholder="กรอกโค้ดส่วนลด"
            className="min-w-0 flex-1 rounded-xl border border-slate-200 px-3 py-2 text-sm" aria-label="โค้ดส่วนลด" />
          <button type="button" disabled={busy || !code.trim()} onClick={apply} className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-bold text-white disabled:opacity-40">ใช้โค้ด</button>
        </div>
      )}
      {error && <p className="mt-2 text-xs text-red-500">{error}</p>}
    </div>
  );
}
