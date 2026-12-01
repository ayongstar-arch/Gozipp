'use client';
import React, { useState } from 'react';
import { apiFetch } from '../services/api';

const CATEGORIES = [
  { id: 'LOST_ITEM', label: 'ลืมของไว้ในรถ' },
  { id: 'OVERCHARGE', label: 'เก็บค่าโดยสารเกิน' },
  { id: 'DRIVER_BEHAVIOR', label: 'พฤติกรรมคนขับ' },
  { id: 'SAFETY', label: 'ความปลอดภัย' },
  { id: 'OTHER', label: 'อื่น ๆ' },
];

/** Passenger reports a problem about one trip -> POST /passenger/support/tickets (CS helpdesk). */
export default function ReportIssueModal({ tripId, onClose }: { tripId: string | null; onClose: () => void }) {
  const [category, setCategory] = useState('LOST_ITEM');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!tripId) return null;

  const close = () => { setCategory('LOST_ITEM'); setDescription(''); setDone(null); setError(null); onClose(); };
  const submit = async () => {
    if (description.trim().length < 5) { setError('กรุณาอธิบายปัญหาสั้น ๆ'); return; }
    setBusy(true); setError(null);
    try {
      const label = CATEGORIES.find((c) => c.id === category)?.label || 'แจ้งปัญหา';
      const res = await apiFetch('/api/v1/passenger/support/tickets', {
        method: 'POST',
        body: JSON.stringify({ tripId, category, subject: label, description: description.trim().slice(0, 1000) }),
      });
      setDone(res?.ticketNo || res?.ticket_no || 'รับเรื่องแล้ว');
    } catch (e: any) {
      setError(e.message || 'ส่งเรื่องไม่สำเร็จ');
    } finally { setBusy(false); }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center" role="dialog" aria-modal="true">
      <div className="w-full max-w-md rounded-t-3xl bg-white p-6 sm:rounded-3xl">
        {done ? (
          <>
            <h3 className="text-lg font-black text-slate-900">ส่งเรื่องเรียบร้อย</h3>
            <p className="mt-2 text-sm text-slate-600">เลขที่เรื่อง {done} ทีมงานจะติดต่อกลับโดยเร็ว</p>
            <button onClick={close} className="mt-5 w-full rounded-2xl bg-slate-900 py-3 font-bold text-white">ปิด</button>
          </>
        ) : (
          <>
            <h3 className="text-lg font-black text-slate-900">แจ้งปัญหาการเดินทาง</h3>
            <div className="mt-4 flex flex-wrap gap-2">
              {CATEGORIES.map((c) => (
                <button key={c.id} type="button" onClick={() => setCategory(c.id)}
                  className={`rounded-full px-3 py-1.5 text-sm font-semibold ${category === c.id ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600'}`}>{c.label}</button>
              ))}
            </div>
            <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={4} maxLength={1000}
              placeholder={category === 'LOST_ITEM' ? 'ของที่ลืม ลักษณะ และช่องทางติดต่อกลับ' : 'เล่ารายละเอียดของปัญหา'}
              className="mt-4 w-full rounded-xl border border-slate-200 p-3 text-sm" />
            {error && <p className="mt-2 text-sm text-red-500">{error}</p>}
            <button disabled={busy} onClick={submit} className="mt-4 w-full rounded-2xl bg-emerald-600 py-3.5 font-bold text-white disabled:opacity-40">ส่งเรื่อง</button>
            <button onClick={close} className="mt-2 w-full rounded-2xl bg-slate-100 py-3 text-sm">ยกเลิก</button>
          </>
        )}
      </div>
    </div>
  );
}
