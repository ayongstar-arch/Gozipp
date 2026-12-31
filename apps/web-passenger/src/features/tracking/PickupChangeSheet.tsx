'use client';
import React, { useCallback, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { Loader2, X } from 'lucide-react';
import { apiFetch } from '@/services/api';
import { RidePickup, useRideStore } from '@/stores/rideStore';
import { useT } from '@/lib/i18n';
import { metresBetween } from '@/lib/distance';

const PassengerHomeMap = dynamic(() => import('@/components/PassengerHomeMap'), { ssr: false });
const NO_DRIVERS: [] = [];
/** The server enforces the same limit (passenger-location.service.ts). */
export const PICKUP_MAX_MOVE_M = 200;
export const PICKUP_MAX_CHANGES = 3;

/** Full-screen map with a fixed pin: move the map, check the landmark, confirm. */
export default function PickupChangeSheet({ tripId, pickup, onClose, onChanged }: {
  tripId: string;
  pickup: RidePickup;
  onClose: () => void;
  onChanged: () => void;
}) {
  const t = useT();
  const setPickup = useRideStore((s) => s.setPickup);
  const [focus, setFocus] = useState({ lat: pickup.lat, lng: pickup.lng, zoom: 18 });
  const [pin, setPin] = useState({ lat: pickup.lat, lng: pickup.lng });
  const [note, setNote] = useState(pickup.note || '');
  const [address, setAddress] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lookup = useRef<{ seq: number; timer?: ReturnType<typeof setTimeout> }>({ seq: 0 });

  const original = pickup.original || pickup;
  const moved = Math.round(metresBetween(original, pin));
  const tooFar = moved > PICKUP_MAX_MOVE_M;
  const same = metresBetween(pickup, pin) < 3 && note.trim() === (pickup.note || '');

  const handlePin = useCallback((center: { lat: number; lng: number }) => {
    setPin(center);
    setError(null);
    setAddress(null);
    const seq = ++lookup.current.seq;
    clearTimeout(lookup.current.timer);
    lookup.current.timer = setTimeout(async () => {
      const data = await apiFetch<any>(`/api/v1/map/reverse?lat=${center.lat}&lng=${center.lng}`).catch(() => null);
      if (seq === lookup.current.seq) setAddress(data?.shortAddress || data?.road || data?.district || null);
    }, 700);
  }, []);
  React.useEffect(() => () => clearTimeout(lookup.current.timer), []);

  const save = async () => {
    setSaving(true);
    setError(null);
    const pinMoved = metresBetween(pickup, pin) >= 3;
    try {
      const res = await apiFetch(`/api/v1/passenger/ride/${tripId}/pickup`, {
        method: 'POST',
        body: JSON.stringify({
          ...pin,
          // Without a looked-up address the old one would name the wrong place.
          address: pinMoved ? address || t('จุดรับใหม่ (ดูหมุดบนแผนที่)') : undefined,
          note: note.trim() || undefined,
          revision: pickup.revision,
        }),
      });
      setPickup({ ...res.pickup, original, acked: false });
      onChanged();
    } catch (err: any) {
      setError(err?.message || t('เปลี่ยนจุดรับไม่สำเร็จ กรุณาลองใหม่'));
      setSaving(false);
    }
  };

  return (
    <div role="dialog" aria-modal="true" aria-label={t('เปลี่ยนจุดรับ')} className="fixed inset-0 z-[700] flex flex-col bg-[#0d1b26] text-white">
      <div className="flex shrink-0 items-center gap-2 px-4 py-2 pt-[max(0.5rem,env(safe-area-inset-top))]">
        <h2 className="min-w-0 flex-1 text-lg font-bold">{t('เปลี่ยนจุดรับ')}</h2>
        <button type="button" onClick={onClose} aria-label={t('ปิด')} className="flex h-12 w-12 items-center justify-center"><X className="h-6 w-6" /></button>
      </div>
      <div className="relative isolate min-h-0 flex-1">
        <PassengerHomeMap focus={focus} label={t('จุดรับใหม่')} movingLabel={t('กำลังเลื่อนจุดรับ...')} drivers={NO_DRIVERS} light onPin={handlePin} />
      </div>
      <div className="shrink-0 space-y-3 px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
        <p role="status" className={`text-base ${tooFar ? 'font-bold text-amber-300' : 'text-slate-300'}`}>
          {tooFar
            ? t('ไกลเกินไป เลื่อนได้ไม่เกิน 200 เมตรจากจุดเดิม')
            : `${address ? `${address} • ` : ''}${t('ห่างจากจุดเดิม')} ${moved} ${t('ม.')}`}
        </p>
        {tooFar && (
          <button type="button" onClick={() => setFocus({ ...original, zoom: 18 })} className="min-h-12 w-full rounded-2xl border border-slate-500 text-base font-bold text-white active:scale-[0.98]">
            {t('กลับไปจุดเดิม')}
          </button>
        )}
        <input
          type="text"
          value={note}
          maxLength={200}
          onChange={(e) => setNote(e.target.value)}
          aria-label={t('บอกจุดรับ (สำหรับคนขับ)')}
          placeholder={t('บอกคนขับ เช่น หน้าร้านกาแฟ')}
          className="h-12 w-full rounded-2xl border border-slate-600 bg-[#132a35] px-4 text-base text-white placeholder-slate-400 outline-none focus:border-[#00e58b]"
        />
        {error && <p role="alert" className="text-base font-bold text-red-300">{error}</p>}
        <button
          type="button"
          onClick={save}
          disabled={saving || tooFar || same}
          className="flex min-h-14 w-full items-center justify-center gap-2 rounded-2xl bg-[#00e58b] text-lg font-bold text-[#041a12] active:scale-[0.98] disabled:opacity-40"
        >
          {saving && <Loader2 aria-hidden="true" className="h-5 w-5 animate-spin" />}
          {t('ยืนยันจุดรับใหม่')}
        </button>
        <p className="text-center text-sm text-slate-400">
          {t('ราคาไม่เปลี่ยน')} • {t('เปลี่ยนได้อีก (ครั้ง):')} {PICKUP_MAX_CHANGES - pickup.revision}
        </p>
      </div>
    </div>
  );
}
