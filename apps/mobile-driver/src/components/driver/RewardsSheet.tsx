'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Copy, Gift, X } from 'lucide-react';
import { API_BASE_URL } from '../../constants';
import { useAuthStore } from '../../stores/authStore';
import { askConfirm, notify } from './feedback';

interface Reward {
  id: string;
  name: string;
  description: string | null;
  points: number;
  endsOn: string | null;
  remaining: number | null;
  limitReached: boolean;
}
interface Claim {
  id: string;
  rewardName: string;
  points: number;
  status: 'PENDING' | 'DELIVERED' | 'REFUNDED';
  note: string | null;
  createdAt: string;
  hasCode: boolean;
}
interface Rewards { balance: number; rewards: Reward[]; claims: Claim[] }

const STATUS = {
  PENDING: { label: 'รอทีมงานส่ง', cls: 'text-amber-300' },
  DELIVERED: { label: 'ได้รับแล้ว', cls: 'text-emerald-300' },
  REFUNDED: { label: 'คืนแต้มแล้ว', cls: 'text-slate-300' },
};
const day = (d: string) =>
  new Date(d.length === 10 ? `${d}T12:00:00+07:00` : d).toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: '2-digit', timeZone: 'Asia/Bangkok' });

async function call<T>(path: string, body?: object): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE_URL}/api/v1/driver/rewards${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${useAuthStore.getState().token || ''}`, ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
  } catch {
    throw new Error('เชื่อมต่อไม่ได้ กรุณาตรวจสอบสัญญาณ');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(typeof data?.message === 'string' && res.status < 500 ? data.message : 'ทำรายการไม่สำเร็จ กรุณาลองใหม่');
  return data;
}

/** Drivers exchange points for the rewards an admin has opened, and read the voucher codes they received. */
export default function RewardsSheet({ onClose }: { onClose: () => void }) {
  const [data, setData] = useState<Rewards | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [codes, setCodes] = useState<Record<string, string>>({});
  // Kept until the server answers, so trying again after a lost connection cannot take the points twice.
  const [requests, setRequests] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setFailed(false);
    try {
      setData(await call<Rewards>(''));
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => void load(), [load]);

  const redeem = async (r: Reward) => {
    if (!data || busy) return;
    const ok = await askConfirm({
      title: `แลก ${r.name}?`,
      body: `ใช้ ${r.points.toLocaleString()} แต้ม เหลือ ${(data.balance - r.points).toLocaleString()} แต้ม`,
      confirmLabel: 'ยืนยันแลก',
      positive: true,
    });
    if (!ok) return;
    const requestId = requests[r.id] ?? crypto.randomUUID();
    setRequests((all) => ({ ...all, [r.id]: requestId }));
    setBusy(true);
    try {
      await call(`/${r.id}/redeem`, { shownPoints: r.points, requestId });
      setRequests(({ [r.id]: _used, ...rest }) => rest);
      notify('แลกสำเร็จ ทีมงานจะส่งของรางวัลให้ในหน้านี้');
    } catch (err: any) {
      notify(err.message, 'error');
    } finally {
      await load();
      setBusy(false);
    }
  };

  const showCode = async (id: string) => {
    try {
      const { code } = await call<{ code: string }>(`/claims/${id}/code`);
      setCodes((all) => ({ ...all, [id]: code }));
    } catch (err: any) {
      notify(err.message, 'error');
    }
  };
  const copy = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      notify('คัดลอกรหัสแล้ว');
    } catch {
      notify('คัดลอกไม่ได้ กรุณาจดรหัสแทน', 'error');
    }
  };

  const blocked = (r: Reward) =>
    r.remaining === 0 ? 'ของหมดแล้ว' : r.limitReached ? 'คุณแลกครบแล้ว' : data && data.balance < r.points ? `ขาดอีก ${(r.points - data.balance).toLocaleString()} แต้ม` : null;

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="rewards-title" className="fixed inset-0 z-50 flex flex-col bg-slate-950 text-white pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
      <div className="flex shrink-0 items-center justify-between px-4 py-2">
        <h2 id="rewards-title" className="text-2xl font-black">แลกของรางวัล</h2>
        <button type="button" onClick={onClose} aria-label="ปิด" className="flex h-12 w-12 items-center justify-center rounded-full bg-slate-800 active:scale-95">
          <X aria-hidden="true" className="h-6 w-6" />
        </button>
      </div>

      <div className="mx-auto min-h-0 w-full max-w-md flex-1 space-y-4 overflow-y-auto px-4 pb-6">
        {!data && (failed ? (
          <div role="alert" className="space-y-3 py-10 text-center">
            <p className="text-lg text-slate-300">โหลดไม่ได้ กรุณาตรวจสอบสัญญาณ</p>
            <button type="button" onClick={() => void load()} className="min-h-14 rounded-2xl bg-emerald-400 px-8 text-lg font-bold text-slate-950">ลองใหม่</button>
          </div>
        ) : (
          <p role="status" className="py-10 text-center text-lg text-slate-300">กำลังโหลด...</p>
        ))}
        {data && (
          <>
            <div className="rounded-3xl bg-emerald-950 p-5 text-center">
              <div className="text-base text-emerald-100">แต้มของคุณ</div>
              <div className="text-5xl font-black tabular-nums">{data.balance.toLocaleString()}</div>
            </div>

            {data.rewards.length === 0 ? (
              <div className="rounded-2xl border border-slate-800 bg-slate-900 p-6 text-center">
                <Gift aria-hidden="true" className="mx-auto h-8 w-8 text-slate-400" />
                <p className="mt-2 text-lg">ยังไม่มีของรางวัลให้แลก</p>
                <p className="text-base text-slate-300">แต้มของคุณยังเก็บไว้ครบ</p>
              </div>
            ) : (
              <ul className="space-y-3">
                {data.rewards.map((r) => {
                  const reason = blocked(r);
                  const info = [r.remaining !== null && r.remaining > 0 && `เหลือ ${r.remaining.toLocaleString()} ชิ้น`, r.endsOn && `แลกได้ถึง ${day(r.endsOn)}`].filter(Boolean);
                  return (
                    <li key={r.id} className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900 p-4">
                      <div>
                        <div className="text-xl font-bold break-words">{r.name}</div>
                        {r.description && <p className="text-base text-slate-300 break-words">{r.description}</p>}
                        {info.length > 0 && <p className="text-sm text-slate-300">{info.join(' • ')}</p>}
                      </div>
                      <button type="button" disabled={!!reason || busy} onClick={() => void redeem(r)}
                        className="min-h-14 w-full rounded-2xl bg-emerald-400 px-4 text-lg font-bold text-slate-950 active:scale-[0.98] disabled:bg-slate-800 disabled:text-slate-300">
                        {reason ? `${r.points.toLocaleString()} แต้ม • ${reason}` : `แลก ${r.points.toLocaleString()} แต้ม`}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}

            {data.claims.length > 0 && (
              <section aria-labelledby="claims-title" className="space-y-2">
                <h3 id="claims-title" className="pt-2 text-lg font-bold">ที่แลกไปแล้ว</h3>
                <ul className="space-y-2">
                  {data.claims.map((c) => (
                    <li key={c.id} className="space-y-2 rounded-2xl border border-slate-800 bg-slate-900 p-4">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-lg font-bold break-words">{c.rewardName}</div>
                          <div className="text-sm text-slate-300 tabular-nums">{c.points.toLocaleString()} แต้ม • {day(c.createdAt)}</div>
                        </div>
                        <span className={`shrink-0 text-base font-bold ${STATUS[c.status].cls}`}>{STATUS[c.status].label}</span>
                      </div>
                      {c.note && <p className="text-base text-slate-200 break-words">{c.note}</p>}
                      {c.hasCode && (codes[c.id] ? (
                        <button type="button" onClick={() => void copy(codes[c.id])} aria-label="คัดลอกรหัสบัตร" className="flex min-h-14 w-full items-center justify-center gap-3 rounded-2xl bg-white px-4 text-slate-900">
                          <span className="min-w-0 break-all text-xl font-black">{codes[c.id]}</span>
                          <Copy aria-hidden="true" className="h-5 w-5 shrink-0 text-slate-600" />
                        </button>
                      ) : (
                        <button type="button" onClick={() => void showCode(c.id)} className="min-h-14 w-full rounded-2xl border border-emerald-500 text-lg font-bold text-emerald-300">ดูรหัสบัตร</button>
                      ))}
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}
