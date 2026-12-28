'use client';
import React, { useState } from 'react';
import { useLangStore, useT } from '@/lib/i18n';
import PassModal from './PassModal';
import RedeemPoints from './RedeemPoints';
import { useActivePass } from './passStore';

/** Wallet card: days left, monthly free rides, buying, and exchanging points for days. */
const PassCard: React.FC<{ onChanged?: () => void }> = ({ onChanged }) => {
  const t = useT();
  const lang = useLangStore((s) => s.lang);
  const pass = useActivePass();
  const [buying, setBuying] = useState(false);
  if (!pass) return null;

  const endsSoon = pass.active && pass.daysLeft <= 2;

  return (
    <>
      <div className={`rounded-[32px] p-7 text-white shadow-2xl mb-4 ${pass.active ? 'bg-emerald-700' : 'bg-slate-800'}`}>
        <div className="text-xs font-bold opacity-80 mb-1">
          {pass.onTrial ? t('ช่วงทดลองใช้ฟรี') : 'GOZIPP Pass'}
        </div>
        {pass.active ? (
          <>
            <div className="text-5xl font-black">{pass.daysLeft} <span className="text-xl font-normal">{t('วัน')}</span></div>
            <div className="text-xs opacity-90 mt-1 mb-5">
              {t('ใช้ได้ถึง')}{' '}
              {new Date(pass.expiresAt!).toLocaleString(lang === 'en' ? 'en-GB' : 'th-TH', { dateStyle: 'medium', timeStyle: 'short' })}
              {endsSoon && <div className="font-bold text-amber-200 mt-1">{t('ใกล้หมดแล้ว ซื้อเพิ่มได้เลย วันเดิมไม่หาย')}</div>}
            </div>
          </>
        ) : (
          <>
            <div className="text-2xl font-black">{t('ไม่มีวันใช้งานคงเหลือ')}</div>
            <div className="text-xs opacity-90 mt-1 mb-5">
              {t('เที่ยวฟรีเดือนนี้เหลือ')} {pass.freeRidesLeft}/{pass.freeRidesPerMonth}
            </div>
          </>
        )}
        <button id="btn-buy-pass" onClick={() => setBuying(true)}
          className="w-full bg-white text-emerald-800 font-black py-4 rounded-2xl text-sm">
          {pass.active ? t('ซื้อวันเพิ่ม') : t('ซื้อ GOZIPP Pass')}
        </button>
      </div>

      <RedeemPoints onChanged={onChanged} />
      {buying && <PassModal onClose={() => setBuying(false)} />}
    </>
  );
};

export default PassCard;
