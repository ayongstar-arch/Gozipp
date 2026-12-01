'use client';
import React, { useState } from 'react';
import { API_BASE_URL } from '../constants';
import { useAuthStore } from '../stores/authStore';

export interface CompletedTrip {
  tripId: string;
  fare: number;
  passengerName?: string;
  serviceType?: string;
}

const TAGS = ['ตรงเวลา', 'สุภาพ', 'ชี้ทางชัดเจน', 'รอนาน', 'ไม่สุภาพ', 'เปลี่ยนปลายทางกลางทาง'];

async function post(path: string, body: unknown) {
  const t = useAuthStore.getState().token || (typeof window !== 'undefined' ? localStorage.getItem('gozipp_access_token') : null);
  const res = await fetch(`${API_BASE_URL}/api/v1${path}`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: `Bearer ${t}` } : {}) },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.message || `เกิดข้อผิดพลาด (${res.status})`);
  return data;
}

/**
 * End-of-trip screen for the driver (GP 0%: the passenger pays the driver in cash/PromptPay).
 * Shows the amount to collect, lets the driver report non-payment (opens a CS ticket),
 * and rate the passenger (POST /driver/trips/:id/rate).
 */
export default function TripSummaryModal({ trip, onClose }: { trip: CompletedTrip | null; onClose: () => void }) {
  const [step, setStep] = useState<'PAY' | 'UNPAID' | 'RATE'>('PAY');
  const [rating, setRating] = useState(5);
  const [tags, setTags] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  if (!trip) return null;

  const finish = () => {
    setStep('PAY'); setRating(5); setTags([]); setNote(''); setMsg(null);
    onClose();
  };

  const reportUnpaid = async () => {
    setBusy(true); setMsg(null);
    try {
      const r = await post(`/driver/trips/${trip.tripId}/report-unpaid`, { note });
      setMsg(r.alreadyReported ? 'แจ้งเรื่องนี้ไปแล้ว ทีมงานกำลังตรวจสอบ' : `ส่งเรื่องให้ทีมงานแล้ว (เลขที่ ${r.ticketNo || '-'})`);
      setNote('');
      setStep('RATE');
    } catch (e: any) {
      setMsg(`${e.message} — ลองใหม่อีกครั้งในอีกสักครู่`);
    } finally { setBusy(false); }
  };

  const submitRating = async () => {
    setBusy(true); setMsg(null);
    try {
      const fullNote = [tags.join(', '), note.trim()].filter(Boolean).join(' · ').slice(0, 300);
      await post(`/driver/trips/${trip.tripId}/rate`, { rating, ...(fullNote ? { note: fullNote } : {}) });
      finish();
    } catch (e: any) {
      setMsg(e.message);
    } finally { setBusy(false); }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 sm:items-center" role="dialog" aria-modal="true">
      <div className="w-full max-w-md rounded-t-3xl bg-slate-900 p-6 text-white sm:rounded-3xl">
        {step === 'PAY' && (
          <>
            <div className="text-center text-sm text-slate-400">จบงานเรียบร้อย{trip.passengerName ? ` · ${trip.passengerName}` : ''}</div>
            <div className="mt-3 text-center text-sm text-slate-300">เก็บค่าโดยสารจากผู้โดยสาร</div>
            <div className="text-center text-5xl font-black text-[#A3FF3F]">{Number(trip.fare || 0).toLocaleString('th-TH')} ฿</div>
            <div className="mt-1 text-center text-xs text-slate-500">เงินสดหรือ PromptPay เข้าบัญชีคุณโดยตรง (GOZIPP ไม่หักค่าคอมมิชชัน)</div>
            <button onClick={() => setStep('RATE')} className="mt-6 w-full rounded-2xl bg-[#A3FF3F] py-4 text-lg font-black text-[#04070B]">ได้รับเงินแล้ว</button>
            <button onClick={() => setStep('UNPAID')} className="mt-3 w-full rounded-2xl bg-red-500/15 py-3 text-sm font-bold text-red-200">ผู้โดยสารไม่ชำระเงิน</button>
          </>
        )}

        {step === 'UNPAID' && (
          <>
            <h3 className="text-lg font-black">แจ้งผู้โดยสารไม่ชำระเงิน</h3>
            <p className="mt-1 text-sm text-slate-400">ทีมงานจะติดต่อผู้โดยสารและติดตามให้ บัญชีที่ค้างชำระจะถูกระงับการเรียกรถ</p>
            <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={3}
              placeholder="รายละเอียด เช่น ผู้โดยสารลงรถแล้วเดินหนี"
              className="mt-4 w-full rounded-xl border border-slate-700 bg-slate-800 p-3 text-sm" />
            {msg && <div className="mt-3 rounded-xl bg-slate-800 px-3 py-2 text-sm">{msg}</div>}
            <button disabled={busy} onClick={reportUnpaid} className="mt-4 w-full rounded-2xl bg-red-500 py-3.5 font-black disabled:opacity-40">ส่งเรื่องให้ทีมงาน</button>
            <button onClick={() => setStep('PAY')} className="mt-2 w-full rounded-2xl bg-slate-800 py-3 text-sm">ย้อนกลับ</button>
          </>
        )}

        {step === 'RATE' && (
          <>
            <h3 className="text-center text-lg font-black">ให้คะแนนผู้โดยสาร</h3>
            {msg && <div className="mt-3 rounded-xl bg-slate-800 px-3 py-2 text-center text-sm">{msg}</div>}
            <div className="mt-4 flex justify-center gap-2" role="radiogroup" aria-label="คะแนน">
              {[1, 2, 3, 4, 5].map((n) => (
                <button key={n} role="radio" aria-checked={rating === n} aria-label={`${n} ดาว`} onClick={() => setRating(n)}
                  className={`text-4xl ${n <= rating ? 'text-amber-400' : 'text-slate-600'}`}>★</button>
              ))}
            </div>
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              {TAGS.map((t) => (
                <button key={t} onClick={() => setTags(tags.includes(t) ? tags.filter((x) => x !== t) : [...tags, t])}
                  className={`rounded-full px-3 py-1.5 text-xs font-semibold ${tags.includes(t) ? 'bg-[#A3FF3F] text-[#04070B]' : 'bg-slate-800 text-slate-300'}`}>{t}</button>
              ))}
            </div>
            <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder="ความเห็นเพิ่มเติม (ไม่บังคับ)"
              className="mt-4 w-full rounded-xl border border-slate-700 bg-slate-800 p-3 text-sm" />
            <button disabled={busy} onClick={submitRating} className="mt-5 w-full rounded-2xl bg-[#A3FF3F] py-4 font-black text-[#04070B] disabled:opacity-40">ส่งคะแนน</button>
            <button onClick={finish} className="mt-2 w-full rounded-2xl bg-slate-800 py-3 text-sm">ข้าม</button>
          </>
        )}
      </div>
    </div>
  );
}
