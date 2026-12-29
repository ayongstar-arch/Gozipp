'use client';

import React, { useEffect, useState } from 'react';
import { Bell, Car, ChevronRight, Flame, Gift, QrCode, Star, UserRound } from 'lucide-react';

interface HeaderProps {
  name: string;
  plate?: string;
  photoUrl?: string | null;
  online: boolean;
  onSound: () => void;
  onVehicle: () => void;
}

function Header({ name, plate, photoUrl, online, onSound, onVehicle }: HeaderProps) {
  const iconButton = 'flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-slate-700 bg-slate-800 text-slate-100 active:scale-95';
  return (
    <header className="flex shrink-0 items-center gap-3 border-b border-slate-800 bg-slate-900 px-4 py-3">
      <div className={`flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-full border-2 bg-slate-800 text-lg font-bold ${online ? 'border-emerald-500' : 'border-slate-600'}`}>
        {photoUrl ? <img src={photoUrl} alt="" className="h-full w-full object-cover" /> : name[0]}
      </div>
      <div className="min-w-0 flex-1 text-left">
        <div className="truncate text-lg font-bold leading-tight text-white">{name}</div>
        <div className="truncate text-sm text-slate-300">
          <span className={online ? 'font-semibold text-emerald-400' : 'font-semibold text-slate-300'}>
            {online ? '● ออนไลน์' : '○ พักงานอยู่'}
          </span>
          {plate && <> · {plate}</>}
        </div>
      </div>
      <button type="button" onClick={onSound} aria-label="ตั้งค่าเสียงแจ้งเตือน" className={iconButton}><Bell className="h-6 w-6" /></button>
      <button type="button" onClick={onVehicle} aria-label="รถและบริการ" className={iconButton}><Car className="h-6 w-6" /></button>
    </header>
  );
}

function Stats({ rating, trips, onOpen }: { rating?: number; trips?: number; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className="flex min-h-16 w-full items-center rounded-2xl border border-slate-800 bg-slate-900 px-4 text-left">
      <span className="flex flex-1 items-center gap-2 text-xl font-bold">
        <Star aria-hidden="true" className="h-5 w-5 fill-amber-400 text-amber-400" />
        {(rating ?? 5).toFixed(1)}
      </span>
      <span className="flex-1 text-xl font-bold">
        {(trips ?? 0).toLocaleString()} <span className="text-sm font-normal text-slate-300">เที่ยว</span>
      </span>
      <ChevronRight aria-hidden="true" className="h-5 w-5 text-slate-400" />
    </button>
  );
}

/** Ticks once a second on its own, so the rest of the app does not re-render. */
function WaitTime({ since }: { since?: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - (since || now)) / 1000));
  return <>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</>;
}

interface OnlineHomeProps extends Omit<HeaderProps, 'online'> {
  queue: { status: string; winName: string; position: number | null; totalDrivers: number };
  joinedAt?: number;
  rating?: number;
  trips?: number;
  feeNote: string;
  onScore: () => void;
  onHeatmap: () => void;
  onStats: () => void;
  onStop: () => void;
}

export function OnlineHome({ queue, joinedAt, rating, trips, feeNote, onScore, onHeatmap, onStats, onStop, ...header }: OnlineHomeProps) {
  const roaming = queue.status === 'ROAMING';
  return (
    <div className="flex h-full flex-col">
      <Header {...header} online />
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
        <section aria-label="ตำแหน่งคิว" className="rounded-3xl border border-emerald-700 bg-slate-900 p-5">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="text-base text-slate-300">{roaming ? 'รูปแบบการรับงาน' : 'คิวของคุณ'}</div>
              <div className={`font-black leading-tight text-white ${roaming ? 'text-4xl' : 'text-7xl'}`}>
                {roaming ? 'รับงานอิสระ' : queue.position ?? '–'}
              </div>
              <div className="mt-1 text-base text-slate-300">
                {roaming ? 'ไม่ได้อยู่ในคิววิน' : `จาก ${queue.totalDrivers} คัน · ${queue.winName}`}
              </div>
            </div>
            <div className="shrink-0 text-right">
              <div className="text-base text-slate-300">รอมาแล้ว</div>
              <div className="font-mono text-2xl font-bold text-emerald-400"><WaitTime since={joinedAt} /></div>
            </div>
          </div>
          <button type="button" onClick={onScore} className="mt-4 flex min-h-12 w-full items-center justify-between rounded-2xl bg-slate-800 px-4 text-base font-semibold">
            คะแนนคิวของคุณ <ChevronRight aria-hidden="true" className="h-5 w-5 text-slate-400" />
          </button>
        </section>

        <div role="status" className="flex items-center gap-3 rounded-2xl bg-emerald-950 px-4 py-3">
          <span className="relative flex h-3 w-3 shrink-0">
            <span className="absolute h-full w-full animate-ping rounded-full bg-emerald-400" />
            <span className="h-3 w-3 rounded-full bg-emerald-400" />
          </span>
          <div>
            <div className="text-lg font-bold text-white">กำลังหางานให้คุณ</div>
            <div className="text-sm text-emerald-100">เปิดหน้านี้ค้างไว้ มีงานเข้าจะมีเสียงเตือน</div>
          </div>
        </div>

        <button type="button" onClick={onHeatmap} className="flex min-h-14 w-full items-center gap-3 rounded-2xl border border-slate-700 bg-slate-800 px-4 text-lg font-bold">
          <Flame aria-hidden="true" className="h-6 w-6 text-orange-400" /> ดูจุดที่มีผู้โดยสารเยอะ
          <ChevronRight aria-hidden="true" className="ml-auto h-5 w-5 text-slate-400" />
        </button>
        <Stats rating={rating} trips={trips} onOpen={onStats} />
        <p className="text-center text-sm text-slate-300">{feeNote}</p>
      </div>
      <div className="shrink-0 border-t border-slate-800 bg-slate-900 p-4">
        <button type="button" onClick={onStop} className="min-h-16 w-full rounded-2xl border-2 border-red-500 text-xl font-bold text-red-300 active:bg-red-950">
          พักงาน
        </button>
      </div>
    </div>
  );
}

interface OfflineHomeProps extends Omit<HeaderProps, 'online'> {
  winName: string;
  rating?: number;
  trips?: number;
  feeNote: string;
  onStats: () => void;
  onQr: () => void;
  onRewards: () => void;
  onAccount: () => void;
  onStart: () => void;
}

export function OfflineHome({ winName, rating, trips, feeNote, onStats, onQr, onRewards, onAccount, onStart, ...header }: OfflineHomeProps) {
  return (
    <div className="flex h-full flex-col">
      <Header {...header} online={false} />
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
        <section className="rounded-3xl border border-slate-800 bg-slate-900 p-6 text-center">
          <h1 className="text-3xl font-black text-white">พร้อมเริ่มงานไหม?</h1>
          <p className="mt-2 text-base text-slate-300">กด “เริ่มงาน” เพื่อรับผู้โดยสาร</p>
          <p className="mt-1 text-base text-slate-300">วินของคุณ: {winName}</p>
        </section>
        <Stats rating={rating} trips={trips} onOpen={onStats} />
        <button type="button" onClick={onQr} className="flex min-h-14 w-full items-center gap-3 rounded-2xl border border-slate-700 bg-slate-800 px-4 text-lg font-bold">
          <QrCode aria-hidden="true" className="h-6 w-6 text-emerald-400" /> QR ชวนผู้โดยสาร
          <ChevronRight aria-hidden="true" className="ml-auto h-5 w-5 text-slate-400" />
        </button>
        <button type="button" onClick={onRewards} className="flex min-h-14 w-full items-center gap-3 rounded-2xl border border-slate-700 bg-slate-800 px-4 text-lg font-bold">
          <Gift aria-hidden="true" className="h-6 w-6 text-amber-300" /> แลกของรางวัล
          <ChevronRight aria-hidden="true" className="ml-auto h-5 w-5 text-slate-400" />
        </button>
        <button type="button" onClick={onAccount} className="flex min-h-14 w-full items-center gap-3 rounded-2xl border border-slate-700 bg-slate-800 px-4 text-lg font-bold">
          <UserRound aria-hidden="true" className="h-6 w-6 text-sky-400" /> บัญชีและ PIN
          <ChevronRight aria-hidden="true" className="ml-auto h-5 w-5 text-slate-400" />
        </button>
        <p className="text-center text-sm text-slate-300">{feeNote}</p>
      </div>
      <div className="shrink-0 border-t border-slate-800 bg-slate-900 p-4">
        <button type="button" onClick={onStart} className="min-h-16 w-full rounded-2xl bg-emerald-400 text-2xl font-black text-slate-950 active:scale-[0.98]">
          เริ่มงาน
        </button>
      </div>
    </div>
  );
}
