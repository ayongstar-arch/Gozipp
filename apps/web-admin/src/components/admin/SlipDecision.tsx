'use client';

import React, { useState } from 'react';
import { Check } from 'lucide-react';
import { adminFetch } from '@/lib/adminApi';
import { baht, plainRef, warningsOf, type SlipPayment } from './slipReview';

type Mode = 'approve' | 'newSlip' | 'reject' | 'refund';
const REASONS: Record<'newSlip' | 'reject', string[]> = {
  newSlip: ['ภาพไม่ชัด กรุณาแนบใหม่', 'เห็นสลิปไม่ครบทั้งใบ', 'แนบผิดรูป'],
  reject: ['ไม่พบเงินเข้าบัญชี', 'ยอดเงินไม่ตรงกับแพ็กเกจ', 'โอนเข้าบัญชีอื่น', 'สลิปนี้เคยใช้แล้ว'],
};
const field = 'h-12 w-full rounded-xl border border-white/15 bg-slate-950 px-3 text-base text-white outline-none focus:border-emerald-400 lg:text-sm';

function Tick({ checked, onChange, children }: { checked: boolean; onChange: (on: boolean) => void; children: React.ReactNode }) {
  return (
    <label className={`flex min-h-[48px] cursor-pointer items-center gap-3 rounded-xl border px-3 py-2 text-sm text-white ${checked ? 'border-emerald-400/60 bg-emerald-500/10' : 'border-white/15 bg-white/[0.03]'}`}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="h-5 w-5 shrink-0 accent-emerald-500" />
      <span>{children}</span>
    </label>
  );
}

/** Approve, ask again, reject or record a refund. Mounted afresh for every payment, so nothing ticked carries over. */
export default function SlipDecision({ payment: p, onDone }: { payment: SlipPayment; onDone: (message: string) => void }) {
  const scanned = p.slipQr?.transRef ?? '';
  const [mode, setMode] = useState<Mode>(p.status === 'CONFIRMED' ? 'refund' : 'approve');
  const [bankRef, setBankRef] = useState(p.status === 'CONFIRMED' ? '' : scanned);
  const [moneySeen, setMoneySeen] = useState(false);
  const [warned, setWarned] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pending = p.status === 'PENDING';
  const choices: [Mode, string][] = pending
    ? [['approve', 'อนุมัติ'], ...(p.slipStatus === 'SUBMITTED' ? [['newSlip', 'ขอสลิปใหม่'] as [Mode, string]] : []), ['reject', 'ปฏิเสธ']]
    : p.status === 'FAILED' ? [['approve', 'อนุมัติย้อนหลัง']] : p.status === 'CONFIRMED' ? [['refund', 'บันทึกคืนเงิน']] : [];
  if (!choices.length) return null;

  const warnings = warningsOf(p);
  const needsRef = mode === 'approve' || mode === 'refund';
  const needsReason = mode !== 'approve';
  const ref = plainRef(bankRef);
  const mismatch = mode === 'approve' && !!scanned && ref !== scanned;
  const ready = (!needsRef || (ref.length >= 10 && moneySeen)) && (!needsReason || reason.trim().length >= 3) && (mode !== 'approve' || !warnings || warned);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    const [path, body] =
      mode === 'approve' ? ['approve', { bankRef, moneyReceived: true }]
      : mode === 'refund' ? ['refund', { bankRef, reason }]
      : ['reject', { reason, final: mode === 'reject' }];
    try {
      const res = await adminFetch<{ message?: string }>(`/api/v1/admin/bank-transfer/payments/${encodeURIComponent(p.paymentRef)}/${path}`, { method: 'POST', body: JSON.stringify(body) });
      onDone(res?.message || 'บันทึกแล้ว');
    } catch (err: any) {
      setError(err?.message || 'ทำรายการไม่สำเร็จ กรุณาลองใหม่');
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-3" aria-label="ผลการตรวจสอบ">
      {choices.length > 1 && (
        <div className="grid auto-cols-fr grid-flow-col gap-1 rounded-xl bg-white/5 p-1" role="group" aria-label="เลือกผลการตรวจ">
          {choices.map(([key, text]) => (
            <button key={key} type="button" aria-pressed={mode === key} onClick={() => { setMode(key); setReason(''); setError(null); }}
              className={`min-h-[44px] rounded-lg px-2 text-sm font-bold ${mode === key ? 'bg-white text-slate-950' : 'text-slate-200 hover:bg-white/5'}`}>{text}</button>
          ))}
        </div>
      )}

      {needsRef && (
        <>
          <label className="block space-y-1.5">
            <span className="text-sm text-slate-200">{mode === 'refund' ? 'เลขอ้างอิงการโอนคืน' : 'เลขอ้างอิงการโอน (ตัวเต็ม)'}</span>
            <input required autoComplete="off" maxLength={60} value={bankRef} onChange={(e) => setBankRef(e.target.value)} className={`${field} font-mono`} />
            {mode === 'approve' && scanned && (
              <span className={`block text-xs ${mismatch ? 'text-amber-300' : 'text-slate-300'}`}>{mismatch ? 'เลขนี้ไม่ตรงกับ QR บนสลิป กรุณาตรวจอีกครั้ง' : 'เติมจาก QR บนสลิปให้แล้ว'}</span>
            )}
          </label>
          <Tick checked={moneySeen} onChange={setMoneySeen}>
            {mode === 'refund' ? <>โอนเงิน <b>{baht(p.amountBaht)}</b> คืนลูกค้าจากแอปธนาคารแล้ว</>
              : <>เปิดแอปธนาคารแล้ว เห็นเงิน <b>{baht(p.amountBaht)}</b> เข้าบัญชีจริง</>}
          </Tick>
          {mode === 'approve' && warnings > 0 && <Tick checked={warned} onChange={setWarned}>ตรวจคำเตือน {warnings} ข้อแล้ว ยืนยันว่าเป็นการโอนของรายการนี้</Tick>}
        </>
      )}

      {needsReason && (
        <div className="space-y-2">
          {(mode === 'newSlip' || mode === 'reject') && (
            <div className="flex flex-wrap gap-2" role="group" aria-label="เหตุผลที่ใช้บ่อย">
              {REASONS[mode].map((r) => (
                <button key={r} type="button" aria-pressed={reason === r} onClick={() => setReason(r)}
                  className={`min-h-[44px] rounded-xl border px-3 text-sm ${reason === r ? 'border-white bg-white text-slate-950' : 'border-white/15 text-slate-100 hover:bg-white/5'}`}>{r}</button>
              ))}
            </div>
          )}
          <label className="block space-y-1.5">
            <span className="text-sm text-slate-200">{mode === 'refund' ? 'เหตุผลที่คืนเงิน' : 'เหตุผล (ผู้โดยสารจะเห็นข้อความนี้)'}</span>
            <input required maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} className={field} />
          </label>
        </div>
      )}

      {error && <p role="alert" className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-200">{error}</p>}
      <button type="submit" disabled={busy || !ready}
        className={`flex min-h-[52px] w-full items-center justify-center gap-2 rounded-xl text-base font-bold disabled:cursor-not-allowed disabled:bg-white/10 disabled:text-slate-400 ${mode === 'approve' ? 'bg-emerald-500 text-slate-950' : mode === 'newSlip' ? 'bg-white text-slate-950' : 'bg-rose-600 text-white'}`}>
        {mode === 'approve' && !busy && <Check className="h-5 w-5" />}
        {busy ? 'กำลังบันทึก...'
          : mode === 'approve' ? `อนุมัติ เพิ่ม ${p.passDays} วัน`
          : mode === 'newSlip' ? 'แจ้งให้แนบสลิปใหม่'
          : mode === 'reject' ? 'ปฏิเสธและปิดรายการ'
          : `บันทึกคืนเงิน และหัก ${p.passDays} วัน`}
      </button>
    </form>
  );
}
