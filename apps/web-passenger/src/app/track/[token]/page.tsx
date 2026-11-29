'use client';
/**
 * /track/[token] — Public live trip tracking page for family & friends.
 * No login, no app install. Polls the read-only share endpoint every 5 seconds.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useParams } from 'next/navigation';

const SharedTripMap = dynamic(() => import('@/components/SharedTripMap'), {
  ssr: false,
  loading: () => (
    <div className="w-full h-full bg-[#0b1220] flex items-center justify-center text-slate-400 text-sm">
      กำลังโหลดแผนที่...
    </div>
  ),
});

interface SharedTrip {
  status: string;
  isActive: boolean;
  serviceType: string;
  driver: { firstName: string; plate: string | null; rating: number } | null;
  driverLocation: { lat: number; lng: number; updatedAt: string | null } | null;
  pickup: { lat: number; lng: number; address: string | null };
  destination: { lat: number; lng: number; address: string } | null;
  serverTime: string;
}

const POLL_MS = 5000;

const STATUS_TEXT: Record<string, { label: string; color: string; icon: string }> = {
  SEARCHING: { label: 'กำลังหาคนขับ', color: 'text-sky-300', icon: '🔎' },
  ACCEPTED: { label: 'คนขับกำลังไปรับ', color: 'text-blue-300', icon: '🚗' },
  DRIVER_ARRIVED: { label: 'คนขับถึงจุดรับแล้ว', color: 'text-amber-300', icon: '📍' },
  IN_PROGRESS: { label: 'กำลังเดินทางไปจุดหมาย', color: 'text-emerald-300', icon: '🛣️' },
  COMPLETED: { label: 'ถึงจุดหมายเรียบร้อยแล้ว', color: 'text-emerald-300', icon: '🏁' },
  CANCELLED: { label: 'การเดินทางถูกยกเลิก', color: 'text-red-300', icon: '✖️' },
};

const ago = (iso: string | null, nowIso: string) => {
  if (!iso) return null;
  const sec = Math.max(0, Math.round((new Date(nowIso).getTime() - new Date(iso).getTime()) / 1000));
  if (sec < 60) return `${sec} วินาทีที่แล้ว`;
  return `${Math.round(sec / 60)} นาทีที่แล้ว`;
};

export default function PublicTrackPage() {
  const params = useParams<{ token: string }>();
  const token = typeof params?.token === 'string' ? params.token : '';
  const [trip, setTrip] = useState<SharedTrip | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastOk, setLastOk] = useState<number | null>(null);
  const stopped = useRef(false);

  const load = useCallback(async () => {
    if (!token || stopped.current) return;
    try {
      const res = await fetch(`/api/v1/public/track/${encodeURIComponent(token)}`, { cache: 'no-store' });
      if (res.status === 404) {
        setError('ลิงก์นี้ไม่ถูกต้องหรือหมดอายุแล้ว');
        stopped.current = true;
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      const data: SharedTrip = await res.json();
      setTrip(data);
      setError(null);
      setLastOk(Date.now());
      if (!data.isActive) stopped.current = true; // trip finished: stop polling
    } catch {
      // Keep last known data; show a soft connectivity notice
      setError((prev) => prev ?? 'การเชื่อมต่อขัดข้อง กำลังลองใหม่...');
    }
  }, [token]);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  const isTaxi = trip?.serviceType === 'TAXI';
  const st = STATUS_TEXT[trip?.status || ''] || { label: trip?.status || '...', color: 'text-slate-300', icon: 'ℹ️' };
  const phase: 'TO_PICKUP' | 'TO_DEST' | 'NONE' =
    trip?.status === 'IN_PROGRESS' ? 'TO_DEST' : trip?.status === 'ACCEPTED' ? 'TO_PICKUP' : 'NONE';
  const fatal = !trip && error === 'ลิงก์นี้ไม่ถูกต้องหรือหมดอายุแล้ว';

  return (
    <div className="h-[100dvh] w-full flex flex-col bg-[#04070B] text-white">
      {/* Header */}
      <header className="px-4 py-3 flex items-center justify-between border-b border-white/5 bg-[#070d14]">
        <div className="flex items-center gap-2">
          <img src="/logo-gozipp.png" alt="GOZIPP" className="w-8 h-8 object-contain" />
          <div>
            <div className="text-sm font-black tracking-tight">GOZIPP Live Trip</div>
            <div className="text-[10px] text-slate-400">ติดตามการเดินทางแบบสด · ไม่ต้องโหลดแอป</div>
          </div>
        </div>
        {trip?.isActive && (
          <span className="text-[10px] font-bold text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 px-2 py-1 rounded-full flex items-center gap-1">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" /> LIVE
          </span>
        )}
      </header>

      {fatal ? (
        <div className="flex-1 flex flex-col items-center justify-center text-center p-8">
          <div className="text-5xl mb-4">🔗</div>
          <h1 className="text-lg font-black mb-1">ลิงก์ไม่ถูกต้องหรือหมดอายุแล้ว</h1>
          <p className="text-sm text-slate-400 max-w-xs">
            ลิงก์ติดตามการเดินทางมีอายุ 6 ชั่วโมง กรุณาขอให้ผู้โดยสารแชร์ลิงก์ใหม่อีกครั้ง
          </p>
        </div>
      ) : (
        <>
          {/* Map */}
          <div className="flex-1 relative">
            {trip ? (
              <SharedTripMap
                pickup={trip.pickup}
                destination={trip.destination}
                driver={trip.driverLocation}
                serviceType={trip.serviceType}
                phase={phase}
              />
            ) : (
              <div className="w-full h-full flex items-center justify-center text-slate-400 text-sm">
                กำลังโหลดข้อมูลการเดินทาง...
              </div>
            )}
            {error && trip && (
              <div className="absolute top-3 left-3 right-3 z-[500] bg-amber-950/90 border border-amber-500/40 text-amber-200 text-xs rounded-xl px-3 py-2">
                {error}
              </div>
            )}
          </div>

          {/* Info sheet */}
          {trip && (
            <div className="bg-[#0a1520] border-t border-white/5 rounded-t-3xl -mt-4 relative z-[500] p-5 space-y-4">
              <div className="flex items-center gap-3">
                <span className="text-2xl">{st.icon}</span>
                <div className="min-w-0">
                  <div className={`text-base font-black ${st.color}`}>{st.label}</div>
                  {trip.driverLocation?.updatedAt && trip.isActive && (
                    <div className="text-[11px] text-slate-500">
                      ตำแหน่งรถอัปเดต {ago(trip.driverLocation.updatedAt, trip.serverTime)}
                    </div>
                  )}
                </div>
              </div>

              {trip.driver && (
                <div className="flex items-center justify-between bg-white/5 border border-white/10 rounded-2xl p-3">
                  <div className="min-w-0">
                    <div className="text-[10px] uppercase tracking-wider text-slate-500 font-bold">
                      {isTaxi ? 'คนขับแท็กซี่' : 'พี่วิน'}
                    </div>
                    <div className="text-base font-black truncate">{trip.driver.firstName}</div>
                    <div className="text-xs text-amber-400 font-bold">⭐ {trip.driver.rating.toFixed(1)}</div>
                  </div>
                  {trip.driver.plate && (
                    <div
                      className={`shrink-0 px-3 py-1.5 rounded-xl border-2 border-slate-900 text-slate-950 text-center ${
                        isTaxi ? 'bg-amber-400' : 'bg-white'
                      }`}
                    >
                      <div className="text-[9px] font-extrabold opacity-80 leading-none">ทะเบียนรถ</div>
                      <div className="text-lg font-black font-mono leading-tight">{trip.driver.plate}</div>
                    </div>
                  )}
                </div>
              )}

              <div className="space-y-2 text-sm">
                <div className="flex gap-2">
                  <span>📍</span>
                  <div className="min-w-0">
                    <div className="text-[10px] text-slate-500 font-bold">จุดรับ</div>
                    <div className="truncate text-slate-200">{trip.pickup.address || 'ตามหมุดบนแผนที่'}</div>
                  </div>
                </div>
                <div className="flex gap-2">
                  <span>🏁</span>
                  <div className="min-w-0">
                    <div className="text-[10px] text-slate-500 font-bold">จุดหมาย</div>
                    <div className="truncate text-slate-200">
                      {trip.destination?.address || 'ผู้โดยสารแจ้งคนขับเมื่อขึ้นรถ'}
                    </div>
                  </div>
                </div>
              </div>

              <div className="text-[10px] text-slate-500 text-center leading-relaxed">
                หน้านี้แสดงเฉพาะข้อมูลที่จำเป็นเพื่อความปลอดภัย ไม่แสดงเบอร์โทรหรือข้อมูลส่วนตัว
                <br />
                หากมีเหตุฉุกเฉิน โทร 191 (ตำรวจ) หรือ 1584 (กรมการขนส่งทางบก)
                {lastOk && !trip.isActive && <><br />การเดินทางสิ้นสุดแล้ว · หยุดอัปเดตอัตโนมัติ</>}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
