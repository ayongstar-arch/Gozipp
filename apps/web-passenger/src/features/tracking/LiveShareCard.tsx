'use client';
import React, { useEffect, useRef, useState } from 'react';
import { Loader2, LocateFixed } from 'lucide-react';
import { useLiveShare } from '@/hooks/useLiveShare';
import { useT } from '@/lib/i18n';

/** Offered, never automatic: shown when the driver is close, and asks for consent the first time. */
export default function LiveShareCard({ tripId, waiting, near }: { tripId: string | null; waiting: boolean; near: boolean }) {
  const t = useT();
  const { enabled, consented, state, notice, start, stop } = useLiveShare(tripId, waiting);
  const [asking, setAsking] = useState(false);
  const card = useRef<HTMLElement>(null);
  // The answers must not end up under the SOS button or the driver panel.
  useEffect(() => {
    if (asking) card.current?.scrollIntoView({ block: 'center' });
  }, [asking]);
  if (!enabled || !waiting || (!near && state === 'IDLE' && !notice)) return null;

  const button = 'min-h-12 rounded-2xl px-4 text-base font-bold active:scale-[0.98]';
  return (
    <section ref={card} aria-label={t('แชร์ตำแหน่งกับคนขับ')} className="space-y-3 rounded-2xl border border-slate-700/70 bg-[#0e2433] p-4 text-slate-100">
      <div className="flex items-center gap-2 text-base font-bold">
        <LocateFixed aria-hidden="true" className={`h-5 w-5 shrink-0 ${state === 'ACTIVE' ? 'text-[#00e58b]' : 'text-slate-300'}`} />
        <span role="status">{state === 'ACTIVE' ? t('กำลังแชร์ระยะห่างของคุณกับคนขับ') : t('ให้คนขับหาคุณเจอง่ายขึ้น')}</span>
      </div>
      {notice && state === 'IDLE' && <p role="alert" className="text-base text-amber-200">{t(notice)}</p>}

      {state === 'ACTIVE' ? (
        <>
          <p className="text-base text-slate-300">{t('หยุดเองเมื่อขึ้นรถ และพักการแชร์เมื่อล็อกจอหรือสลับแอป')}</p>
          <button type="button" onClick={() => void stop()} className={`${button} w-full border border-slate-500 text-white`}>{t('หยุดแชร์')}</button>
        </>
      ) : asking ? (
        <>
          <p className="text-base leading-relaxed text-slate-200">
            {t('คนขับคนนี้จะเห็นว่าคุณอยู่ห่างจุดรับกี่เมตร แต่ไม่เห็นพิกัด เราไม่เก็บประวัติตำแหน่ง และหยุดแชร์เมื่อขึ้นรถหรือเมื่อคุณกดหยุด')}{' '}
            <a href="/privacy#live-location" target="_blank" rel="noopener noreferrer" className="font-bold text-[#00e58b] underline">{t('อ่านเพิ่มเติม')}</a>
          </p>
          <div className="grid grid-cols-2 gap-3">
            <button type="button" onClick={() => setAsking(false)} className={`${button} border border-slate-500 text-white`}>{t('ไม่ใช่ตอนนี้')}</button>
            <button type="button" onClick={() => { setAsking(false); void start(true); }} className={`${button} bg-[#00e58b] text-[#041a12]`}>{t('ยินยอมและแชร์')}</button>
          </div>
        </>
      ) : (
        <button
          type="button"
          disabled={state === 'STARTING'}
          onClick={() => (consented ? void start(false) : setAsking(true))}
          className={`${button} flex w-full items-center justify-center gap-2 bg-[#00e58b] text-[#041a12] disabled:opacity-60`}
        >
          {state === 'STARTING' && <Loader2 aria-hidden="true" className="h-5 w-5 animate-spin" />}
          {t('แชร์ตำแหน่งกับคนขับ')}
        </button>
      )}
    </section>
  );
}
