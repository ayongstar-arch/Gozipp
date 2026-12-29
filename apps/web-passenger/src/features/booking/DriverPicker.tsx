'use client';

import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, CheckCircle2, ChevronRight, Clock, CreditCard, QrCode, Search, Shirt, Star, Trash2, X } from 'lucide-react';
import { apiFetch } from '../../services/api';
import { useT } from '@/lib/i18n';
import type { FavoriteDriver } from './HomeView';

type DriverStatus = {
  id: string;
  status: 'AVAILABLE' | 'BUSY' | 'OFFLINE';
  profilePicUrl: string | null;
  vestNumber: string | null;
  rating: number;
  totalTrips: number;
  lastRideAt: string | null;
};

type Props = {
  selected: FavoriteDriver | null;
  favorites: FavoriteDriver[];
  suggested: FavoriteDriver[];
  onSelect: (driver: FavoriteDriver) => void;
  onRemove: (driverId: string) => void;
  onUseQueue: () => void;
  onClose: () => void;
};

/** The driver in a scanned QR: the short code, or the long id in QR codes printed earlier. */
const DRIVER_IN_QR = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\bD-[0-9A-F]{6}\b/i;
const displayName = (d: FavoriteDriver) => d.nickname || d.name;

const MotorbikeIcon = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>
    <path d="m18 14-1-3" />
    <path d="m3 9 6 2a2 2 0 0 1 2-2h2a2 2 0 0 1 1.99 1.81" />
    <path d="M8 17h3a1 1 0 0 0 1-1 6 6 0 0 1 6-6 1 1 0 0 0 1-1v-.75A5 5 0 0 0 17 5" />
    <circle cx="19" cy="17" r="3" />
    <circle cx="5" cy="17" r="3" />
  </svg>
);

/** Decorative rider helmet over a city skyline. */
const HeaderArt = () => (
  <svg viewBox="0 0 200 120" aria-hidden="true" className="absolute right-0 top-0 h-32 w-52 pointer-events-none">
    <defs>
      <linearGradient id="dp-shell" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#0f5a47" />
        <stop offset="1" stopColor="#04161c" />
      </linearGradient>
      <linearGradient id="dp-visor" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#5dffb9" stopOpacity=".75" />
        <stop offset=".6" stopColor="#06303a" />
      </linearGradient>
    </defs>
    <path d="M0 96V70h12V52h14v24h10V40h12v30h12V58h14v38z" fill="#00e58b" opacity=".09" />
    <path d="M94 74c0-36 26-58 62-58 24 0 40 10 50 26v66h-74c-22 0-38-12-38-34z" fill="url(#dp-shell)" stroke="#00e58b" strokeOpacity=".6" strokeWidth="1.5" />
    <path d="M97 62c18-12 48-18 78-14 6 1 8 6 6 11l-7 19c-2 5-6 7-11 7-26 0-50-4-66-11-1-4-1-8 0-12z" fill="url(#dp-visor)" stroke="#7dffc8" strokeOpacity=".55" />
    <path d="M112 34c12-9 28-13 46-12" fill="none" stroke="#b6ffe0" strokeOpacity=".5" strokeWidth="2" strokeLinecap="round" />
  </svg>
);

function Avatar({ url, name }: { url?: string | null; name: string }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [url]);
  return (
    <div className="h-14 w-14 max-[349px]:h-10 max-[349px]:w-10 shrink-0 overflow-hidden rounded-2xl border border-[#00e58b]/60 bg-[#0c3a33] flex items-center justify-center text-2xl font-bold text-[#7dffc8]">
      {url && !broken ? (
        <img src={url} alt="" className="h-full w-full object-cover" onError={() => setBroken(true)} />
      ) : (
        <span aria-hidden="true">{name.replace(/^พี่/, '').match(/[ก-ฮA-Za-z0-9]/)?.[0] || '?'}</span>
      )}
    </div>
  );
}

/** Reads a driver's QR (a link with ?ref=<driver code>) with the browser's own QR reader. */
function QrScanner({ onFound, onClose }: { onFound: (driverId: string) => void; onClose: () => void }) {
  const t = useT();
  const videoRef = useRef<HTMLVideoElement>(null);
  const foundRef = useRef(onFound);
  foundRef.current = onFound;
  const [problem, setProblem] = useState<'' | 'UNSUPPORTED' | 'CAMERA' | 'NOT_DRIVER'>('');

  useEffect(() => {
    let stopped = false;
    let stream: MediaStream | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const Detector = (window as any).BarcodeDetector;

    const start = async () => {
      if (!Detector || !navigator.mediaDevices?.getUserMedia) return setProblem('UNSUPPORTED');
      let detector: any;
      try {
        detector = new Detector({ formats: ['qr_code'] });
      } catch {
        return setProblem('UNSUPPORTED');
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        if (stopped || !videoRef.current) return stream.getTracks().forEach((track) => track.stop());
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      } catch {
        if (!stopped) setProblem('CAMERA');
        return;
      }
      const scan = async () => {
        if (stopped || !videoRef.current) return;
        try {
          const [code] = await detector.detect(videoRef.current);
          if (stopped) return;
          if (code) {
            const id = String(code.rawValue).match(DRIVER_IN_QR)?.[0];
            if (id) return foundRef.current(id);
            setProblem('NOT_DRIVER');
          }
        } catch {
          // A frame that cannot be read yet: try the next one.
        }
        timer = setTimeout(scan, 300);
      };
      void scan();
    };
    void start();

    return () => {
      stopped = true;
      clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  const noCamera = problem === 'UNSUPPORTED' || problem === 'CAMERA';
  return (
    <div role="dialog" aria-modal="true" aria-label={t('สแกน QR คนขับ')} className="absolute inset-0 z-10 flex flex-col bg-[#04121b]">
      <div className="flex items-center justify-between p-4">
        <h3 className="text-lg font-bold text-white">{t('สแกน QR คนขับ')}</h3>
        <button onClick={onClose} aria-label={t('ปิด')} className="flex h-11 w-11 items-center justify-center rounded-full bg-white/10 text-white active:scale-95">
          <X className="h-5 w-5" />
        </button>
      </div>
      <div className="flex flex-1 flex-col items-center justify-center gap-5 px-6 pb-8 text-center">
        {!noCamera && (
          <div className="aspect-square w-full max-w-[300px] overflow-hidden rounded-3xl border-2 border-[#00e58b] bg-black">
            <video ref={videoRef} muted playsInline className="h-full w-full object-cover" />
          </div>
        )}
        <p role="status" className="text-base text-slate-200">
          {problem === 'UNSUPPORTED'
            ? t('เบราว์เซอร์นี้สแกนในแอปไม่ได้ ให้เปิดแอปกล้องของเครื่องแล้วส่องที่ QR ของพี่วิน')
            : problem === 'CAMERA'
              ? t('เปิดกล้องไม่ได้ กรุณาอนุญาตให้ใช้กล้อง หรือใช้แอปกล้องของเครื่องส่องที่ QR')
              : problem === 'NOT_DRIVER'
                ? t('QR นี้ไม่ใช่ของพี่วิน GOZIPP ลองส่องใหม่อีกครั้ง')
                : t('ส่องกล้องไปที่ QR ของพี่วิน')}
        </p>
      </div>
    </div>
  );
}

export default function DriverPicker({ selected, favorites, suggested, onSelect, onRemove, onUseQueue, onClose }: Props) {
  const t = useT();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<FavoriteDriver[] | null>(null); // null = still searching
  const [searchFailed, setSearchFailed] = useState(false);
  const [statuses, setStatuses] = useState<Record<string, DriverStatus>>({});
  const [editing, setEditing] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState(false);
  const q = query.trim();

  useEffect(() => {
    setResults(null);
    setSearchFailed(false);
    if (!q) return;
    let stale = false;
    const timer = setTimeout(() => {
      apiFetch(`/api/v1/passenger/drivers/search?q=${encodeURIComponent(q)}`)
        .then((res) => !stale && setResults(Array.isArray(res) ? res : []))
        .catch(() => {
          if (stale) return;
          setSearchFailed(true);
          setResults([]);
        });
    }, 300);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [q]);

  // Live status of the saved drivers, refreshed while the screen is open.
  const ids = favorites.slice(0, 20).map((d) => d.id).join(',');
  useEffect(() => {
    if (!ids) return;
    let stale = false;
    const load = () =>
      apiFetch(`/api/v1/passenger/drivers/status?ids=${encodeURIComponent(ids)}`)
        .then((res: DriverStatus[]) => {
          if (!stale && Array.isArray(res)) setStatuses(Object.fromEntries(res.map((s) => [s.id, s])));
        })
        .catch(() => !stale && setStatuses({})); // never keep showing an old "available"
    void load();
    const timer = setInterval(load, 30000);
    return () => {
      stale = true;
      clearInterval(timer);
    };
  }, [ids]);

  const handleScanned = async (driverId: string) => {
    setScanning(false);
    setScanError(false);
    try {
      const res = await apiFetch(`/api/v1/passenger/drivers/search?q=${encodeURIComponent(driverId)}`);
      if (Array.isArray(res) && res[0]) return onSelect(res[0]);
    } catch {}
    setScanError(true);
  };

  const lastRideText = (iso: string) => {
    const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const days = Math.round((startOfDay(new Date()) - startOfDay(new Date(iso))) / 86400000);
    if (days <= 0) return t('ใช้บริการล่าสุดวันนี้');
    if (days === 1) return t('ใช้บริการล่าสุดเมื่อวานนี้');
    return `${t('ใช้ล่าสุด')} ${days} ${t('วันก่อน')}`;
  };

  const renderStatus = (s?: DriverStatus) => {
    if (!s) return null;
    const last = s.lastRideAt ? lastRideText(s.lastRideAt) : '';
    if (s.status === 'AVAILABLE') {
      return (
        <>
          <span className="inline-flex items-center gap-1 rounded-full border border-[#00e58b]/40 bg-[#00e58b]/15 whitespace-nowrap px-1.5 py-1 text-[11px] font-semibold text-[#5dffb9]">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> {t('พร้อมให้บริการ')}
          </span>
          <span className="flex items-center gap-1.5 pl-1 text-xs text-slate-300">
            <span className="h-1.5 w-1.5 rounded-full bg-[#00e58b]" /> {t('ออนไลน์ตอนนี้')}
          </span>
        </>
      );
    }
    const state = s.status === 'BUSY' ? t('กำลังรับงานอยู่') : t('ออฟไลน์');
    return (
      <>
        <span className="inline-flex items-center gap-1 rounded-2xl border border-sky-400/30 bg-sky-400/10 px-1.5 py-1 text-[11px] font-medium leading-tight text-sky-100">
          <Clock className="h-3.5 w-3.5 shrink-0" /> {last || state}
        </span>
        {last && (
          <span className="flex items-center gap-1.5 pl-1 text-xs text-slate-300">
            <span className={`h-1.5 w-1.5 rounded-full ${s.status === 'BUSY' ? 'bg-amber-400' : 'bg-slate-500'}`} /> {state}
          </span>
        )}
      </>
    );
  };

  const renderDriver = (d: FavoriteDriver, saved: boolean) => {
    const live = statuses[d.id];
    const isSelected = selected?.id === d.id;
    const removing = saved && editing;
    const rating = live?.rating ?? d.rating;
    const trips = live?.totalTrips ?? d.totalTrips;
    const vest = live ? live.vestNumber : d.vestNumber;
    const status = saved ? renderStatus(live) : null;
    return (
      <li
        key={d.id}
        className={`flex items-stretch rounded-2xl border bg-gradient-to-br from-[#0f2a37] to-[#081a25] ${isSelected ? 'border-[#00e58b]' : 'border-slate-600/50'}`}
      >
        <button
          onClick={() => onSelect(d)}
          aria-pressed={isSelected}
          className="flex min-w-0 flex-1 items-center gap-2.5 rounded-2xl p-2.5 text-left transition-transform active:scale-[0.99]"
        >
          <Avatar url={live?.profilePicUrl} name={displayName(d)} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-base font-bold leading-snug text-white">{displayName(d)}</span>
            <span className="mt-0.5 flex items-center gap-1.5 text-xs text-slate-200">
              {vest && (
                <>
                  <Shirt className="h-3.5 w-3.5 shrink-0 text-slate-300" />
                  <span className="truncate">{t('วินเบอร์')} {vest}</span>
                </>
              )}
              {!vest && <Star className="h-3.5 w-3.5 shrink-0 fill-amber-400 text-amber-400" />}
              {!vest && <span className="truncate">{trips ? `${Number(rating ?? 5).toFixed(1)} (${trips})` : t('คนขับใหม่')}</span>}
            </span>
            <span className="mt-0.5 flex items-center gap-1.5 text-xs text-slate-200">
              <CreditCard className="h-3.5 w-3.5 shrink-0 text-slate-300" />
              <span className="truncate">{d.plate}</span>
            </span>
          </span>
          {status && !removing && (
            <span className="flex w-[112px] shrink-0 flex-col items-start gap-1 border-l border-slate-500/30 pl-2">{status}</span>
          )}
          {!removing && (
            <span className={`flex max-[349px]:hidden h-6 w-6 shrink-0 items-center justify-center rounded-full ${isSelected ? 'bg-[#00e58b] text-[#041a12]' : 'bg-white/10 text-slate-100'}`}>
              {isSelected ? <CheckCircle2 className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
            </span>
          )}
        </button>
        {removing && (
          <button
            onClick={() => onRemove(d.id)}
            aria-label={`${t('ลบออกจากรายการ')} ${displayName(d)}`}
            className="flex w-12 shrink-0 items-center justify-center rounded-r-2xl bg-rose-500/15 text-rose-300 active:bg-rose-500/30"
          >
            <Trash2 className="h-5 w-5" />
          </button>
        )}
      </li>
    );
  };

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="driver-picker-title" className="absolute inset-0 z-50 flex flex-col overflow-hidden bg-gradient-to-b from-[#061a24] to-[#04121b] animate-in fade-in">
      <div className="relative min-h-0 flex-1 space-y-3 overflow-y-auto px-4 pb-4 pt-[max(0.75rem,env(safe-area-inset-top))]">
        <HeaderArt />
        <header className="relative flex items-start gap-1">
          <button onClick={onClose} aria-label={t('กลับ')} className="-ml-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white active:bg-white/10">
            <ArrowLeft className="h-6 w-6" />
          </button>
          <div className="min-w-0 pt-1">
            <h2 id="driver-picker-title" className="text-[26px] font-bold leading-tight text-white">{t('เลือกวินขาประจำ')}</h2>
            <p className="mt-1 max-w-[195px] text-sm text-slate-200">{t('เลือกพี่วินที่คุณคุ้นเคย หรือค้นหาจากชื่อ/เบอร์เสื้อ')}</p>
          </div>
        </header>

        <div className="relative flex items-center gap-2.5 rounded-2xl border border-[#00e58b]/35 bg-gradient-to-r from-[#0d3238] to-[#08202b] p-2.5">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[#00e58b]/30 bg-[#00e58b]/15 text-[#5dffb9]">
            <MotorbikeIcon className="h-6 w-6" />
          </span>
          <p className="min-w-0 flex-1 text-sm text-slate-100">
            {t('สถานะปัจจุบัน:')} <strong className="font-bold text-white">{selected ? displayName(selected) : t('วินทั่วไปตามคิว')}</strong>
          </p>
          {selected ? (
            <button onClick={onUseQueue} className="min-h-[44px] shrink-0 rounded-full border border-slate-500/60 px-3 text-sm font-semibold text-slate-100 active:bg-white/10">
              {t('ล้างการเลือก')}
            </button>
          ) : (
            <span className="shrink-0 rounded-full border border-[#00e58b]/50 bg-[#00e58b]/15 whitespace-nowrap px-2.5 py-1 text-xs font-semibold text-[#5dffb9]">Fair Queue</span>
          )}
        </div>

        <section className="space-y-2">
          <label htmlFor="driver-search" className="flex items-center gap-2 text-sm font-semibold text-white">
            <Search className="h-4 w-4 shrink-0 text-amber-400" /> {t('ค้นหาพี่วิน (เบอร์เสื้อ, ชื่อ หรือ ทะเบียน)')}
          </label>
          <div className="relative">
            <Search className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-300" />
            <input
              id="driver-search"
              type="search"
              enterKeyHint="search"
              autoComplete="off"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('เช่น พี่สมชาย, วินเบอร์ 12, 1กข 1234')}
              className="h-12 w-full rounded-2xl border border-slate-500/60 bg-[#0e2433] pl-12 pr-4 text-base text-white placeholder-slate-400 outline-none focus:border-[#00e58b]"
            />
          </div>
          {q && (
            <div aria-live="polite">
              {results === null ? (
                <p className="py-2 text-center text-sm text-slate-300">{t('กำลังค้นหาข้อมูลคนขับ...')}</p>
              ) : results.length > 0 ? (
                <ul className="space-y-2">{results.map((d) => renderDriver(d, false))}</ul>
              ) : (
                <p className="py-2 text-center text-sm text-slate-300">
                  {searchFailed ? t('ค้นหาไม่สำเร็จ กรุณาลองใหม่') : t('ไม่พบคนขับที่ตรงกับข้อความที่ค้นหา')}
                </p>
              )}
            </div>
          )}
        </section>

        {!q && (
          <section className="space-y-2">
            <div className="flex min-h-[44px] items-center justify-between">
              <h3 className="flex items-center gap-2 text-base font-bold text-white">
                <Star className="h-5 w-5 fill-amber-400 text-amber-400" /> {t('วินขาประจำที่คุณบันทึกไว้')} ({favorites.length})
              </h3>
              {favorites.length > 0 && (
                <button onClick={() => setEditing((v) => !v)} className="min-h-[44px] px-2 text-sm font-semibold text-[#5dffb9]">
                  {editing ? t('เสร็จ') : t('แก้ไข')}
                </button>
              )}
            </div>
            {favorites.length > 0 ? (
              <ul className="space-y-2">{favorites.map((d) => renderDriver(d, true))}</ul>
            ) : (
              <p className="rounded-2xl border border-dashed border-slate-600 p-4 text-center text-sm text-slate-300">
                {t('คุณยังไม่มีรายชื่อวินขาประจำ')}
                <br />
                {t('สแกน QR Code คนขับ หรือ ค้นหาจากรหัสเพื่อบันทึก')}
              </p>
            )}
          </section>
        )}

        {!q && favorites.length === 0 && suggested.length > 0 && (
          <section className="space-y-2">
            <h3 className="text-sm font-semibold text-slate-200">{t('แนะนำพี่วินเรตติ้งดี')}</h3>
            <ul className="space-y-2">{suggested.slice(0, 3).map((d) => renderDriver(d, false))}</ul>
          </section>
        )}
      </div>

      <footer className="shrink-0 border-t border-white/5 bg-[#04121b] px-4 pb-1 pt-3">
        {scanError && <p role="alert" className="pb-2 text-center text-sm text-amber-300">{t('ไม่พบพี่วินจาก QR นี้ กรุณาลองใหม่')}</p>}
        <button
          onClick={onUseQueue}
          className="flex h-[52px] w-full items-center justify-center gap-3 rounded-2xl bg-gradient-to-r from-[#6dffb4] to-[#2fe08a] text-lg font-bold text-[#04211a] shadow-[0_0_24px_rgba(0,229,139,0.25)] transition-transform active:scale-[0.98]"
        >
          <MotorbikeIcon className="h-7 w-7" /> {t('ใช้วินทั่วไปตามคิว')}
        </button>
        <button onClick={() => setScanning(true)} className="flex min-h-[44px] w-full items-center justify-center gap-2 text-sm font-medium text-[#7dffc8]">
          <QrCode className="h-5 w-5" /> {t('สแกน QR คนขับเพื่อเพิ่มรายการโปรด')} <ChevronRight className="h-4 w-4" />
        </button>
      </footer>

      {scanning && <QrScanner onFound={handleScanned} onClose={() => setScanning(false)} />}
    </div>
  );
}
