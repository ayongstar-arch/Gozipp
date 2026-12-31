'use client';

import React, { useEffect, useState } from 'react';
import { Copy, Flag, MapPin, MessageCircle, Navigation, X } from 'lucide-react';
import { googleMapsNavUrl } from '@/lib/geo';

/** The passenger's distance from the pickup, as last told; `at` is when this phone received it. */
export interface PassengerLive { state: 'ACTIVE' | 'PAUSED'; fromPickupM?: number; accuracyM?: number; at: number }

const NEAR_M = 20;
export function passengerLiveText(live: PassengerLive, now: number): string {
  const age = Math.max(0, Math.round((now - live.at) / 1000));
  if (live.state !== 'ACTIVE' || live.fromPickupM === undefined || age > 90) return 'ผู้โดยสารหยุดแชร์ตำแหน่งชั่วคราว';
  const where = live.fromPickupM <= Math.max(NEAR_M, live.accuracyM || 0)
    ? 'ผู้โดยสารอยู่ที่จุดรับ'
    : `ผู้โดยสารอยู่ห่างจุดรับ ~${live.fromPickupM} ม.`;
  return age <= 30 ? where : `${where} (เมื่อ ${age} วินาทีที่แล้ว)`;
}

function PassengerLiveLine({ live }: { live: PassengerLive }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, [live]);
  return <div role="status" className="rounded-2xl border border-sky-500/50 bg-sky-950 p-4 text-lg font-bold leading-snug text-sky-100">{passengerLiveText(live, now)}</div>;
}

export type TripPhase = 'TO_PICKUP' | 'AT_PICKUP' | 'TO_DEST';

interface JobOfferProps {
  pickupAddress?: string;
  pickupNote?: string;
  destinationAddress?: string;
  passengerName?: string;
  message?: string;
  pickupDistance?: string;
  tripDistance?: string;
  fare?: number;
  metered: boolean;
  /** Time (ms) at which the server takes the offer back; missing when it did not say. */
  expiresAt?: number;
  onAccept: () => void;
  onReject: () => void;
  onExpire: () => void;
}

function useSecondsLeft(expiresAt: number | undefined, onExpire: () => void) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!expiresAt) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [expiresAt]);
  const left = expiresAt ? Math.max(0, Math.ceil((expiresAt - now) / 1000)) : null;
  useEffect(() => {
    if (left === 0) onExpire();
    // Only the moment it reaches zero matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [left === 0]);
  return left;
}

export function JobOffer(props: JobOfferProps) {
  const left = useSecondsLeft(props.expiresAt, props.onExpire);
  return (
    <div className="flex h-full flex-col bg-slate-950 text-white">
      <div className="flex shrink-0 items-center justify-between gap-3 bg-emerald-400 px-5 py-4 text-slate-950">
        <div>
          <h1 className="text-3xl font-black leading-tight">งานใหม่</h1>
          {props.pickupDistance && <div className="text-lg font-bold">ห่างออกไป {props.pickupDistance}</div>}
        </div>
        {left !== null && (
          <div role="timer" aria-label={`เหลือเวลา ${left} วินาที`} className="flex h-16 w-16 items-center justify-center rounded-full border-4 border-slate-950 text-3xl font-black">{left}</div>
        )}
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
        {(!!props.fare || props.tripDistance) && (
          <div className="flex items-end justify-between gap-3 rounded-2xl bg-slate-900 p-4">
            {!!props.fare && (
              <div>
                <div className="text-base text-slate-300">{props.metered ? 'มิเตอร์โดยประมาณ' : 'ค่าโดยสารโดยประมาณ'}</div>
                <div className="text-4xl font-black text-amber-300">฿{props.fare}</div>
              </div>
            )}
            {props.tripDistance && <div className="text-right text-lg font-bold">{props.tripDistance}</div>}
          </div>
        )}
        <div className="flex gap-3">
          <MapPin aria-hidden="true" className="mt-1 h-7 w-7 shrink-0 text-emerald-400" />
          <div>
            <div className="text-base text-slate-300">รับที่</div>
            <div className="text-2xl font-bold leading-snug">{props.pickupAddress || 'ดูหมุดบนแผนที่'}</div>
            {props.pickupNote && <div className="mt-1 text-xl font-bold leading-snug text-amber-300">จุดสังเกต: {props.pickupNote}</div>}
          </div>
        </div>
        <div className="flex gap-3">
          <Flag aria-hidden="true" className="mt-1 h-7 w-7 shrink-0 text-amber-300" />
          <div>
            <div className="text-base text-slate-300">ส่งที่</div>
            <div className="text-xl font-bold leading-snug">{props.destinationAddress || 'ผู้โดยสารแจ้งเมื่อขึ้นรถ'}</div>
          </div>
        </div>
        <div className="text-base text-slate-200">
          {props.passengerName || 'ผู้โดยสาร'}
          {props.message && <> · “{props.message}”</>}
        </div>
      </div>

      <div className="shrink-0 space-y-3 border-t border-slate-800 bg-slate-900 p-4">
        <button type="button" onClick={props.onAccept} className="min-h-20 w-full rounded-2xl bg-emerald-400 text-3xl font-black text-slate-950 active:scale-[0.98]">รับงาน</button>
        <button type="button" onClick={props.onReject} className="min-h-12 w-full rounded-2xl text-lg font-bold text-slate-200">ไม่รับ</button>
      </div>
    </div>
  );
}

const PHASES: Record<TripPhase, { title: string; action: string }> = {
  TO_PICKUP: { title: 'ไปรับผู้โดยสาร', action: 'ถึงจุดรับแล้ว' },
  AT_PICKUP: { title: 'รอผู้โดยสารขึ้นรถ', action: 'รับแล้ว เริ่มเดินทาง' },
  TO_DEST: { title: 'ไปส่งผู้โดยสาร', action: 'ส่งถึงแล้ว จบงาน' },
};

interface ActiveTripProps {
  phase: TripPhase;
  distance?: string;
  address?: string;
  /** Where to drive now; missing while waiting at the pickup. */
  navigateTo?: { lat: number; lng: number };
  motorcycle: boolean;
  onCopied: (ok: boolean) => void;
  pickupNote?: string;
  passengerLive?: PassengerLive | null;
  /** The passenger moved the pickup and the driver has not confirmed it yet. */
  pickupMoved?: boolean;
  onPickupSeen: () => void;
  /** The passenger says this code; the driver compares it before starting. */
  boardingCode?: string;
  passengerName?: string;
  message?: string;
  offRoute?: string | null;
  onDismissOffRoute: () => void;
  onChat: () => void;
  onCancel: () => void;
  onNext: () => void;
  pickupAddress?: string;
  destinationAddress?: string;
  tripDistance?: string;
  sos: React.ReactNode;
}

function StopCard({ label, address, note, active }: { label: string; address: string; note?: string; active: boolean }) {
  return (
    <section aria-label={label} className={`rounded-2xl border p-4 ${active ? 'border-emerald-500 bg-emerald-950' : 'border-slate-800 bg-slate-900'}`}>
      <div className="flex items-center justify-between gap-2 text-base text-slate-300">
        <span className={active ? 'font-bold text-emerald-300' : ''}>{label}</span>
        {note && <span>{note}</span>}
      </div>
      <div className="mt-1 text-lg font-bold leading-snug text-white">{address}</div>
    </section>
  );
}

/** No live map here: Google Maps does the navigation, which saves battery and data. */
export function ActiveTrip(props: ActiveTripProps) {
  const phase = PHASES[props.phase];
  const toPickup = props.phase !== 'TO_DEST';
  const code = props.phase === 'AT_PICKUP' ? props.boardingCode : undefined;
  const to = props.navigateTo;
  const copy = () => {
    if (to) navigator.clipboard.writeText(`${to.lat},${to.lng}`).then(() => props.onCopied(true), () => props.onCopied(false));
  };
  return (
    <div className="flex h-full flex-col bg-slate-950 text-white">
      <div className="flex shrink-0 items-center gap-3 bg-emerald-800 px-4 py-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-black leading-tight">{phase.title}</h1>
          <div className="line-clamp-2 text-base text-emerald-50">
            {props.distance && <b>ห่างออกไป {props.distance}</b>}
            {props.distance && props.address && ' · '}
            {props.address}
          </div>
        </div>
      </div>

      <div className="relative isolate min-h-0 flex-1">
        <div className={`h-full space-y-3 overflow-y-auto p-4 pb-24 ${props.offRoute ? 'pt-20' : ''}`}>
          {code && (
            <section aria-label="รหัสผู้โดยสาร" className="rounded-2xl bg-white p-4 text-center text-slate-950">
              <div className="text-xl font-bold">ให้ผู้โดยสารบอกรหัส</div>
              <div aria-label={code.split('').join(' ')} className="my-2 text-7xl font-black leading-none tracking-[0.15em] tabular-nums">{code}</div>
              <div className="text-lg font-bold text-red-700">ถ้าไม่ตรง อย่าเพิ่งออกรถ</div>
            </section>
          )}
          {props.pickupMoved && toPickup && (
            <section role="alert" className="space-y-3 rounded-2xl bg-amber-400 p-4 text-slate-950">
              <div className="text-2xl font-black leading-tight">ผู้โดยสารเปลี่ยนจุดรับ</div>
              <div className="text-lg font-bold leading-snug">{props.pickupAddress || 'ดูพิกัดใหม่ใน Google Maps'}</div>
              {to ? (
                <a
                  href={googleMapsNavUrl(to.lat, to.lng, props.motorcycle ? 'two-wheeler' : 'driving')}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={props.onPickupSeen}
                  className="flex min-h-16 items-center justify-center gap-2 rounded-2xl bg-slate-950 px-3 text-xl font-black text-white active:scale-[0.98]"
                >
                  <Navigation aria-hidden="true" className="h-6 w-6 shrink-0" /> นำทางไปจุดรับใหม่
                </a>
              ) : null}
              <button type="button" onClick={props.onPickupSeen} className="min-h-14 w-full rounded-2xl border-2 border-slate-950 text-lg font-black">รับทราบ</button>
            </section>
          )}
          {toPickup && props.pickupNote && (
            <section aria-label="จุดสังเกต" className="rounded-2xl border border-amber-400/60 bg-amber-400/10 p-4">
              <div className="text-base text-amber-200">จุดสังเกต</div>
              <div className="mt-1 text-2xl font-black leading-snug text-white">{props.pickupNote}</div>
            </section>
          )}
          {toPickup && props.passengerLive && <PassengerLiveLine live={props.passengerLive} />}
          {to && !(props.pickupMoved && toPickup) && (
            <div className="flex gap-2">
              <a
                href={googleMapsNavUrl(to.lat, to.lng, props.motorcycle ? 'two-wheeler' : 'driving')}
                target="_blank"
                rel="noopener noreferrer"
                className="flex min-h-16 min-w-0 flex-1 items-center justify-center gap-2 rounded-2xl bg-white px-3 text-center text-lg font-black leading-tight text-emerald-900 active:scale-[0.98]"
              >
                <Navigation aria-hidden="true" className="h-6 w-6 shrink-0" />
                {toPickup ? 'นำทางไปจุดรับ (Google Maps)' : 'นำทางไปจุดส่ง (Google Maps)'}
              </a>
              <button type="button" onClick={copy} className="flex min-h-16 shrink-0 flex-col items-center justify-center gap-1 rounded-2xl border border-slate-600 px-3 text-sm font-bold text-slate-100">
                <Copy aria-hidden="true" className="h-5 w-5" /> คัดลอกพิกัด
              </button>
            </div>
          )}
          <StopCard label="จุดรับ" address={props.pickupAddress || 'ตามพิกัด GPS ผู้โดยสาร'} active={props.phase !== 'TO_DEST'} />
          <StopCard label="จุดส่ง" address={props.destinationAddress || 'ผู้โดยสารแจ้งเมื่อขึ้นรถ'} note={props.tripDistance && `~${props.tripDistance}`} active={props.phase === 'TO_DEST'} />
        </div>
        {props.sos}
        {props.offRoute && (
          <div role="alert" className="absolute inset-x-3 top-3 z-[1002] flex items-center gap-2 rounded-2xl bg-red-700 pl-4 text-white shadow-xl">
            <div className="min-w-0 flex-1 py-3 text-base font-bold">ออกนอกเส้นทาง {props.offRoute}</div>
            <button type="button" onClick={props.onDismissOffRoute} aria-label="ปิดการแจ้งเตือน" className="flex h-12 w-12 items-center justify-center"><X className="h-6 w-6" /></button>
          </div>
        )}
      </div>

      <div className="shrink-0 space-y-3 border-t border-slate-800 bg-slate-900 p-4">
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <div className="truncate text-lg font-bold">{props.passengerName || 'ผู้โดยสาร'}</div>
            <div className="truncate text-base text-slate-300">{props.message || 'เงินสด / โอน'}</div>
          </div>
          <button type="button" onClick={props.onChat} className="flex min-h-12 items-center gap-2 rounded-2xl bg-blue-700 px-4 text-base font-bold">
            <MessageCircle aria-hidden="true" className="h-5 w-5" /> แชท
          </button>
          {/* Once the passenger is on board the server no longer allows cancelling. */}
          {props.phase !== 'TO_DEST' && (
            <button type="button" onClick={props.onCancel} className="min-h-12 rounded-2xl border border-slate-600 px-4 text-base font-bold text-red-300">ยกเลิก</button>
          )}
        </div>
        <button type="button" onClick={props.onNext} className="min-h-16 w-full rounded-2xl bg-emerald-400 text-2xl font-black text-slate-950 active:scale-[0.98]">{code ? 'รหัสตรงกัน เริ่มเดินทาง' : phase.action}</button>
      </div>
    </div>
  );
}
