'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, ArrowRight, CheckCircle2, Gift } from 'lucide-react';
import { adminFetch } from '@/lib/adminApi';
import { useAdminStore } from '@/stores/adminStore';

const EDITORS = ['ADMIN', 'FINANCE', 'MARKETING', 'SUPER_ADMIN'];

interface PointOffer {
  name: string;
  points: number;
  days: number;
  active: boolean;
  endsOn: string | null;
}
interface PointOfferResponse {
  offer: PointOffer | null;
  current: { points: number; days: number; promoName: string | null; endsOn: string | null };
}

const inputCls =
  'h-11 w-full rounded-xl border border-white/10 bg-slate-950 px-3 text-sm text-white placeholder:text-slate-500 outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 disabled:opacity-50';
const labelCls = 'block text-xs font-semibold text-slate-300 mb-1.5';
const thaiDate = (d: string) => new Date(`${d}T12:00:00+07:00`).toLocaleDateString('th-TH', { dateStyle: 'medium' });

/** The points -> days promotion. Passengers choose how many points to exchange in their wallet. */
export default function PointOfferForm({ redeemedDays30 }: { redeemedDays30?: number }) {
  const role = useAdminStore((s) => s.currentRole || s.adminUser?.role);
  const canEdit = EDITORS.includes(role ?? '');
  const [data, setData] = useState<PointOfferResponse | null>(null);
  const [form, setForm] = useState({ name: 'โปรแลกแต้ม', points: '1', days: '2', active: true, endsOn: '' });
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await adminFetch<PointOfferResponse>('/api/v1/admin/pass/point-offer');
      setData(res);
      if (res.offer) {
        const o = res.offer;
        setForm({ name: o.name, points: String(o.points), days: String(o.days), active: o.active, endsOn: o.endsOn ?? '' });
      }
    } catch (e: any) {
      setError(e?.message || 'โหลดโปรโมชั่นแลกแต้มไม่สำเร็จ');
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const points = Number(form.points);
  const days = Number(form.days);
  const change = (patch: Partial<typeof form>) => {
    setForm({ ...form, ...patch });
    setConfirming(false);
    setSaved(false);
    setError(null);
  };

  const review = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!form.name.trim()) return setError('กรุณาระบุชื่อโปรโมชั่น');
    if (!Number.isInteger(points) || points < 1 || points > 10000) return setError('แต้มต้องเป็นจำนวนเต็ม 1 – 10,000');
    if (!Number.isInteger(days) || days < 1 || days > 365) return setError('จำนวนวันต้องเป็นจำนวนเต็ม 1 – 365');
    setConfirming(true);
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await adminFetch('/api/v1/admin/pass/point-offer', {
        method: 'POST',
        body: JSON.stringify({ name: form.name.trim(), points, days, active: form.active, endsOn: form.endsOn || null }),
      });
      setSaved(true);
      await load();
    } catch (e: any) {
      setError(e?.message || 'บันทึกไม่สำเร็จ');
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };

  const current = data?.current;
  return (
    <form onSubmit={review} className="admin-glass rounded-2xl p-4 sm:p-6 space-y-4 text-xs">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <Gift className="w-4 h-4 text-amber-300" />
            <span>โปรโมชั่นแลกแต้มเป็นวันใช้งาน</span>
          </h3>
          <p className="text-slate-400 mt-1 leading-relaxed">
            ผู้โดยสารเลือกจำนวนแต้มและแลกเองได้ที่หน้ากระเป๋าเงิน เมื่อปิดหรือหมดเวลา ระบบกลับไปใช้อัตราปกติ
          </p>
        </div>
        {current && (
          <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 tabular-nums">
            <div className="text-slate-300">อัตราที่ใช้อยู่ตอนนี้</div>
            <div className="text-sm font-bold text-emerald-300">{current.points} แต้ม = {current.days} วัน</div>
            <div className="text-slate-400">
              {current.promoName ?? 'อัตราปกติ'}
              {current.endsOn && ` • ถึง ${thaiDate(current.endsOn)}`}
            </div>
          </div>
        )}
      </div>

      <fieldset disabled={!canEdit || busy} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label htmlFor="offer-name" className={labelCls}>ชื่อโปรโมชั่น (ผู้โดยสารเห็น)</label>
            <input id="offer-name" maxLength={60} value={form.name} onChange={(e) => change({ name: e.target.value })} className={inputCls} />
          </div>
          <div>
            <label htmlFor="offer-ends" className={labelCls}>วันสุดท้ายของโปร (เว้นว่าง = ไม่มีกำหนด)</label>
            <input id="offer-ends" type="date" value={form.endsOn} onChange={(e) => change({ endsOn: e.target.value })} className={`${inputCls} [color-scheme:dark]`} />
          </div>
        </div>
        <div className="grid grid-cols-[1fr_auto_1fr] items-end gap-3">
          <div>
            <label htmlFor="offer-points" className={labelCls}>ใช้แต้ม</label>
            <input id="offer-points" type="number" min={1} max={10000} value={form.points} onChange={(e) => change({ points: e.target.value })} className={`${inputCls} text-lg font-bold tabular-nums`} />
          </div>
          <ArrowRight className="w-5 h-5 mb-3 text-slate-500" />
          <div>
            <label htmlFor="offer-days" className={labelCls}>ได้วันใช้งาน</label>
            <input id="offer-days" type="number" min={1} max={365} value={form.days} onChange={(e) => change({ days: e.target.value })} className={`${inputCls} text-lg font-bold tabular-nums text-emerald-400`} />
          </div>
        </div>
        <label className="flex items-center gap-2.5 min-h-[44px] cursor-pointer text-slate-200 font-semibold">
          <input type="checkbox" checked={form.active} onChange={(e) => change({ active: e.target.checked })} className="w-5 h-5 accent-emerald-500" />
          เปิดใช้โปรโมชั่นนี้
        </label>

        {confirming ? (
          <div className="rounded-xl border border-amber-400/40 bg-amber-400/10 p-3.5 space-y-3">
            <p className="text-amber-100 leading-relaxed">
              {form.active
                ? <>ยืนยันใช้อัตรา <strong>{points} แต้ม = {days} วัน</strong> ทันที{form.endsOn && ` ถึงสิ้นวันที่ ${thaiDate(form.endsOn)}`}? เช่น ผู้โดยสารที่มี 10 แต้ม จะแลกได้ {Math.floor(10 / points) * days} วัน</>
                : 'ยืนยันปิดโปรโมชั่น? ผู้โดยสารจะแลกได้ในอัตราปกติเท่านั้น'}
            </p>
            <div className="flex gap-2">
              <button type="button" onClick={save} className="min-h-[44px] flex-1 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold disabled:opacity-50">
                {busy ? 'กำลังบันทึก...' : 'ยืนยัน'}
              </button>
              <button type="button" onClick={() => setConfirming(false)} className="min-h-[44px] flex-1 rounded-xl border border-white/15 text-slate-200 font-bold">กลับไปแก้</button>
            </div>
          </div>
        ) : canEdit ? (
          <button type="submit" className="min-h-[44px] w-full rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold">บันทึกโปรโมชั่น</button>
        ) : (
          <p className="text-slate-400">บัญชีของคุณดูได้อย่างเดียว</p>
        )}
      </fieldset>

      {error && <p role="alert" className="flex items-center gap-1.5 text-rose-300"><AlertCircle className="w-4 h-4 shrink-0" /> {error}</p>}
      {saved && <p role="status" className="flex items-center gap-1.5 text-emerald-300"><CheckCircle2 className="w-4 h-4 shrink-0" /> บันทึกแล้ว มีผลกับผู้โดยสารทันที</p>}
      {redeemedDays30 !== undefined && (
        <p className="text-slate-400 tabular-nums">30 วันล่าสุด ผู้โดยสารแลกแต้มไปแล้วรวม <strong className="text-white">{redeemedDays30.toLocaleString()}</strong> วัน</p>
      )}
    </form>
  );
}
