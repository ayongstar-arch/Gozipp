'use client';

import React, { useState } from 'react';
import { adminFetch } from '@/lib/adminApi';
import type { BankAccountInfo } from './BankTransferPanel';

const field = 'h-11 w-full rounded-xl border border-white/10 bg-slate-950 px-3 text-sm text-white outline-none focus:border-emerald-400';

/** Where customers' money goes. Only SUPER_ADMIN sees this form, and the server checks the role again. */
export default function BankAccountForm({ info, onSaved, onCancel }: {
  info: BankAccountInfo;
  onSaved: (info: BankAccountInfo) => void;
  onCancel: () => void;
}) {
  const now = info.account;
  const [form, setForm] = useState({
    promptpayId: now?.promptpayId ?? '', bankName: now?.bankName ?? '', accountName: now?.accountName ?? '',
    accountNo: now?.accountNo ?? '', salesOpen: now?.salesOpen ?? false,
  });
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setForm({ ...form, [k]: e.target.value });
    setChecked(false);
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onSaved(await adminFetch<BankAccountInfo>('/api/v1/admin/bank-transfer/account', { method: 'POST', body: JSON.stringify(form) }));
    } catch (err: any) {
      setError(err?.message || 'บันทึกบัญชีไม่สำเร็จ');
      setBusy(false);
    }
  };

  return (
    <form onSubmit={save} className="space-y-3 rounded-2xl border border-white/10 bg-slate-950/40 p-4 text-sm">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block space-y-1.5"><span className="text-xs font-semibold text-slate-300">พร้อมเพย์ที่ผูกกับบัญชี</span>
          <input required inputMode="numeric" autoComplete="off" maxLength={30} value={form.promptpayId} onChange={set('promptpayId')} className={field} placeholder="เบอร์มือถือ 10 หลัก" />
          <span className="block text-xs text-slate-400">แนะนำเบอร์มือถือ เพราะเลข 13 หลักจะอยู่ใน QR ที่ลูกค้าเห็น</span>
        </label>
        <label className="block space-y-1.5"><span className="text-xs font-semibold text-slate-300">ชื่อบัญชี (ตรงกับที่แอปธนาคารแสดง)</span>
          <input required minLength={2} maxLength={120} autoComplete="off" value={form.accountName} onChange={set('accountName')} className={field} />
        </label>
        <label className="block space-y-1.5"><span className="text-xs font-semibold text-slate-300">ธนาคาร</span>
          <input required minLength={2} maxLength={60} autoComplete="off" value={form.bankName} onChange={set('bankName')} className={field} />
        </label>
        <label className="block space-y-1.5"><span className="text-xs font-semibold text-slate-300">เลขบัญชี (ไม่บังคับ ลูกค้าจะเห็น)</span>
          <input inputMode="numeric" autoComplete="off" maxLength={30} value={form.accountNo} onChange={set('accountNo')} className={field} />
        </label>
      </div>
      <label className="flex min-h-[44px] cursor-pointer items-center gap-3 rounded-xl border border-white/10 px-3 text-slate-200">
        <input type="checkbox" className="h-5 w-5 accent-emerald-500" checked={form.salesOpen} onChange={(e) => setForm({ ...form, salesOpen: e.target.checked })} />
        เปิดขาย GOZIPP Pass ด้วยการโอนเข้าบัญชีนี้
      </label>
      <label className="flex min-h-[44px] cursor-pointer items-center gap-3 px-3 text-slate-200">
        <input type="checkbox" className="h-5 w-5 accent-emerald-500" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
        ตรวจเลขพร้อมเพย์และชื่อบัญชีแล้ว เงินลูกค้าจะเข้าบัญชีนี้
      </label>
      {error && <p role="alert" className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-300">{error}</p>}
      <div className="flex gap-2">
        <button type="submit" disabled={busy || !checked} className="min-h-[44px] rounded-xl bg-emerald-500 px-5 font-bold text-slate-950 disabled:opacity-50">
          {busy ? 'กำลังบันทึก...' : 'บันทึกบัญชี'}
        </button>
        <button type="button" onClick={onCancel} disabled={busy} className="min-h-[44px] rounded-xl bg-white/5 px-4 font-semibold text-slate-200">ยกเลิก</button>
      </div>
    </form>
  );
}
