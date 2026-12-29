'use client';

import React, { useEffect, useState } from 'react';
import { AlertCircle, Search, Users } from 'lucide-react';
import { adminFetch } from '@/lib/adminApi';
import { useAdminStore } from '@/stores/adminStore';

type Status = 'WAITING' | 'UNPROVEN' | 'REVIEW' | 'REWARDED' | 'REJECTED';
type InviterType = 'PASSENGER' | 'DRIVER';
const DECIDERS = ['ADMIN', 'FINANCE', 'SUPER_ADMIN'];
interface Report {
  summary: { invited: number; inviters: number; rewarded: number; waiting: number; unproven: number; review: number; days: number; points: number };
  topInviters: { id: string; type: InviterType; name: string | null; code: string | null; invited: number; rewarded: number; days: number; points: number }[];
  total: number;
  page: number;
  pageSize: number;
  items: {
    id: string;
    friend: { name: string | null; phone: string | null };
    inviter: { id: string | null; type: InviterType; plate: string | null; name: string | null; phone: string | null; code: string | null };
    status: Status;
    joinedAt: string;
    rewardedAt: string | null;
    days: number;
    points: number;
  }[];
}

const STATUS: Record<Status, { label: string; cls: string }> = {
  WAITING: { label: 'รอนั่งเที่ยวแรก', cls: 'bg-slate-500/15 text-slate-300' },
  UNPROVEN: { label: 'นั่งแล้ว GPS ไม่ยืนยัน', cls: 'bg-amber-500/15 text-amber-300' },
  REVIEW: { label: 'รอตรวจ', cls: 'bg-sky-500/15 text-sky-300' },
  REWARDED: { label: 'ผ่านเงื่อนไขแล้ว', cls: 'bg-emerald-500/15 text-emerald-300' },
  REJECTED: { label: 'ไม่จ่าย', cls: 'bg-rose-500/15 text-rose-300' },
};
const date = (d: string | null) =>
  d ? new Date(d).toLocaleDateString('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', year: '2-digit' }) : '–';
const reward = (r: { days: number; points: number }) =>
  [r.days > 0 && `${r.days.toLocaleString()} วัน`, r.points > 0 && `${r.points.toLocaleString()} แต้ม`].filter(Boolean).join(' + ') || '–';

/** Who invited whom, how far each friend got, and what was paid for it. */
export default function ReferralReportPanel() {
  const [report, setReport] = useState<Report | null>(null);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<'' | Status>('');
  const [inviterType, setInviterType] = useState<'' | InviterType>('');
  const [page, setPage] = useState(1);
  const [deciding, setDeciding] = useState<{ id: string; approve: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const role = useAdminStore((st) => st.currentRole || st.adminUser?.role);
  const canDecide = DECIDERS.includes(role ?? '');
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let stale = false;
    const timer = setTimeout(async () => {
      try {
        const query = new URLSearchParams({ page: String(page), ...(search.trim() && { search: search.trim() }), ...(status && { status }), ...(inviterType && { inviterType }) });
        const res = await adminFetch<Report>(`/api/v1/admin/referrals?${query}`);
        if (stale) return;
        setReport(res);
        setError(null);
      } catch (e: any) {
        if (!stale) setError(e?.message || 'โหลดข้อมูลชวนเพื่อนไม่สำเร็จ');
      }
    }, search ? 400 : 0);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [search, status, inviterType, page, retry]);

  const decide = async () => {
    if (!deciding) return;
    setBusy(true);
    try {
      await adminFetch(`/api/v1/admin/referrals/${deciding.id}/decision`, { method: 'POST', body: JSON.stringify({ decision: deciding.approve ? 'PAY' : 'REFUSE' }) });
      setDeciding(null);
      setRetry((n) => n + 1);
    } catch (e: any) {
      setError(e?.message || 'บันทึกผลตรวจไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const s = report?.summary;
  const pages = report ? Math.max(1, Math.ceil(report.total / report.pageSize)) : 1;
  const stats = s && [
    ['เพื่อนที่ถูกชวน', s.invited.toLocaleString(), `จากผู้ชวน ${s.inviters.toLocaleString()} คน`],
    ['ผ่านเงื่อนไขแล้ว', s.rewarded.toLocaleString(), 'นั่งเที่ยวแรกจริง'],
    ['รอนั่งเที่ยวแรก', s.waiting.toLocaleString(), s.unproven > 0 ? `GPS ไม่ยืนยันอีก ${s.unproven.toLocaleString()} คน` : 'ยังไม่จ่ายรางวัล'],
    ['รางวัลที่จ่ายแล้ว', `${s.days.toLocaleString()} วัน`, `${s.points.toLocaleString()} แต้ม`],
  ];

  return (
    <section aria-labelledby="referral-report-title" className="admin-glass rounded-2xl p-4 sm:p-6 space-y-4 text-xs xl:col-span-3">
      <h3 id="referral-report-title" className="text-sm font-bold text-white flex items-center gap-2">
        <Users className="w-4 h-4 text-emerald-400" aria-hidden="true" />
        <span>ใครชวนใคร และรางวัลที่จ่าย</span>
      </h3>

      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-rose-200">
          <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span className="flex-1">{error}</span>
          <button type="button" onClick={() => setRetry((n) => n + 1)} className="min-h-[38px] rounded-lg border border-white/15 px-3 font-bold text-white">
            ลองใหม่
          </button>
        </div>
      )}

      {stats && (
        <dl className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {stats.map(([label, value, note]) => (
            <div key={label} className="rounded-xl border border-white/10 bg-slate-950/50 p-3">
              <dt className="text-slate-400">{label}</dt>
              <dd className="mt-1 text-xl font-bold tabular-nums text-white">{value}</dd>
              <dd className="text-slate-400 tabular-nums">{note}</dd>
            </div>
          ))}
        </dl>
      )}

      {report && report.topInviters.length > 0 && (
        <div>
          <h4 className="mb-2 font-semibold text-slate-300">ผู้ชวนสูงสุด (กดเพื่อดูเพื่อนที่ชวน)</h4>
          <div className="flex flex-wrap gap-2">
            {report.topInviters.map((i) => (
              <button
                key={i.id}
                type="button"
                disabled={!i.code}
                onClick={() => { setSearch(i.code!); setStatus(''); setInviterType(''); setPage(1); }}
                className="min-h-[42px] rounded-xl border border-white/10 bg-slate-950 px-3 py-2 text-left hover:border-emerald-500/50"
              >
                <span className="font-bold text-white">{i.type === 'DRIVER' ? 'คนขับ ' : ''}{i.name || 'ไม่มีชื่อ'}</span>
                <span className="ml-2 text-slate-400 tabular-nums">ผ่าน {i.rewarded}/{i.invited} คน • {reward(i)}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {!!s?.review && (
        <button type="button" onClick={() => { setStatus('REVIEW'); setSearch(''); setInviterType(''); setPage(1); }} className="min-h-[42px] w-full rounded-xl border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-left text-sky-200">
          <strong>รอตรวจ {s.review.toLocaleString()} รายการ</strong> เที่ยวแรกคนขับที่ชวนเป็นคนขับเอง กดเพื่อดู
        </button>
      )}

      <div className="flex flex-col sm:flex-row gap-2">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" aria-hidden="true" />
          <input
            type="search"
            aria-label="ค้นหาผู้ชวนหรือเพื่อน"
            placeholder="ชื่อ เบอร์โทร หรือรหัสแนะนำ"
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(1); }}
            className="h-11 w-full rounded-xl border border-white/10 bg-slate-950 pl-9 pr-3 text-sm text-white placeholder:text-slate-500 outline-none focus:border-emerald-500"
          />
        </div>
        <select
          aria-label="ประเภทผู้ชวน"
          value={inviterType}
          onChange={(e) => { setInviterType(e.target.value as '' | InviterType); setPage(1); }}
          className="h-11 rounded-xl border border-white/10 bg-slate-950 px-3 text-sm text-white outline-none focus:border-emerald-500"
        >
          <option value="">ผู้ชวนทั้งหมด</option>
          <option value="PASSENGER">ผู้โดยสาร</option>
          <option value="DRIVER">คนขับ</option>
        </select>
        <select
          aria-label="สถานะ"
          value={status}
          onChange={(e) => { setStatus(e.target.value as '' | Status); setPage(1); }}
          className="h-11 rounded-xl border border-white/10 bg-slate-950 px-3 text-sm text-white outline-none focus:border-emerald-500"
        >
          <option value="">ทุกสถานะ</option>
          {(Object.keys(STATUS) as Status[]).map((k) => <option key={k} value={k}>{STATUS[k].label}</option>)}
        </select>
      </div>

      {!report ? (
        !error && <p role="status" className="py-8 text-center text-slate-400">กำลังโหลด...</p>
      ) : report.items.length === 0 ? (
        <p className="py-8 text-center text-slate-400">{search || status || inviterType ? 'ไม่พบรายการที่ตรงกัน' : 'ยังไม่มีใครสมัครด้วยรหัสแนะนำ'}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead className="text-xs text-slate-400">
              <tr>
                {['ผู้ชวน', 'เพื่อนที่สมัคร', 'วันที่สมัคร', 'สถานะ', 'รางวัลที่จ่าย'].map((h) => <th key={h} scope="col" className="py-2 pr-4 font-semibold">{h}</th>)}
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {report.items.map((r) => (
                <tr key={r.id}>
                  <td className="py-3 pr-4">
                    <div className="font-semibold text-white">{r.inviter.name || (r.inviter.id ? 'ไม่มีชื่อ' : 'บัญชีถูกลบแล้ว')}
                      {r.inviter.type === 'DRIVER' && <span className="ml-2 rounded-full bg-sky-500/15 px-2 py-0.5 text-xs text-sky-300">คนขับ</span>}
                    </div>
                    <div className="text-xs text-slate-400 tabular-nums">{[r.inviter.code, r.inviter.plate, r.inviter.phone].filter(Boolean).join(' • ')}</div>
                  </td>
                  <td className="py-3 pr-4">
                    <div className="text-slate-200">{r.friend.name || 'ไม่มีชื่อ'}</div>
                    <div className="text-xs text-slate-400 tabular-nums">{r.friend.phone}</div>
                  </td>
                  <td className="py-3 pr-4 whitespace-nowrap text-slate-300 tabular-nums">{date(r.joinedAt)}</td>
                  <td className="py-3 pr-4 whitespace-nowrap">
                    <span className={`inline-block rounded-full px-2.5 py-1 text-xs font-semibold ${STATUS[r.status].cls}`}>{STATUS[r.status].label}</span>
                  </td>
                  <td className="py-3 whitespace-nowrap">
                    <div className="font-semibold text-emerald-300 tabular-nums">{reward(r)}</div>
                    {r.rewardedAt && <div className="text-xs text-slate-400 tabular-nums">{date(r.rewardedAt)}</div>}
                    {r.status === 'REVIEW' && canDecide && (
                      deciding?.id === r.id ? (
                        <div className="mt-1 flex items-center gap-2">
                          <button type="button" disabled={busy} onClick={() => void decide()} className={`min-h-[42px] rounded-xl px-3 font-bold disabled:opacity-50 ${deciding.approve ? 'bg-emerald-500 text-slate-950' : 'bg-rose-500 text-white'}`}>
                            {busy ? 'กำลังบันทึก...' : deciding.approve ? 'ยืนยันจ่ายแต้ม' : 'ยืนยันไม่จ่าย'}
                          </button>
                          <button type="button" disabled={busy} onClick={() => setDeciding(null)} className="min-h-[42px] rounded-xl px-3 text-slate-300">ยกเลิก</button>
                        </div>
                      ) : (
                        <div className="mt-1 flex items-center gap-2">
                          <button type="button" onClick={() => setDeciding({ id: r.id, approve: true })} className="min-h-[42px] rounded-xl border border-emerald-500/40 px-3 font-bold text-emerald-300">จ่ายแต้ม</button>
                          <button type="button" onClick={() => setDeciding({ id: r.id, approve: false })} className="min-h-[42px] rounded-xl border border-white/10 px-3 font-bold text-slate-300">ไม่จ่าย</button>
                        </div>
                      )
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {report && pages > 1 && (
        <div className="flex items-center justify-between gap-3 text-slate-300">
          <span className="tabular-nums">หน้า {page} / {pages} ({report.total.toLocaleString()} รายการ)</span>
          <div className="flex gap-2">
            <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)} className="min-h-[42px] rounded-xl border border-white/10 px-4 font-bold disabled:opacity-40">ก่อนหน้า</button>
            <button type="button" disabled={page >= pages} onClick={() => setPage(page + 1)} className="min-h-[42px] rounded-xl border border-white/10 px-4 font-bold disabled:opacity-40">ถัดไป</button>
          </div>
        </div>
      )}
    </section>
  );
}
