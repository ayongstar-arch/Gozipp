'use client';

import React, { useEffect, useState } from 'react';
import { Bike, Calendar, CalendarCheck, Check, ChevronLeft, ChevronRight, Clock, Home, Info, MapPin, Timer, Zap } from 'lucide-react';
import { useLangStore, useT } from '@/lib/i18n';

type Props = {
  scheduledAt: string | null;
  onConfirm: (date: Date) => void;
  onClear: () => void;
  onClose: () => void;
};

const PRESETS = [
  { minutes: 15, label: '+15 นาที', Icon: Zap },
  { minutes: 30, label: '+30 นาที', Icon: Timer },
  { minutes: 60, label: '+1 ชั่วโมง', Icon: Clock },
  { minutes: 120, label: '+2 ชั่วโมง', Icon: Clock },
];

const pad = (n: number) => String(n).padStart(2, '0');
const dateValue = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const timeValue = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** First suggestion for a hand-picked time: the next half hour that is at least 30 minutes away. */
function suggestedTime() {
  const d = new Date(Date.now() + 30 * 60000);
  d.setMinutes(d.getMinutes() <= 30 ? 30 : 60, 0, 0);
  return d;
}

/** Night city, elevated train and a win rider seen from behind. */
const HeroArt = () => (
  <svg viewBox="0 0 375 190" preserveAspectRatio="xMidYMid slice" aria-hidden="true" className="absolute inset-0 h-full w-full">
    <defs>
      <linearGradient id="sp-sky" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#051620" />
        <stop offset="1" stopColor="#0f3b4b" />
      </linearGradient>
      <linearGradient id="sp-vest" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#1fc77e" />
        <stop offset="1" stopColor="#067048" />
      </linearGradient>
      <linearGradient id="sp-cal" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#f4fbff" />
        <stop offset="1" stopColor="#a9c9e6" />
      </linearGradient>
      <linearGradient id="sp-fade" x1="0" y1="0" x2="0" y2="1">
        <stop offset=".55" stopColor="#04121b" stopOpacity="0" />
        <stop offset="1" stopColor="#04121b" />
      </linearGradient>
      <linearGradient id="sp-text" x1="0" y1="0" x2="1" y2="0">
        <stop offset=".45" stopColor="#051620" stopOpacity=".85" />
        <stop offset=".85" stopColor="#051620" stopOpacity="0" />
      </linearGradient>
      <radialGradient id="sp-glow">
        <stop offset="0" stopColor="#2ff0a0" stopOpacity=".35" />
        <stop offset="1" stopColor="#2ff0a0" stopOpacity="0" />
      </radialGradient>
    </defs>
    <rect width="375" height="190" fill="url(#sp-sky)" />
    <g fill="#1b5266" opacity=".55">
      <path d="M176 120V52h20v68zM202 120V30h16v90zM224 120V60h24v60zM254 120V18h14v102zM272 120V44h22v76zM300 120V26h18v94zM324 120V54h20v66zM350 120V36h25v84z" />
    </g>
    <g fill="#9fe8ff" opacity=".5">
      <path d="M181 62h3v3h-3zM188 72h3v3h-3zM206 40h3v3h-3zM211 56h3v3h-3zM230 70h3v3h-3zM240 82h3v3h-3zM259 30h3v3h-3zM259 50h3v3h-3zM278 54h3v3h-3zM286 66h3v3h-3zM305 38h3v3h-3zM311 58h3v3h-3zM330 64h3v3h-3zM357 48h3v3h-3zM365 66h3v3h-3z" />
    </g>
    <g transform="translate(96 -36)">
    <path d="M150 100h225v7H150z" fill="#2a6577" />
    <path d="M190 107h7v40h-7zM262 107h7v40h-7zM350 107h7v40h-7z" fill="#1d4c5c" />
    <path d="M172 84h138a14 14 0 0 1 14 14v2H172z" fill="#cfe9f2" opacity=".85" />
    <path d="M180 88h14v6h-14zM199 88h14v6h-14zM218 88h14v6h-14zM237 88h14v6h-14zM256 88h14v6h-14zM275 88h14v6h-14z" fill="#0c3444" />
    <path d="M172 96h152v2H172z" fill="#00c97b" />
    </g>
    <rect width="375" height="190" fill="url(#sp-text)" />
    <ellipse cx="322" cy="150" rx="70" ry="52" fill="url(#sp-glow)" />
    <g>
      <path d="M284 146c0-16 14-22 38-22s38 6 38 22l4 44h-84z" fill="#0a1a22" />
      <path d="M298 128c6-6 14-8 24-8s18 2 24 8l5 50h-58z" fill="url(#sp-vest)" />
      <path d="M299 160h46M297 170h50" stroke="#d8ffe9" strokeWidth="2.5" opacity=".7" />
      <path d="M331 137a11 11 0 1 0 2 9h-10" fill="none" stroke="#fff" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M302 98c0-14 9-22 20-22s20 8 20 22c0 13-7 21-20 21s-20-8-20-21z" fill="#0d1f28" stroke="#3b7f8f" strokeWidth="1.2" />
      <path d="M307 88c4-6 10-8 16-8" stroke="#8fe9d0" strokeWidth="2" fill="none" strokeLinecap="round" opacity=".7" />
      <path d="M304 106h36" stroke="#00e58b" strokeWidth="2" opacity=".8" />
      <path d="M284 150l-18 8M360 150l12 8" stroke="#28424d" strokeWidth="6" strokeLinecap="round" />
    </g>
    <rect width="375" height="190" fill="url(#sp-fade)" />
    <ellipse cx="60" cy="118" rx="62" ry="50" fill="url(#sp-glow)" />
    <g transform="rotate(-7 54 110)">
      <rect x="18" y="74" width="68" height="66" rx="11" fill="#5b87ad" />
      <rect x="14" y="70" width="68" height="66" rx="11" fill="url(#sp-cal)" />
      <path d="M14 88V81a11 11 0 0 1 11-11h46a11 11 0 0 1 11 11v7z" fill="#16b87a" />
      <path d="M31 63v13M65 63v13" stroke="#e8fff5" strokeWidth="5" strokeLinecap="round" />
      <path d="M33 111l11 11 21-23" fill="none" stroke="#12b876" strokeWidth="8" strokeLinecap="round" strokeLinejoin="round" />
    </g>
    <circle cx="86" cy="134" r="22" fill="#2b6ca8" />
    <circle cx="84" cy="132" r="21" fill="#eef8ff" stroke="#3f8fd2" strokeWidth="4" />
    <path d="M84 119v13l8 6" fill="none" stroke="#123b5c" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export default function SchedulePicker({ scheduledAt, onConfirm, onClear, onClose }: Props) {
  const t = useT();
  const locale = useLangStore((s) => s.lang) === 'en' ? 'en-GB' : 'th-TH';
  const [now, setNow] = useState(() => Date.now());
  // Minutes from now, or null when the passenger picked the date and time by hand.
  const [preset, setPreset] = useState<number | null>(scheduledAt ? null : 15);
  const [custom, setCustom] = useState(() => {
    const d = scheduledAt ? new Date(scheduledAt) : suggestedTime();
    return { date: dateValue(d), time: timeValue(d) };
  });

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, []);

  const customDate = new Date(`${custom.date}T${custom.time}`);
  const customValid = !isNaN(customDate.getTime());
  const chosen = preset === null ? customDate : new Date(now + preset * 60000);
  const problem =
    preset !== null ? '' : !customValid ? t('กรุณาเลือกวันและเวลา') : customDate.getTime() <= now ? t('เวลานี้ผ่านไปแล้ว กรุณาเลือกเวลาในอนาคต') : '';

  const dateText = (d: Date) => d.toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' });
  const timeText = (d: Date) => `${timeValue(d)}${locale === 'th-TH' ? '\u00a0น.' : ''}`;
  const dayText = (d: Date) => (dateValue(d) === dateValue(new Date(now)) ? t('วันนี้') : t('พรุ่งนี้'));

  const confirm = () => {
    if (problem) return;
    onConfirm(preset === null ? customDate : new Date(Date.now() + preset * 60000));
  };

  const openPicker = (e: React.MouseEvent<HTMLInputElement>) => {
    setPreset(null);
    try {
      e.currentTarget.showPicker?.();
    } catch {
      // The browser opens its own picker on tap.
    }
  };
  const pickerInput = 'absolute inset-0 h-full w-full cursor-pointer opacity-0';
  const roundButton = 'flex h-11 w-11 items-center justify-center rounded-full border border-white/15 bg-[#0a1f2b]/80 text-white active:scale-95';

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="schedule-title" className="absolute inset-0 z-50 flex flex-col overflow-hidden bg-[#04121b] animate-in fade-in">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <header className="relative h-[168px] overflow-hidden">
          <HeroArt />
          <div className="absolute inset-x-0 top-0 flex items-center justify-between px-4 pt-[max(0.5rem,env(safe-area-inset-top))]">
            <button onClick={onClose} aria-label={t('กลับ')} className={roundButton}><ChevronLeft className="h-6 w-6" /></button>
            <img src="/brand/logo-gozipp-horizontal-transparent.png" alt="GOZIPP" className="h-8 w-auto" />
            <button onClick={onClose} aria-label={t('หน้าแรก')} className={roundButton}><Home className="h-5 w-5" /></button>
          </div>
          <div className="absolute left-[118px] top-[56px] max-w-[170px] [text-shadow:0_2px_8px_#04121b]">
            <h2 id="schedule-title" className="text-xl font-bold leading-tight text-white">
              {t('นัดหมายเวลา')}
              <span className="block text-2xl text-[#4dffb0]">{t('วินล่วงหน้า')}</span>
            </h2>
            <p className="mt-1 text-sm leading-snug text-slate-100">{t('เลือกเวลาที่ต้องการ ให้คนขับมารับล่วงหน้า')}</p>
          </div>
        </header>

        <div className="relative -mt-2 space-y-3 rounded-t-3xl border-t border-[#00e58b]/20 bg-gradient-to-b from-[#0a202c] to-[#04121b] px-4 pb-4 pt-3">
          <section aria-labelledby="schedule-quick">
            <h3 id="schedule-quick" className="mb-2 flex items-center gap-2 text-base font-bold text-white">
              <Clock className="h-5 w-5 text-[#00e58b]" /> {t('เลือกเวลานัดหมาย')}
            </h3>
            <div className="grid grid-cols-2 gap-2.5">
              {PRESETS.map(({ minutes, label, Icon }) => {
                const at = new Date(now + minutes * 60000);
                const active = preset === minutes;
                return (
                  <button
                    key={minutes}
                    onClick={() => setPreset(minutes)}
                    aria-pressed={active}
                    className={`relative flex items-start gap-2 rounded-2xl border px-2.5 py-2 text-left transition-transform active:scale-[0.98] ${
                      active ? 'border-[#4dffb0] bg-gradient-to-br from-[#0f5a47] to-[#0a2b33] shadow-[0_0_18px_rgba(0,229,139,0.3)]' : 'border-slate-600/50 bg-gradient-to-br from-[#12304a] to-[#0b1f30]'
                    }`}
                  >
                    <Icon className={`mt-0.5 h-5 w-5 shrink-0 ${active ? 'text-[#b6ffd9]' : 'text-slate-200'}`} />
                    <span>
                      <span className="block text-sm font-semibold text-white">{t(label)}</span>
                      <span className={`block text-xl font-bold leading-tight ${active ? 'text-[#4dffb0]' : 'text-white'}`}>{timeText(at)}</span>
                      <span className="flex items-center gap-1 text-xs text-slate-200"><Calendar className="h-3.5 w-3.5" /> {dayText(at)}</span>
                    </span>
                    {active && (
                      <span className="absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded-full bg-[#4dffb0] text-[#04211a]">
                        <Check className="h-4 w-4 stroke-[3]" />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </section>

          <section aria-labelledby="schedule-custom" className="border-t border-slate-600/40 pt-3">
            <h3 id="schedule-custom" className="mb-2 flex items-center gap-2 text-base font-bold text-white">
              <Calendar className="h-5 w-5 text-[#00e58b]" /> {t('เลือกวันและเวลาเอง')}
            </h3>
            <div className={`flex items-stretch rounded-2xl border bg-gradient-to-br from-[#12304a] to-[#0b1f30] ${preset === null ? 'border-[#4dffb0]' : 'border-slate-600/50'}`}>
              <label className="relative flex min-h-[56px] min-w-0 flex-[1.2] items-center gap-2 rounded-l-2xl pl-3 focus-within:ring-2 focus-within:ring-[#4dffb0]">
                <Calendar className="h-5 w-5 shrink-0 text-slate-200" />
                <span className="min-w-0">
                  <span className="block text-xs text-slate-300">{t('เลือกวันที่')}</span>
                  <span className="block truncate text-base font-bold text-white">{customValid ? dateText(customDate) : '-'}</span>
                </span>
                <input type="date" value={custom.date} min={dateValue(new Date(now))} onClick={openPicker}
                  onChange={(e) => { setPreset(null); setCustom((c) => ({ ...c, date: e.target.value })); }} className={pickerInput} />
              </label>
              <span aria-hidden="true" className="my-3 w-px bg-slate-500/50" />
              <label className="relative flex min-w-0 flex-1 items-center gap-2 rounded-r-2xl px-3 focus-within:ring-2 focus-within:ring-[#4dffb0]">
                <Clock className="h-5 w-5 shrink-0 text-slate-200" />
                <span className="min-w-0 flex-1">
                  <span className="block text-xs text-slate-300">{t('เลือกเวลา')}</span>
                  <span className="block truncate text-base font-bold text-white">{customValid ? timeText(customDate) : '-'}</span>
                </span>
                <ChevronRight className="h-4 w-4 shrink-0 text-slate-200" />
                <input type="time" value={custom.time} onClick={openPicker}
                  onChange={(e) => { setPreset(null); setCustom((c) => ({ ...c, time: e.target.value })); }} className={pickerInput} />
              </label>
            </div>
          </section>

          <section aria-live="polite" className="relative overflow-hidden rounded-2xl border border-slate-600/50 bg-gradient-to-br from-[#0f2a3c] to-[#0a1b28] p-3">
            <svg viewBox="0 0 120 100" aria-hidden="true" className="absolute right-0 top-0 h-full w-32 opacity-40">
              <path d="M0 70 40 50 70 78l50-30M30 0l20 46L40 100M80 0 70 40l50 18M0 24l46 14L100 10" fill="none" stroke="#3a7d8f" strokeWidth="2" />
            </svg>
            <MapPin aria-hidden="true" className="absolute right-4 top-3 h-8 w-8 fill-[#4dffb0]/25 text-[#4dffb0]" />
            <h3 className="flex items-center gap-2.5 text-base font-bold text-white">
              <span className={`flex h-7 w-7 items-center justify-center rounded-full ${problem ? 'bg-amber-400' : 'bg-[#4dffb0]'} text-[#04211a]`}>
                {problem ? <Info className="h-4 w-4" /> : <Check className="h-4 w-4 stroke-[3]" />}
              </span>
              {t('สรุปการนัดหมาย')}
            </h3>
            {problem ? (
              <p role="alert" className="relative mt-2 text-sm font-semibold text-amber-300">{problem}</p>
            ) : (
              <>
                <p className="relative mt-2 flex items-start gap-2.5 text-sm font-semibold text-white">
                  <Bike className="ml-1 h-5 w-5 shrink-0 text-[#4dffb0]" />
                  <span>{t('รับบริการวันที่')} {dateText(chosen)} {t('เวลา')} {timeText(chosen)}</span>
                </p>
                <p className="relative mt-1.5 flex items-start gap-2.5 text-xs leading-relaxed text-slate-300">
                  <Info className="ml-1.5 mt-0.5 h-4 w-4 shrink-0" />
                  <span>{t('ระบบจะเริ่มหาคนขับให้ก่อนถึงเวลานัด ขึ้นอยู่กับคนขับที่พร้อมให้บริการในช่วงนั้น')}</span>
                </p>
              </>
            )}
            {scheduledAt && (
              <button onClick={onClear} className="relative mt-1 min-h-[44px] text-sm font-semibold text-rose-300 underline underline-offset-4">
                {t('ยกเลิกเวลานัด')}
              </button>
            )}
          </section>
        </div>
      </div>

      <footer className="shrink-0 bg-[#04121b] px-4 pb-3 pt-2">
        <button
          onClick={confirm}
          disabled={!!problem}
          className="flex h-[52px] w-full items-center gap-2 rounded-2xl bg-gradient-to-r from-[#6dffb4] to-[#2fe08a] px-4 text-lg font-bold text-[#04211a] shadow-[0_0_24px_rgba(0,229,139,0.25)] transition-transform active:scale-[0.98] disabled:opacity-40 disabled:shadow-none"
        >
          <span aria-hidden="true" className="w-5" />
          <span className="flex flex-1 items-center justify-center gap-2.5"><CalendarCheck className="h-6 w-6" /> {t('ยืนยันเวลานัดหมาย')}</span>
          <ChevronRight className="h-5 w-5" />
        </button>
      </footer>
    </div>
  );
}
