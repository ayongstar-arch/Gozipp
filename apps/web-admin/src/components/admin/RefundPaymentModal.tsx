'use client';

import React, { useState } from 'react';
import { X } from 'lucide-react';
import { adminFetch } from '@/lib/adminApi';

export interface RefundablePayment {
  paymentRef: string;
  passengerName: string;
  passengerPhone: string;
  amountBaht: number;
  passDays?: number;
}

/** Full refund of one GOZIPP Pass purchase paid through Stripe. The server decides whether it is allowed. */
const RefundPaymentModal: React.FC<{
  payment: RefundablePayment;
  onClose: () => void;
  onDone: (message: string) => void;
}> = ({ payment, onClose, onDone }) => {
  const [email, setEmail] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await adminFetch<{ message?: string }>(
        `/api/v1/admin/finance/topups/${encodeURIComponent(payment.paymentRef)}/refund`,
        { method: 'POST', body: JSON.stringify({ email: email.trim(), reason: reason.trim() }) },
      );
      onDone(res?.message || 'ส่งคำขอคืนเงินแล้ว');
    } catch (err: any) {
      setError(err?.message || 'คืนเงินไม่สำเร็จ');
      setBusy(false);
    }
  };

  const field = 'h-11 w-full rounded-xl border border-white/10 bg-slate-950 px-3 text-sm text-white outline-none focus:border-rose-400';

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
      <form onSubmit={submit} role="dialog" aria-modal="true" aria-label="คืนเงินผ่าน Stripe"
        className="w-full max-w-md rounded-2xl border border-white/10 bg-slate-900 p-5 sm:p-6 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h4 className="text-base font-bold text-white">คืนเงินผ่าน Stripe</h4>
            <p className="text-xs font-mono text-slate-400 mt-0.5">{payment.paymentRef}</p>
          </div>
          <button type="button" onClick={onClose} disabled={busy} aria-label="ปิด"
            className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/5">
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-sm leading-relaxed text-slate-200">
          คืน <b className="text-white">฿{payment.amountBaht.toLocaleString()}</b> เต็มจำนวนให้{' '}
          <b className="text-white">{payment.passengerName || payment.passengerPhone}</b> และหักวันใช้งานสูงสุด{' '}
          <b className="text-white">{payment.passDays} วัน</b> แม้ลูกค้าใช้ไปบางส่วนแล้ว ค่าธรรมเนียม Stripe เดิมจะไม่ได้คืน
        </p>

        <div>
          <label htmlFor="refund-email" className="block text-xs font-semibold text-slate-300 mb-1.5">อีเมลของลูกค้า</label>
          <input id="refund-email" type="email" required maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} className={field} />
          <p className="mt-1 text-xs text-slate-400">Stripe จะส่งอีเมลขอเลขบัญชีรับเงินคืนไปที่นี่ กรุณาตรวจตัวสะกด</p>
        </div>
        <div>
          <label htmlFor="refund-reason" className="block text-xs font-semibold text-slate-300 mb-1.5">เหตุผล (บันทึกใน Audit Log)</label>
          <input id="refund-reason" required maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} className={field} />
        </div>

        {error && <p role="alert" className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-300">{error}</p>}

        <div className="flex items-center gap-2 pt-1">
          <button type="submit" disabled={busy || !email.trim() || !reason.trim()}
            className="flex-1 min-h-[44px] rounded-xl bg-rose-500 hover:bg-rose-400 text-white font-bold text-sm disabled:opacity-50">
            {busy ? 'กำลังคืนเงิน...' : `ยืนยันคืนเงิน ฿${payment.amountBaht.toLocaleString()}`}
          </button>
          <button type="button" onClick={onClose} disabled={busy}
            className="min-h-[44px] px-4 rounded-xl bg-white/5 hover:bg-white/10 text-slate-200 font-semibold text-sm">
            ยกเลิก
          </button>
        </div>
      </form>
    </div>
  );
};

export default RefundPaymentModal;
