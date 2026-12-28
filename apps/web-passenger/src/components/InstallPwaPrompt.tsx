'use client';

import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight, Copy, MoreVertical, PlusSquare, Share, Smartphone, X } from 'lucide-react';
import { runInstallPrompt, useInstallStore, type InstallWay } from '../lib/install';
import { useT } from '@/lib/i18n';

const ICON = '/icons/icon-192.png';
const DISMISS_KEY = 'gozipp_passenger_install_dismissed';
const DISMISS_DAYS = 14;

type Step = { Icon: typeof Share; text: string };

const STEPS: Partial<Record<InstallWay, Step[]>> = {
  IOS_SAFARI: [
    { Icon: Share, text: 'แตะปุ่มแชร์ (ถ้าไม่เห็น ให้แตะ ••• ก่อน)' },
    { Icon: PlusSquare, text: 'เลื่อนลง แล้วเลือก “เพิ่มไปยังหน้าจอโฮม”' },
    { Icon: Smartphone, text: 'แตะ “เพิ่ม” แล้วเปิดจากไอคอนบนหน้าจอโฮม' },
  ],
  IOS_CHROME: [
    { Icon: Share, text: 'แตะปุ่มแชร์ที่ช่องที่อยู่เว็บ' },
    { Icon: PlusSquare, text: 'เลื่อนลง แล้วเลือก “เพิ่มไปยังหน้าจอโฮม”' },
    { Icon: Smartphone, text: 'แตะ “เพิ่ม” แล้วเปิดจากไอคอนบนหน้าจอโฮม' },
  ],
  ANDROID_MENU: [
    { Icon: MoreVertical, text: 'แตะเมนู ⋮ ของเบราว์เซอร์' },
    { Icon: PlusSquare, text: 'เลือก “ติดตั้งแอป” หรือ “เพิ่มลงในหน้าจอหลัก”' },
    { Icon: Smartphone, text: 'เปิดจากไอคอนบนหน้าจอโฮม' },
  ],
  OPEN_BROWSER: [
    { Icon: Copy, text: 'คัดลอกลิงก์ด้านล่าง' },
    { Icon: Smartphone, text: 'เปิด Safari (iPhone) หรือ Chrome (Android) แล้ววางลิงก์' },
    { Icon: PlusSquare, text: 'เลือก “เพิ่มไปยังหน้าจอโฮม” จากเมนูของเบราว์เซอร์นั้น' },
  ],
};

function recentlyDismissed() {
  try {
    return Date.now() - Number(localStorage.getItem(DISMISS_KEY) || 0) < DISMISS_DAYS * 86400000;
  } catch {
    return false;
  }
}

function GuideSheet({ way, onClose }: { way: InstallWay; onClose: () => void }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const link = `${window.location.origin}${window.location.pathname}`;
  const copy = () => navigator.clipboard?.writeText(link).then(() => setCopied(true)).catch(() => {});

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return createPortal(
    <div className="fixed inset-0 z-[2000] flex items-end justify-center bg-black/75" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="install-title"
        onClick={(e) => e.stopPropagation()}
        className="max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-t-3xl border-t border-[#00e58b]/40 bg-[#091b27] p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-white animate-in slide-in-from-bottom-4"
      >
        <div className="flex items-center gap-3">
          <img src={ICON} alt="" className="h-14 w-14 rounded-2xl border border-white/10" />
          <div className="min-w-0 flex-1">
            <h2 id="install-title" className="text-lg font-bold leading-tight">{t('ใช้ GOZIPP แบบเต็มจอ')}</h2>
            <p className="mt-0.5 text-sm text-slate-300">{t('ไม่มีแถบเบราว์เซอร์ เปิดได้จากหน้าจอโฮม')}</p>
          </div>
          <button onClick={onClose} aria-label={t('ปิด')} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/10 active:scale-95">
            <X className="h-5 w-5" />
          </button>
        </div>
        <ol className="mt-4 space-y-2">
          {(STEPS[way] || []).map(({ Icon, text }, i) => (
            <li key={text} className="flex min-h-[56px] items-center gap-3 rounded-2xl bg-white/5 px-3 py-2">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#00e58b] text-sm font-bold text-[#04211a]">{i + 1}</span>
              <span className="flex-1 text-base">{t(text)}</span>
              <Icon aria-hidden="true" className="h-6 w-6 shrink-0 text-[#5dffb9]" />
            </li>
          ))}
        </ol>
        {way === 'OPEN_BROWSER' && (
          <button onClick={copy} className="mt-4 flex h-[52px] w-full items-center justify-center gap-2 rounded-2xl bg-[#2fe08a] text-lg font-bold text-[#04211a] active:scale-[0.98]">
            <Copy className="h-5 w-5" /> {copied ? t('คัดลอกแล้ว') : t('คัดลอกลิงก์')}
          </button>
        )}
        <p className="mt-3 text-center text-sm text-slate-300">{t('เปิดครั้งแรกจากไอคอน อาจต้องเข้าสู่ระบบใหม่หนึ่งครั้ง')}</p>
      </div>
    </div>,
    document.body,
  );
}

/**
 * Invites the user to put the app on the home screen, where it opens without browser bars.
 * banner: slim, dismissible, only where there is spare room · row: settings entry · card/button: sign-in screens.
 * Renders nothing once installed or on desktop.
 */
export default function InstallPwaPrompt({ mode = 'card' }: { mode?: 'banner' | 'row' | 'card' | 'button' }) {
  const t = useT();
  const { ready, installed, prompt, way } = useInstallStore();
  const [guide, setGuide] = useState(false);
  const [dismissed, setDismissed] = useState(true);
  useEffect(() => setDismissed(recentlyDismissed()), []);

  if (!ready || installed || way === 'NONE' || (mode === 'banner' && dismissed)) return null;

  const open = () => (prompt ? void runInstallPrompt() : setGuide(true));
  const dismiss = () => {
    setDismissed(true);
    try {
      localStorage.setItem(DISMISS_KEY, String(Date.now()));
    } catch {}
  };
  const sheet = guide && <GuideSheet way={way} onClose={() => setGuide(false)} />;

  if (mode === 'button') {
    return (
      <>
        <button onClick={open} className="flex min-h-[44px] items-center gap-1.5 rounded-full border border-white/20 bg-white/10 px-3 text-sm font-bold text-[#A3FF3F] active:scale-95">
          <Smartphone className="h-4 w-4" /> {t('ติดตั้งแอป')}
        </button>
        {sheet}
      </>
    );
  }

  const body = (
    <>
      <img src={ICON} alt="" className={`${mode === 'banner' ? 'h-9 w-9 rounded-xl' : 'h-11 w-11 rounded-xl'} shrink-0 border border-white/10`} />
      <span className="min-w-0 flex-1 text-left">
        <span className="block truncate text-sm font-bold text-white">{t('ใช้ GOZIPP แบบเต็มจอ')}</span>
        <span className="block truncate text-xs text-slate-300">{t('เพิ่มลงหน้าจอโฮม เปิดได้เหมือนแอป')}</span>
      </span>
    </>
  );

  if (mode === 'banner') {
    return (
      <div className="gz-if-room min-h-0 flex-1 px-3 sm:px-4">
        <div className="gz-if-room-item w-full items-center rounded-2xl border border-[#00e58b]/30 bg-[#0c2a33]">
          <button onClick={open} className="flex min-h-[52px] min-w-0 flex-1 items-center gap-2.5 pl-2.5 active:opacity-80">
            {body}
            <span className="shrink-0 rounded-full bg-[#00e58b] px-3 py-1 text-sm font-bold text-[#04211a]">{t('ติดตั้ง')}</span>
          </button>
          <button onClick={dismiss} aria-label={t('ปิด')} className="flex h-[52px] w-11 shrink-0 items-center justify-center text-slate-300">
            <X className="h-4 w-4" />
          </button>
        </div>
        {sheet}
      </div>
    );
  }

  return (
    <>
      <button onClick={open} className="flex min-h-[60px] w-full items-center gap-3 rounded-2xl border border-[#00e58b]/30 bg-[#0c2a33] p-3 active:scale-[0.99]">
        {body}
        <ChevronRight className="h-5 w-5 shrink-0 text-slate-300" />
      </button>
      {sheet}
    </>
  );
}
