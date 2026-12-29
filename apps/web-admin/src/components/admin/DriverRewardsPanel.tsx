'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Gift, Pencil, Plus } from 'lucide-react';
import { adminFetch } from '@/lib/adminApi';
import { useAdminStore } from '@/stores/adminStore';

const EDITORS = ['ADMIN', 'FINANCE', 'MARKETING', 'SUPER_ADMIN'];
const DECIDERS = ['ADMIN', 'FINANCE', 'SUPER_ADMIN'];

interface Reward {
  id: string;
  name: string;
  description: string | null;
  points: number;
  quantity: number | null;
  perDriverLimit: number | null;
  active: boolean;
  endsOn: string | null;
  ended: boolean;
  claimed: number;
}
type Status = 'PENDING' | 'DELIVERED' | 'REFUNDED';
interface Claim {
  id: string;
  rewardName: string;
  points: number;
  status: Status;
  note: string | null;
  hasCode: boolean;
  createdAt: string;
  driverName: string | null;
  plate: string | null;
  phone: string | null;
}
interface ClaimPage { items: Claim[]; total: number; page: number; pageSize: number }
interface Overview { rewards: Reward[]; totals: { pending: number; delivered: number; pointsUsed: number } }

const STATUS: Record<Status, { label: string; cls: string }> = {
  PENDING: { label: 'รอส่งมอบ', cls: 'bg-amber-500/15 text-amber-300' },
  DELIVERED: { label: 'ส่งแล้ว', cls: 'bg-emerald-500/15 text-emerald-300' },
  REFUNDED: { label: 'คืนแต้มแล้ว', cls: 'bg-slate-500/20 text-slate-300' },
};
const EMPTY = { id: null as string | null, name: '', description: '', points: '', quantity: '', perDriverLimit: '', active: true, endsOn: '' };

const inputCls =
  'h-11 w-full rounded-xl border border-white/10 bg-slate-950 px-3 text-sm text-white placeholder:text-slate-500 outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 disabled:opacity-50';
const labelCls = 'block text-xs font-semibold text-slate-300 mb-1.5';
const primary = 'min-h-[44px] rounded-xl bg-emerald-500 px-4 font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50';
const secondary = 'min-h-[44px] rounded-xl border border-white/15 px-4 font-bold text-slate-200 hover:bg-white/5 disabled:opacity-50';
const day = (d: string) => new Date(d.length === 10 ? `${d}T12:00:00+07:00` : d).toLocaleDateString('th-TH', { dateStyle: 'medium', timeZone: 'Asia/Bangkok' });
const whole = (v: string, min: number, max: number) => /^\d+$/.test(v) && Number(v) >= min && Number(v) <= max;

/** Rewards drivers exchange points for: create, open or close, then hand over what they claimed. */
export default function DriverRewardsPanel() {
  const role = useAdminStore((s) => s.currentRole || s.adminUser?.role) ?? '';
  const canEdit = EDITORS.includes(role);
  const canDecide = DECIDERS.includes(role);
  const [data, setData] = useState<Overview | null>(null);
  const [claims, setClaims] = useState<ClaimPage | null>(null);
  const [status, setStatus] = useState<'' | Status>('');
  const [page, setPage] = useState(1);
  const [form, setForm] = useState<typeof EMPTY | null>(null);
  const [deciding, setDeciding] = useState<{ id: string; decision: 'DELIVER' | 'REFUND'; voucherCode: string; note: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const query = new URLSearchParams({ page: String(page), ...(status && { status }) });
      const [overview, list] = await Promise.all([
        adminFetch<Overview>('/api/v1/admin/driver-rewards'),
        adminFetch<ClaimPage>(`/api/v1/admin/driver-rewards/claims?${query}`),
      ]);
      setData(overview);
      setClaims(list);
    } catch (e: any) {
      setError(e?.message || 'โหลดของรางวัลไม่สำเร็จ');
    }
  }, [page, status]);
  useEffect(() => void load(), [load]);

  const run = async (work: () => Promise<unknown>, message: string, close: () => void) => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await work();
      close();
      setDone(message);
      await load();
    } catch (e: any) {
      setError(e?.message || 'ทำรายการไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const saveReward = (r: Omit<Reward, 'id' | 'ended' | 'claimed'>, id: string | null, message: string) =>
    run(
      () => adminFetch(`/api/v1/admin/driver-rewards${id ? `/${id}` : ''}`, { method: id ? 'PUT' : 'POST', body: JSON.stringify(r) }),
      message,
      () => setForm(null),
    );

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form) return;
    setDone(null);
    if (!form.name.trim()) return setError('กรุณาระบุชื่อของรางวัล');
    if (!whole(form.points, 1, 1000000)) return setError('แต้มต้องเป็นจำนวนเต็ม 1 – 1,000,000');
    if (form.quantity && !whole(form.quantity, 0, 100000)) return setError('จำนวนทั้งหมดต้องเป็นจำนวนเต็ม 0 – 100,000');
    if (form.perDriverLimit && !whole(form.perDriverLimit, 1, 1000)) return setError('จำนวนต่อคนต้องเป็นจำนวนเต็ม 1 – 1,000');
    void saveReward(
      {
        name: form.name.trim(),
        description: form.description.trim() || null,
        points: Number(form.points),
        quantity: form.quantity ? Number(form.quantity) : null,
        perDriverLimit: form.perDriverLimit ? Number(form.perDriverLimit) : null,
        active: form.active,
        endsOn: form.endsOn || null,
      },
      form.id,
      form.active ? 'บันทึกแล้ว คนขับเห็นในแอปทันที' : 'บันทึกแล้ว ยังไม่เปิดให้แลก',
    );
  };

  const edit = (r: Reward) => {
    setError(null);
    setDone(null);
    setForm({
      id: r.id, name: r.name, description: r.description ?? '', points: String(r.points), quantity: r.quantity === null ? '' : String(r.quantity),
      perDriverLimit: r.perDriverLimit === null ? '' : String(r.perDriverLimit), active: r.active, endsOn: r.endsOn ?? '',
    });
  };
  const toggle = ({ name, description, points, quantity, perDriverLimit, active, endsOn, id }: Reward) =>
    void saveReward({ name, description, points, quantity, perDriverLimit, active: !active, endsOn }, id, active ? 'ปิดแลกแล้ว' : 'เปิดให้แลกแล้ว');

  const decide = (e: React.FormEvent) => {
    e.preventDefault();
    if (!deciding) return;
    const { id, decision, voucherCode, note } = deciding;
    if (decision === 'DELIVER' && !voucherCode.trim() && !note.trim()) return setError('กรุณาใส่รหัสบัตร หรือวิธีรับของ');
    if (decision === 'REFUND' && !note.trim()) return setError('กรุณาระบุเหตุผลที่คืนแต้ม');
    void run(
      () =>
        adminFetch(`/api/v1/admin/driver-rewards/claims/${id}/decision`, {
          method: 'POST',
          body: JSON.stringify({ decision, note: note.trim(), ...(decision === 'DELIVER' && voucherCode.trim() && { voucherCode: voucherCode.trim() }) }),
        }),
      decision === 'DELIVER' ? 'ส่งของรางวัลให้คนขับแล้ว' : 'คืนแต้มให้คนขับแล้ว',
      () => setDeciding(null),
    );
  };

  const field = (key: 'name' | 'description' | 'points' | 'quantity' | 'perDriverLimit' | 'endsOn', label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <div>
      <label htmlFor={`reward-${key}`} className={labelCls}>{label}</label>
      <input id={`reward-${key}`} value={form?.[key] ?? ''} onChange={(e) => form && setForm({ ...form, [key]: e.target.value })} className={inputCls} {...props} />
    </div>
  );
  const pages = claims ? Math.max(1, Math.ceil(claims.total / claims.pageSize)) : 1;

  return (
    <div className="space-y-4 text-sm">
      {error && <p role="alert" className="flex items-center gap-1.5 rounded-xl bg-rose-500/10 p-3 text-rose-300"><AlertCircle className="h-4 w-4 shrink-0" /> {error}</p>}
      {done && <p role="status" className="flex items-center gap-1.5 rounded-xl bg-emerald-500/10 p-3 text-emerald-300"><CheckCircle2 className="h-4 w-4 shrink-0" /> {done}</p>}

      <section aria-labelledby="driver-rewards-title" className="admin-glass space-y-4 rounded-2xl p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 id="driver-rewards-title" className="flex items-center gap-2 font-bold text-white"><Gift className="h-4 w-4 text-amber-300" /> ของรางวัลสำหรับคนขับ</h3>
            <p className="mt-1 text-xs text-slate-400">คนขับเลือกแลกเองในแอป ระบบหักแต้มทันที แล้วทีมงานส่งรหัสบัตรหรือนัดรับของ</p>
          </div>
          {canEdit && !form && (
            <button type="button" onClick={() => { setError(null); setDone(null); setForm(EMPTY); }} className={`${primary} inline-flex items-center gap-2`}>
              <Plus className="h-4 w-4" /> สร้างของรางวัล
            </button>
          )}
        </div>

        {form && (
          <form onSubmit={submit} className="space-y-3 rounded-2xl border border-emerald-500/30 bg-slate-950/60 p-4">
            <h4 className="font-bold text-white">{form.id ? 'แก้ไขของรางวัล' : 'สร้างของรางวัลใหม่'}</h4>
            <div className="grid gap-3 sm:grid-cols-2">
              {field('name', 'ชื่อของรางวัล (คนขับเห็น)', { maxLength: 80, placeholder: 'เช่น บัตรของขวัญ 100 บาท', autoFocus: true })}
              {field('points', 'ใช้กี่แต้ม', { type: 'number', min: 1, max: 1000000, placeholder: 'เช่น 1000' })}
              {field('quantity', 'จำนวนทั้งหมด (เว้นว่าง = ไม่จำกัด)', { type: 'number', min: 0, max: 100000 })}
              {field('perDriverLimit', 'แลกได้กี่ครั้งต่อคน (เว้นว่าง = ไม่จำกัด)', { type: 'number', min: 1, max: 1000 })}
              {field('endsOn', 'วันสุดท้ายที่แลกได้ (เว้นว่าง = ไม่มีกำหนด)', { type: 'date', className: `${inputCls} [color-scheme:dark]` })}
              {field('description', 'รายละเอียด (ไม่บังคับ)', { maxLength: 300, placeholder: 'เช่น ใช้ได้ที่ร้านสะดวกซื้อทุกสาขา' })}
            </div>
            <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 font-semibold text-slate-200">
              <input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} className="h-5 w-5 accent-emerald-500" />
              เปิดให้คนขับแลกได้ทันที
            </label>
            <div className="flex gap-2">
              <button type="submit" disabled={busy} className={primary}>{busy ? 'กำลังบันทึก...' : 'บันทึก'}</button>
              <button type="button" disabled={busy} onClick={() => { setForm(null); setError(null); }} className={secondary}>ยกเลิก</button>
            </div>
          </form>
        )}

        {!data ? (
          !error && <p role="status" className="py-6 text-center text-slate-400">กำลังโหลด...</p>
        ) : data.rewards.length === 0 ? (
          !form && <p className="py-6 text-center text-slate-400">ยังไม่มีของรางวัล กด “สร้างของรางวัล” เพื่อเริ่ม</p>
        ) : (
          <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {data.rewards.map((r) => {
              const soldOut = r.quantity !== null && r.claimed >= r.quantity;
              const [label, cls] = !r.active ? ['ปิดอยู่', 'bg-slate-500/20 text-slate-300'] : r.ended ? ['หมดเขตแล้ว', 'bg-rose-500/15 text-rose-300']
                : soldOut ? ['แลกครบแล้ว', 'bg-amber-500/15 text-amber-300'] : ['เปิดให้แลก', 'bg-emerald-500/15 text-emerald-300'];
              return (
                <li key={r.id} className="flex flex-col gap-2 rounded-2xl border border-white/10 bg-slate-950/60 p-4">
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-bold text-white break-words min-w-0">{r.name}</span>
                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold ${cls}`}>{label}</span>
                  </div>
                  <div className="text-xl font-bold tabular-nums text-emerald-300">{r.points.toLocaleString()} แต้ม</div>
                  <div className="text-xs text-slate-400 tabular-nums">
                    แลกแล้ว {r.claimed.toLocaleString()}{r.quantity !== null && ` จาก ${r.quantity.toLocaleString()}`}
                    {r.perDriverLimit !== null && ` • คนละ ${r.perDriverLimit} ครั้ง`}
                    {r.endsOn && ` • ถึง ${day(r.endsOn)}`}
                  </div>
                  {canEdit && (
                    <div className="mt-auto flex gap-2 pt-1 text-xs">
                      <button type="button" disabled={busy} onClick={() => edit(r)} className={`${secondary} inline-flex flex-1 items-center justify-center gap-1.5`}><Pencil className="h-3.5 w-3.5" /> แก้ไข</button>
                      <button type="button" disabled={busy} onClick={() => toggle(r)} className={`${secondary} flex-1`}>{r.active ? 'ปิดแลก' : 'เปิดแลก'}</button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section aria-labelledby="reward-claims-title" className="admin-glass space-y-4 rounded-2xl p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 id="reward-claims-title" className="font-bold text-white">รายการที่คนขับแลก</h3>
            {data && (
              <p className="mt-1 text-xs text-slate-400 tabular-nums">
                รอส่งมอบ <strong className="text-amber-300">{data.totals.pending.toLocaleString()}</strong> • ส่งแล้ว {data.totals.delivered.toLocaleString()} • ใช้ไป {data.totals.pointsUsed.toLocaleString()} แต้ม
              </p>
            )}
          </div>
          <select aria-label="สถานะรายการแลก" value={status} onChange={(e) => { setStatus(e.target.value as '' | Status); setPage(1); setDeciding(null); }} className={`${inputCls} !w-auto`}>
            <option value="">ทุกสถานะ</option>
            {(Object.keys(STATUS) as Status[]).map((k) => <option key={k} value={k}>{STATUS[k].label}</option>)}
          </select>
        </div>

        {claims && (claims.items.length === 0 ? (
          <p className="py-6 text-center text-slate-400">ยังไม่มีรายการ</p>
        ) : (
          <ul className="divide-y divide-white/5">
            {claims.items.map((c) => (
              <li key={c.id} className="space-y-3 py-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="font-semibold text-white">{c.rewardName} <span className="font-normal text-slate-400 tabular-nums">({c.points.toLocaleString()} แต้ม)</span></div>
                    <div className="text-xs text-slate-400 tabular-nums">{[c.driverName || 'ไม่พบคนขับ', c.plate, c.phone, day(c.createdAt)].filter(Boolean).join(' • ')}</div>
                    {(c.hasCode || c.note) && <div className="mt-0.5 text-xs text-slate-300">{[c.hasCode && 'ส่งรหัสบัตรแล้ว', c.note].filter(Boolean).join(' • ')}</div>}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className={`rounded-full px-2 py-1 font-semibold ${STATUS[c.status].cls}`}>{STATUS[c.status].label}</span>
                    {c.status === 'PENDING' && canDecide && deciding?.id !== c.id && (
                      <>
                        <button type="button" disabled={busy} onClick={() => { setError(null); setDeciding({ id: c.id, decision: 'DELIVER', voucherCode: '', note: '' }); }} className={primary}>ส่งของรางวัล</button>
                        <button type="button" disabled={busy} onClick={() => { setError(null); setDeciding({ id: c.id, decision: 'REFUND', voucherCode: '', note: '' }); }} className={secondary}>คืนแต้ม</button>
                      </>
                    )}
                  </div>
                </div>
                {deciding?.id === c.id && (
                  <form onSubmit={decide} className="space-y-3 rounded-2xl border border-amber-400/40 bg-amber-400/5 p-4">
                    <div className="grid gap-3 sm:grid-cols-2">
                      {deciding.decision === 'DELIVER' && (
                        <div>
                          <label htmlFor="claim-code" className={labelCls}>รหัสบัตร (คนขับเห็นในแอป)</label>
                          <input id="claim-code" autoFocus autoComplete="off" maxLength={200} value={deciding.voucherCode} onChange={(e) => setDeciding({ ...deciding, voucherCode: e.target.value })} className={inputCls} />
                        </div>
                      )}
                      <div>
                        <label htmlFor="claim-note" className={labelCls}>{deciding.decision === 'DELIVER' ? 'วิธีรับหรือวิธีใช้ (ไม่ต้องมีรหัสก็ได้)' : 'เหตุผลที่คืนแต้ม (คนขับเห็น)'}</label>
                        <input id="claim-note" maxLength={300} value={deciding.note} onChange={(e) => setDeciding({ ...deciding, note: e.target.value })} className={inputCls} />
                      </div>
                    </div>
                    <p className="text-xs text-amber-200">ตรวจให้ถูกต้องก่อนยืนยัน แก้ไขภายหลังไม่ได้</p>
                    <div className="flex gap-2">
                      <button type="submit" disabled={busy} className={primary}>{busy ? 'กำลังบันทึก...' : deciding.decision === 'DELIVER' ? 'ยืนยันส่งของรางวัล' : `ยืนยันคืน ${c.points.toLocaleString()} แต้ม`}</button>
                      <button type="button" disabled={busy} onClick={() => { setDeciding(null); setError(null); }} className={secondary}>ยกเลิก</button>
                    </div>
                  </form>
                )}
              </li>
            ))}
          </ul>
        ))}
        {pages > 1 && (
          <div className="flex items-center justify-center gap-3 text-xs text-slate-300">
            <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)} className={secondary}>ก่อนหน้า</button>
            <span className="tabular-nums">หน้า {page} / {pages}</span>
            <button type="button" disabled={page >= pages} onClick={() => setPage(page + 1)} className={secondary}>ถัดไป</button>
          </div>
        )}
      </section>
    </div>
  );
}
