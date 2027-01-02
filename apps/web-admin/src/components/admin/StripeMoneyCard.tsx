'use client';

import React, { useEffect, useState } from 'react';
import { AlertCircle, ExternalLink, Landmark, RefreshCw } from 'lucide-react';
import { adminFetch } from '@/lib/adminApi';
import { useAdminStore } from '@/stores/adminStore';

const VIEWERS = ['FINANCE', 'SUPER_ADMIN'];
const BANK_SETTINGS_URL = 'https://dashboard.stripe.com/settings/payouts';

interface Payout {
  id: string;
  amountBaht: number;
  status: string;
  arrivalDate: string;
  bankName: string | null;
  bankLast4: string | null;
  failureMessage: string | null;
}

interface StripeMoney {
  connected: boolean;
  testMode?: boolean;
  availableBaht?: number;
  pendingBaht?: number;
  payouts?: Payout[];
}

const STATUS: Record<string, [label: string, color: string]> = {
  pending: ['รอโอน', 'text-amber-300'],
  in_transit: ['กำลังโอน', 'text-sky-300'],
  paid: ['โอนแล้ว', 'text-emerald-300'],
  failed: ['โอนไม่สำเร็จ', 'text-rose-300'],
  canceled: ['ยกเลิก', 'text-slate-300'],
};

const baht = (n = 0) => `฿${n.toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const day = (iso: string) => new Date(iso).toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: '2-digit', timeZone: 'Asia/Bangkok' });

/** Read-only Stripe balance and payouts. The bank account is changed in Stripe itself, behind its own 2FA. */
export default function StripeMoneyCard({ refreshKey = 0 }: { refreshKey?: number }) {
  const role = useAdminStore((s) => s.currentRole || s.adminUser?.role);
  const allowed = VIEWERS.includes(role ?? '');
  const [data, setData] = useState<StripeMoney | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!allowed) return;
    let active = true;
    setLoading(true);
    adminFetch<StripeMoney>('/api/v1/admin/finance/stripe')
      .then((res) => {
        if (!active) return;
        setData(res);
        setError(null);
      })
      .catch((e: any) => {
        if (!active) return;
        setData(null); // never leave an old balance next to an error
        setError(e?.message || 'โหลดยอดจาก Stripe ไม่สำเร็จ');
      })
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [allowed, refreshKey, reload]);

  if (!allowed) return null;

  return (
    <section aria-label="เงินใน Stripe" className="admin-glass rounded-2xl p-4 sm:p-5 space-y-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-base font-bold text-white flex items-center gap-2">
          <Landmark className="w-4 h-4 text-emerald-400" />
          <span>เงินใน Stripe</span>
          {data?.testMode && <span className="rounded-lg bg-amber-500/20 px-2 py-0.5 text-[11px] text-amber-300">โหมดทดสอบ ไม่ใช่เงินจริง</span>}
        </h3>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setReload((n) => n + 1)}
            disabled={loading}
            className="min-h-11 px-3 rounded-xl border border-white/10 text-slate-200 font-semibold flex items-center gap-1.5 hover:border-white/25 disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{loading ? 'กำลังโหลด' : 'โหลดใหม่'}</span>
          </button>
          <a
            href={BANK_SETTINGS_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="min-h-11 px-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold flex items-center gap-1.5"
          >
            <span>จัดการบัญชีธนาคารใน Stripe</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </div>
      </div>

      {error && (
        <p role="alert" className="flex items-start gap-2 text-rose-300">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </p>
      )}

      {data && !data.connected && <p className="text-slate-300">ยังไม่ได้เชื่อมต่อ Stripe บนเซิร์ฟเวอร์นี้ ยอดเงินจะแสดงหลังใส่คีย์ Stripe แล้ว</p>}

      {data?.connected && (
        <>
          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="rounded-xl border border-white/10 p-3">
              <dt className="text-slate-300">พร้อมโอนเข้าธนาคาร</dt>
              <dd className="mt-1 text-xl font-bold tabular-nums text-emerald-400">{baht(data.availableBaht)}</dd>
            </div>
            <div className="rounded-xl border border-white/10 p-3">
              <dt className="text-slate-300">รอครบกำหนด</dt>
              <dd className="mt-1 text-xl font-bold tabular-nums text-amber-300">{baht(data.pendingBaht)}</dd>
            </div>
          </dl>

          <div>
            <h4 className="font-bold text-slate-200">เงินโอนเข้าธนาคาร 10 รายการล่าสุด</h4>
            {!data.payouts?.length ? (
              <p className="mt-2 text-slate-400">ยังไม่มีรายการโอน</p>
            ) : (
              <ul className="mt-2 divide-y divide-white/10">
                {data.payouts.map((p) => {
                  const [label, color] = STATUS[p.status] ?? [p.status, 'text-slate-300'];
                  return (
                    <li key={p.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2.5">
                      <div className="min-w-0">
                        <div className="text-slate-200">{p.status === 'paid' ? 'ถึงบัญชี' : 'กำหนดถึง'} {day(p.arrivalDate)}</div>
                        {p.bankLast4 && <div className="text-slate-400">{p.bankName || 'บัญชีธนาคาร'} ลงท้าย {p.bankLast4}</div>}
                        {p.failureMessage && <div className="text-rose-300">{p.failureMessage}</div>}
                      </div>
                      <div className="text-right">
                        <div className="font-bold tabular-nums text-white">{baht(p.amountBaht)}</div>
                        <div className={`font-semibold ${color}`}>{label}</div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </>
      )}
    </section>
  );
}
