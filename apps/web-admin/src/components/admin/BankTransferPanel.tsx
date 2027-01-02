'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, Landmark } from 'lucide-react';
import { adminFetch } from '@/lib/adminApi';
import { useAdminStore } from '@/stores/adminStore';
import BankAccountForm from './BankAccountForm';

interface BankAccount {
  promptpayId: string;
  bankName: string;
  accountName: string;
  accountNo: string | null;
  salesOpen: boolean;
  savedBy: string;
  savedAt: string;
}
export interface BankAccountInfo {
  account: BankAccount | null;
  history: BankAccount[];
  gateway: 'STRIPE' | 'OMISE' | null;
}
const time = (iso: string) => new Date(iso).toLocaleString('th-TH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Bangkok' });

/** GOZIPP's own receiving account and the switch that opens sales. Slips are checked in SlipReviewCenter. */
export default function BankTransferPanel({ refreshKey = 0, onChanged }: { refreshKey?: number; onChanged?: (message: string) => void }) {
  const role = useAdminStore((s) => s.currentRole || s.adminUser?.role) ?? '';
  const owner = role === 'SUPER_ADMIN';
  const allowed = owner || role === 'FINANCE';
  const [info, setInfo] = useState<BankAccountInfo | null>(null);
  const [editing, setEditing] = useState(false);
  const { setActiveSection, slipsWaiting } = useAdminStore();
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setInfo(await adminFetch<BankAccountInfo>('/api/v1/admin/bank-transfer/account'));
      setError(null);
    } catch (e: any) {
      setError(e?.message || 'โหลดบัญชีรับเงินไม่สำเร็จ');
    }
  }, []);

  useEffect(() => {
    if (allowed) void load();
  }, [allowed, load, refreshKey]);

  if (!allowed) return null;
  const account = info?.account;

  return (
    <section aria-label="โอนเข้าบัญชี GOZIPP" className="admin-glass space-y-4 rounded-2xl p-4 text-sm sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="flex items-center gap-2 text-base font-bold text-white">
          <Landmark className="h-5 w-5 text-emerald-400" /> โอนเข้าบัญชี GOZIPP
          {info && (
            <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${account?.salesOpen ? 'bg-emerald-500/15 text-emerald-300' : 'bg-white/10 text-slate-200'}`}>
              {account?.salesOpen ? 'เปิดขาย' : 'ปิดขาย'}
            </span>
          )}
        </h3>
        {owner && info && !editing && (
          <button type="button" onClick={() => setEditing(true)} className="min-h-[44px] rounded-xl border border-white/15 px-4 text-xs font-bold text-white hover:bg-white/5">
            {account ? 'แก้ไขบัญชีรับเงิน' : 'ตั้งบัญชีรับเงิน'}
          </button>
        )}
      </div>

      {error && <p role="alert" className="flex gap-2 rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-300"><AlertCircle className="h-4 w-4 shrink-0" /> {error}</p>}
      {info?.gateway && <p className="rounded-xl border border-amber-400/30 bg-amber-400/10 p-3 text-xs text-amber-200">ตอนนี้ระบบรับเงินผ่าน {info.gateway} อยู่ รายการซื้อใหม่จะไม่เข้าบัญชีนี้</p>}

      {editing && info ? (
        <BankAccountForm info={info} onCancel={() => setEditing(false)} onSaved={(next) => {
          setInfo(next);
          setEditing(false);
          onChanged?.('บันทึกบัญชีรับเงินแล้ว');
        }} />
      ) : account ? (
        <div className="space-y-1 text-slate-300">
          <p><b className="text-white">{account.accountName}</b> · {account.bankName}{account.accountNo ? ` · ${account.accountNo}` : ''}</p>
          <p className="text-xs">พร้อมเพย์ {account.promptpayId} · บันทึกโดย {account.savedBy} เมื่อ {time(account.savedAt)}</p>
          {!!info?.history.length && (
            <details className="text-xs">
              <summary className="cursor-pointer py-2 text-slate-300">ประวัติการเปลี่ยนบัญชี</summary>
              <ul className="space-y-1">
                {info.history.map((h) => (
                  <li key={h.savedAt}>{time(h.savedAt)} · {h.accountName} · {h.bankName} · พร้อมเพย์ {h.promptpayId} · {h.salesOpen ? 'เปิดขาย' : 'ปิดขาย'} · {h.savedBy}</li>
                ))}
              </ul>
            </details>
          )}
        </div>
      ) : info && <p className="text-slate-300">ยังไม่ได้ตั้งบัญชีรับเงิน {owner ? '' : 'กรุณาให้ SUPER_ADMIN ตั้งค่า'}</p>}

      <button type="button" onClick={() => setActiveSection('payments')} className="min-h-[44px] rounded-xl bg-emerald-500 px-4 text-sm font-bold text-slate-950">
        ไปหน้าตรวจสลิป{slipsWaiting ? ` (รอ ${slipsWaiting})` : ''}
      </button>
    </section>
  );
}
