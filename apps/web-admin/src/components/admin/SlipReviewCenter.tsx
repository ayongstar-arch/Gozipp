'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Inbox, RefreshCw } from 'lucide-react';
import { adminFetch } from '@/lib/adminApi';
import { useAdminStore } from '@/stores/adminStore';
import SlipDetail from './SlipDetail';
import { baht, isWaiting, waited, warningsOf, when, type SlipPayment, type SlipSummary } from './slipReview';

type Tab = 'waiting' | 'open' | 'done';
const TABS: [Tab, string][] = [['waiting', 'รอตรวจ'], ['open', 'รอผู้โดยสาร'], ['done', 'ตรวจแล้ว']];
const EMPTY: Record<Tab, string> = { waiting: 'ตรวจครบแล้ว ไม่มีสลิปรอ', open: 'ไม่มีรายการที่รอผู้โดยสาร', done: 'ยังไม่มีรายการที่ตรวจแล้ว' };
const REFRESH_MS = 20000;

function state(p: SlipPayment): [string, string] {
  if (p.status === 'CONFIRMED') return ['อนุมัติแล้ว', 'text-emerald-300'];
  if (p.status === 'REFUNDED') return ['คืนเงินแล้ว', 'text-sky-300'];
  if (p.status === 'FAILED') return ['ปฏิเสธแล้ว', 'text-rose-300'];
  if (p.slipStatus === 'REJECTED') return ['รอสลิปใหม่', 'text-slate-200'];
  if (!p.slipStatus) return ['ยังไม่แนบสลิป', 'text-slate-200'];
  const n = warningsOf(p);
  return n ? [`ควรดูละเอียด ${n} ข้อ`, 'text-amber-300'] : ['พร้อมตรวจ', 'text-emerald-300'];
}

/** Every package order beside the slip sent for it. Decide one and the next opens by itself. */
export default function SlipReviewCenter() {
  const setSlipsWaiting = useAdminStore((s) => s.setSlipsWaiting);
  const allowed = useAdminStore((s) => s.hasPermission('review_payments'));
  const [tab, setTab] = useState<Tab>('waiting');
  const [rows, setRows] = useState<SlipPayment[] | null>(null);
  const [summary, setSummary] = useState<SlipSummary | null>(null);
  const [picked, setPicked] = useState<string | null>(null); // on a phone, null shows the list
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const asked = useRef(0);
  const top = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    const turn = ++asked.current;
    try {
      const [s, list] = await Promise.all([
        adminFetch<SlipSummary>('/api/v1/admin/bank-transfer/summary'),
        adminFetch<{ payments: SlipPayment[] }>(`/api/v1/admin/bank-transfer/payments?view=${tab === 'done' ? 'done' : 'review'}`),
      ]);
      if (turn !== asked.current) return; // an older answer must not replace a newer one
      setSummary(s);
      setSlipsWaiting(s.waiting);
      setRows(tab === 'done' ? list.payments : list.payments.filter((p) => isWaiting(p) === (tab === 'waiting')));
      setError(null);
    } catch (e: any) {
      if (turn === asked.current) setError(e?.message || 'โหลดรายการไม่สำเร็จ');
    }
  }, [tab, setSlipsWaiting]);

  useEffect(() => {
    if (!allowed) return;
    setRows(null);
    void load();
    const timer = setInterval(() => { if (!document.hidden) void load(); }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [allowed, load]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(timer);
  }, [notice]);

  const current = rows?.find((p) => p.paymentRef === picked) ?? rows?.[0] ?? null;
  // Somebody else decided the payment that was open: say so, because the page moves to another one.
  const shown = useRef<string | null>(null);
  useEffect(() => {
    const before = shown.current;
    shown.current = current?.paymentRef ?? null;
    if (before && rows && before !== shown.current && !rows.some((p) => p.paymentRef === before)) {
      setNotice((n) => n ?? 'รายการที่เปิดอยู่มีเจ้าหน้าที่คนอื่นตรวจแล้ว');
      setPicked((ref) => (ref === before ? null : ref));
    }
  }, [rows, current]);
  const pick = (ref: string | null) => { setPicked(ref); top.current?.scrollIntoView({ block: 'start' }); };

  // Arrow keys walk through the queue. Approving has no shortcut on purpose.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!rows?.length || !current || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
      if ((e.target as HTMLElement).closest('input, textarea, select, [tabindex="0"]')) return;
      const next = rows[rows.indexOf(current) + (e.key === 'ArrowDown' ? 1 : -1)];
      if (next) { e.preventDefault(); setPicked(next.paymentRef); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [rows, current]);

  if (!allowed) return <p className="p-6 text-sm text-slate-300">เฉพาะ SUPER_ADMIN และ FINANCE เท่านั้นที่ตรวจสลิปได้</p>;

  const done = (ref: string, message: string) => {
    setNotice(message);
    const i = rows?.findIndex((p) => p.paymentRef === ref) ?? -1;
    const rest = rows?.filter((p) => p.paymentRef !== ref) ?? [];
    if (tab !== 'done') {
      setRows(rest);
      pick(picked ? (rest[i] ?? rest[0])?.paymentRef ?? null : null);
    }
    void load();
  };

  return (
    <div ref={top} className="mx-auto max-w-[1500px] space-y-3 p-4 text-sm lg:px-6 lg:py-3">
      <header className={`flex-wrap items-center justify-between gap-4 ${picked ? 'hidden lg:flex' : 'flex'}`}>
        <div>
          <h2 className="sr-only">ตรวจสลิปและอนุมัติแพ็กเกจ</h2>
          {summary && (
            <p className="text-base text-slate-300">
              รอตรวจ <b className="text-white">{summary.waiting}</b>{summary.oldestAt ? ` · รอนานสุด ${waited(summary.oldestAt)}` : ''} · วันนี้อนุมัติ <b className="text-white">{summary.approvedToday}</b> รายการ {baht(summary.bahtToday, 0)}
            </p>
          )}
        </div>
        <button type="button" onClick={() => void load()} className="flex min-h-[44px] items-center gap-2 rounded-xl border border-white/15 px-4 font-bold text-white hover:bg-white/5"><RefreshCw className="h-4 w-4" /> รีเฟรช</button>
      </header>

      {summary && !summary.salesOpen && !picked && <p className="rounded-xl border border-white/15 bg-white/5 p-3 text-slate-200">ตอนนี้ปิดขายอยู่ เปิดขายและตั้งบัญชีรับเงินได้ที่เมนู “บัญชี & GOZIPP Pass” แท็บ “รายการชำระเงินซื้อ Pass”</p>}
      {error && <p role="alert" className="flex gap-2 rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-red-200"><AlertTriangle className="h-5 w-5 shrink-0" /> {error}</p>}
      <div role="status" aria-live="polite">{notice && <p className="flex items-center gap-2 rounded-xl border border-emerald-400/40 bg-emerald-500/10 p-3 font-semibold text-emerald-200"><CheckCircle2 className="h-5 w-5 shrink-0" /> {notice}</p>}</div>

      <div className="grid gap-4 lg:grid-cols-[300px_minmax(0,1fr)]">
        <aside aria-label="รายการสั่งซื้อ" className={`min-w-0 space-y-3 ${picked ? 'hidden lg:block' : ''}`}>
          <div className="grid grid-cols-3 gap-1 rounded-xl bg-white/5 p-1" role="group" aria-label="เลือกรายการ">
            {TABS.map(([key, text]) => (
              <button key={key} type="button" aria-pressed={tab === key} onClick={() => { shown.current = null; setRows(null); setTab(key); setPicked(null); }}
                className={`min-h-[44px] rounded-lg px-1 text-sm font-bold ${tab === key ? 'bg-white text-slate-950' : 'text-slate-200 hover:bg-white/5'}`}>{text}</button>
            ))}
          </div>
          {!rows ? !error && <p className="py-8 text-center text-slate-300">กำลังโหลด...</p>
            : !rows.length ? <p className="flex flex-col items-center gap-2 py-10 text-center text-slate-300"><Inbox className="h-7 w-7 text-slate-400" /> {EMPTY[tab]}</p> : (
              <ul className="space-y-2 lg:max-h-[72vh] lg:overflow-y-auto lg:pr-1">
                {rows.map((p) => {
                  const [text, color] = state(p);
                  const on = p === current;
                  return (
                    <li key={p.paymentRef}>
                      <button type="button" onClick={() => pick(p.paymentRef)} aria-current={on || undefined}
                        className={`w-full rounded-xl border p-3 text-left ${on ? 'border-white/10 bg-white/[0.03] lg:border-emerald-400/60 lg:bg-emerald-500/10' : 'border-white/10 bg-white/[0.03] hover:bg-white/[0.06]'}`}>
                        <span className="flex items-baseline justify-between gap-2"><b className="text-base tabular-nums text-white">{baht(p.amountBaht)}</b><span className="text-slate-300">{p.passDays} วัน</span></span>
                        <span className="block truncate text-slate-200">{p.passengerName}</span>
                        <span className="mt-1 flex items-baseline justify-between gap-2"><span className={`font-semibold ${color}`}>{text}</span><span className="shrink-0 text-xs text-slate-300">{tab === 'waiting' && p.slipAt ? `รอ ${waited(p.slipAt)}` : when(p.confirmedAt ?? p.slipAt ?? p.createdAt)}</span></span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
        </aside>

        <div className={`min-w-0 ${picked ? '' : 'hidden lg:block'}`}>
          {current && <SlipDetail key={`${current.paymentRef}:${current.slipAt}:${current.status}`} payment={current} onBack={() => pick(null)} onDone={(message) => done(current.paymentRef, message)} />}
        </div>
      </div>
    </div>
  );
}
