'use client';

import React, { useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { adminFetch } from '@/lib/adminApi';
import { invalidatePassCatalog } from '@/lib/passMode';

const MAX_DAYS = 365;
const QUICK = [0, 7, 14, 30, 60];
const label = (days: number) => (days === 0 ? 'ไม่ให้ทดลอง' : `${days} วัน`);
const stepCls =
  'flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-white/5 text-white hover:bg-white/10 disabled:opacity-40';

interface Props {
  current: number;
  onClose: () => void;
  onSaved: (message: string) => void;
}

/** Free-trial length for passengers who sign up from now on. */
export default function TrialDaysForm({ current, onClose, onSaved }: Props) {
  const [value, setValue] = useState(String(current));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const days = /^\d+$/.test(value.trim()) ? Number(value) : NaN;
  const valid = days >= 0 && days <= MAX_DAYS;
  const step = (by: number) => setValue(String(Math.min(MAX_DAYS, Math.max(0, (valid ? days : current) + by))));

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!valid || days === current || busy) return;
    setBusy(true);
    setError(null);
    try {
      await adminFetch('/api/v1/admin/pass/trial', { method: 'POST', body: JSON.stringify({ days }) });
      invalidatePassCatalog();
      onSaved(days === 0 ? 'ปิดช่วงทดลองฟรีสำหรับผู้สมัครใหม่แล้ว' : `ผู้สมัครใหม่จะได้ทดลองฟรี ${days} วัน`);
    } catch (err: any) {
      const message = err?.message;
      setError(Array.isArray(message) ? message.join(', ') : message || 'บันทึกไม่สำเร็จ กรุณาลองใหม่');
      setBusy(false);
    }
  };

  return (
    <form onSubmit={save} aria-label="แก้ไขจำนวนวันทดลองฟรี" className="space-y-4 rounded-2xl border border-emerald-500/30 bg-slate-900 p-4 text-sm sm:p-5">
      <div>
        <label htmlFor="trial-days" className="block text-base font-bold text-white">จำนวนวันทดลองใช้ฟรี</label>
        <p className="mt-1 text-slate-300">มีผลกับคนที่สมัครหลังจากบันทึก คนที่สมัครไปแล้วได้จำนวนวันเท่าเดิม</p>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2">
          <button type="button" aria-label="ลด 1 วัน" disabled={busy || days === 0} onClick={() => step(-1)} className={stepCls}>
            <Minus className="h-4 w-4" aria-hidden />
          </button>
          <input
            id="trial-days"
            inputMode="numeric"
            autoComplete="off"
            maxLength={3}
            value={value}
            disabled={busy}
            aria-invalid={!valid}
            onChange={(e) => setValue(e.target.value)}
            className="h-11 w-20 rounded-xl border border-white/15 bg-slate-950 text-center text-lg font-bold tabular-nums text-white outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
          />
          <button type="button" aria-label="เพิ่ม 1 วัน" disabled={busy || days === MAX_DAYS} onClick={() => step(1)} className={stepCls}>
            <Plus className="h-4 w-4" aria-hidden />
          </button>
        </div>
        <div className="flex flex-wrap gap-2">
          {QUICK.map((d) => (
            <button
              key={d}
              type="button"
              disabled={busy}
              aria-pressed={days === d}
              onClick={() => setValue(String(d))}
              className={`min-h-[44px] rounded-xl border px-3.5 font-semibold ${days === d ? 'border-emerald-400 bg-emerald-500/15 text-emerald-300' : 'border-white/15 text-slate-200 hover:bg-white/5'}`}
            >
              {label(d)}
            </button>
          ))}
        </div>
      </div>

      {!valid && <p role="alert" className="text-red-300">ใส่จำนวนเต็ม 0 ถึง {MAX_DAYS} วัน</p>}
      {valid && days !== current && (
        <p className="text-amber-200">
          เปลี่ยนจาก <strong>{label(current)}</strong> เป็น <strong>{label(days)}</strong>
          {days === 0 && ' ผู้สมัครใหม่จะเหลือเพียงเที่ยวฟรีรายเดือน'}
        </p>
      )}
      {error && <p role="alert" className="text-red-300">{error}</p>}

      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          disabled={!valid || days === current || busy}
          className="min-h-[44px] rounded-xl bg-emerald-500 px-5 font-bold text-slate-950 hover:bg-emerald-400 disabled:bg-white/10 disabled:text-slate-400"
        >
          {busy ? 'กำลังบันทึก...' : 'บันทึก'}
        </button>
        <button type="button" disabled={busy} onClick={onClose} className="min-h-[44px] rounded-xl bg-white/5 px-5 font-semibold text-slate-200 hover:bg-white/10">
          ยกเลิก
        </button>
      </div>
    </form>
  );
}
