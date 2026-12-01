'use client';
import React, { useState } from 'react';
import { API_BASE_URL } from '../constants';
import { useAuthStore } from '../stores/authStore';

export interface CompletedTrip {
  tripId: string;
  passengerName?: string;
}

const TAGS = ['ตรงเวลา', 'สุภาพ', 'ชี้ทางชัดเจน', 'รอนาน', 'ไม่สุภาพ', 'เปลี่ยนปลายทางกลางทาง'];

/**
 * End-of-trip screen for the driver: rate the passenger (POST /driver/trips/:id/rate).
 * No money is shown: under GP 0% the fare is between passenger and driver, and the driver
 * screen carries no fare or earnings figures (PRODUCT.md rule 3).
 */
export default function TripSummaryModal({ trip, onClose }: { trip: CompletedTrip | null; onClose: () => void }) {
  const [rating, setRating] = useState(5);
  const [tags, setTags] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  if (!trip) return null;

  const finish = () => {
    setRating(5); setTags([]); setNote(''); setMsg(null);
    onClose();
  };

  const submitRating = async () => {
    setBusy(true); setMsg(null);
    try {
      const t = useAuthStore.getState().token || (typeof window !== 'undefined' ? localStorage.getItem('gozipp_access_token') : null);
      const fullNote = [tags.join(', '), note.trim()].filter(Boolean).join(' · ').slice(0, 300);
      const res = await fetch(`${API_BASE_URL}/api/v1/driver/trips/${trip.tripId}/rate`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: `Bearer ${t}` } : {}) },
        body: JSON.stringify({ rating, ...(fullNote ? { note: fullNote } : {}) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || `เกิดข้อผิดพลาด (${res.status})`);
      finish();
    } catch (e: any) {
      setMsg(e.message);
    } finally { setBusy(false); }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 sm:items-center" role="dialog" aria-modal="true">
      <div className="w-full max-w-md rounded-t-3xl bg-slate-900 p-6 text-white sm:rounded-3xl">
        <div className="text-center text-sm text-slate-400">จบงานเรียบร้อย{trip.passengerName ? ` · ${trip.passengerName}` : ''}</div>
        <h3 className="mt-1 text-center text-lg font-black">ให้คะแนนผู้โดยสาร</h3>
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
      </div>
    </div>
  );
}
