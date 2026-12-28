'use client';
import React, { useState } from 'react';
import { useLangStore, useT } from '@/lib/i18n';
import { apiFetch } from '../../services/api';
import { useAuthStore } from '../../stores/authStore';
import { useUIStore } from '../../stores/uiStore';
import PassModal from './PassModal';
import { useActivePass, usePassStore } from './passStore';

/** Wallet card: days left, monthly free rides, buying, and turning old points into days. */
const PassCard: React.FC<{ onChanged?: () => void }> = ({ onChanged }) => {
  const t = useT();
  const lang = useLangStore((s) => s.lang);
  const pass = useActivePass();
  const load = usePassStore((s) => s.load);
  const setToastMessage = useUIStore((s) => s.setToastMessage);
  const [buying, setBuying] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!pass) return null;

  const endsSoon = pass.active && pass.daysLeft <= 2;

  const convert = async () => {
    setBusy(true);
    try {
      const res = await apiFetch('/api/v1/passenger/pass/convert-points', { method: 'POST' });
      const user = useAuthStore.getState().user;
      useAuthStore.getState().updatePointsBalance(Math.max(0, (user?.pointsBalance ?? 0) - Number(res.pointsUsed)));
      await load();
      setToastMessage(`✅ แปลง ${res.pointsUsed} แต้ม เป็นวันใช้งาน ${res.daysAdded} วันแล้ว`);
      setConfirming(false);
      onChanged?.();
    } catch (err: any) {
      setToastMessage('❌ ' + (err?.message || 'แปลงแต้มไม่สำเร็จ'));
    } finally {
      setBusy(false);
    }
  };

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

      {pass.convertibleDays > 0 && (
        <div className="bg-white border border-slate-200 rounded-2xl p-4 mb-6 text-sm text-slate-700">
          <div className="font-bold">
            {t('แต้มที่แปลงได้')}: {pass.convertiblePoints} {t('แต้ม')} = {pass.convertibleDays} {t('วัน')}
          </div>
          {confirming ? (
            <div className="mt-2">
              <p className="text-xs text-slate-500 mb-2">{t('แปลงแล้วเปลี่ยนกลับเป็นแต้มไม่ได้')}</p>
              <div className="flex gap-2">
                <button onClick={convert} disabled={busy} className="flex-1 py-2.5 rounded-xl bg-emerald-600 text-white font-bold text-xs disabled:opacity-40">
                  {t('ยืนยันแปลงแต้ม')}
                </button>
                <button onClick={() => setConfirming(false)} className="flex-1 py-2.5 rounded-xl border border-slate-200 font-bold text-xs">
                  {t('ยกเลิก')}
                </button>
              </div>
            </div>
          ) : (
            <button onClick={() => setConfirming(true)} className="mt-1 py-1.5 text-emerald-700 font-bold text-xs">
              {t('แปลงเป็นวันใช้งาน')}
            </button>
          )}
        </div>
      )}
      {buying && <PassModal onClose={() => setBuying(false)} />}
    </>
  );
};

export default PassCard;
