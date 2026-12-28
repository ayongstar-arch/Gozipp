'use client';
import React, { useRef, useState } from 'react';
import { Gift, Minus, Plus } from 'lucide-react';
import { useLangStore, useT } from '@/lib/i18n';
import { apiFetch, ApiError } from '../../services/api';
import { useAuthStore } from '../../stores/authStore';
import { useUIStore } from '../../stores/uiStore';
import { useActivePass, usePassStore } from './passStore';

/** Exchange points for days: the passenger picks the amount, the admin's current rate decides the days. */
const RedeemPoints: React.FC<{ onChanged?: () => void }> = ({ onChanged }) => {
  const t = useT();
  const lang = useLangStore((s) => s.lang);
  const pass = useActivePass();
  const load = usePassStore((s) => s.load);
  const setToastMessage = useUIStore((s) => s.setToastMessage);
  const [picked, setPicked] = useState(1);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  // One id per confirmed choice: a retry after a lost answer is the same exchange, not a second one.
  const requestId = useRef('');
  if (!pass) return null;

  const { points: balance, pointRate: rate } = pass;
  const maxSteps = Math.min(Math.floor(balance / rate.points), Math.floor(rate.maxDaysPerRedeem / rate.days));
  const steps = Math.min(Math.max(1, picked), Math.max(1, maxSteps));
  const usePoints = steps * rate.points;
  const getDays = steps * rate.days;

  const pick = (n: number) => {
    setPicked(Math.min(Math.max(1, n), maxSteps));
    setConfirming(false);
  };

  const redeem = async () => {
    setBusy(true);
    try {
      const res = await apiFetch('/api/v1/passenger/pass/redeem-points', {
        method: 'POST',
        body: JSON.stringify({ points: usePoints, shownDays: getDays, requestId: requestId.current }),
      });
      const auth = useAuthStore.getState();
      auth.updatePointsBalance(Math.max(0, (auth.user?.pointsBalance ?? 0) - Number(res.pointsUsed)));
      setToastMessage(`✅ ${t('แลกสำเร็จ')} ${res.pointsUsed} ${t('แต้ม')} → +${res.daysAdded} ${t('วัน')}`);
      setPicked(1);
      setConfirming(false);
      onChanged?.();
    } catch (err: any) {
      // The server refused: amounts may have changed, so ask again. A lost connection keeps the same request.
      if (err instanceof ApiError && err.status === 400) setConfirming(false);
      setToastMessage('❌ ' + (err?.message || 'แลกแต้มไม่สำเร็จ'));
    } finally {
      await load(); // also shows a rate the admin has just changed
      setBusy(false);
    }
  };

  const stepBtn = 'w-12 h-12 shrink-0 rounded-2xl bg-slate-100 text-slate-900 flex items-center justify-center active:scale-95 disabled:opacity-30';

  return (
    <section aria-label={t('แลกแต้มเป็นวันใช้งาน')} className="bg-white rounded-3xl p-5 mb-6 text-slate-900">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-black text-base flex items-center gap-2">
            <Gift className="w-5 h-5 text-amber-600 shrink-0" /> {t('แลกแต้มเป็นวันใช้งาน')}
          </h3>
          <p className="text-sm text-slate-600 mt-0.5 tabular-nums">
            {rate.points} {t('แต้ม')} = {rate.days} {t('วัน')}
          </p>
        </div>
        <div className="text-right shrink-0">
          <div className="text-xs text-slate-500">{t('แต้มสะสม')}</div>
          <div className="text-2xl font-black tabular-nums leading-tight">{balance.toLocaleString()}</div>
        </div>
      </div>

      {rate.promoName && (
        <div className="mt-3 rounded-xl bg-amber-100 text-amber-900 px-3 py-2 text-xs font-bold">
          {rate.promoName}
          {rate.endsOn && (
            <span className="font-medium">
              {' · '}{t('ถึงวันที่')}{' '}
              {new Date(`${rate.endsOn}T12:00:00+07:00`).toLocaleDateString(lang === 'en' ? 'en-GB' : 'th-TH', { day: 'numeric', month: 'short', year: '2-digit' })}
            </span>
          )}
        </div>
      )}

      {maxSteps < 1 ? (
        <p className="mt-3 text-sm text-slate-600">
          {t('ต้องมีอย่างน้อย')} {rate.points} {t('แต้มจึงจะแลกได้')}
        </p>
      ) : (
        <>
          <div className="mt-4 flex items-center gap-3">
            <button type="button" className={stepBtn} aria-label={t('ลดแต้ม')} onClick={() => pick(steps - 1)} disabled={busy || steps <= 1}>
              <Minus className="w-5 h-5" />
            </button>
            <div className="flex-1 text-center" aria-live="polite">
              <div className="text-3xl font-black tabular-nums leading-tight">
                {usePoints.toLocaleString()} <span className="text-sm font-bold text-slate-500">{t('แต้ม')}</span>
              </div>
              <div className="text-sm font-bold text-emerald-700 tabular-nums">{t('ได้')} +{getDays} {t('วัน')}</div>
            </div>
            <button type="button" className={stepBtn} aria-label={t('เพิ่มแต้ม')} onClick={() => pick(steps + 1)} disabled={busy || steps >= maxSteps}>
              <Plus className="w-5 h-5" />
            </button>
          </div>

          {maxSteps > 1 && (
            <div className="mt-2 flex items-center gap-3">
              <input
                type="range" min={1} max={maxSteps} value={steps} disabled={busy}
                onChange={(e) => pick(Number(e.target.value))}
                aria-label={t('เลือกจำนวนแต้ม')} aria-valuetext={`${usePoints} ${t('แต้ม')}`}
                className="flex-1 min-w-0 h-11 accent-emerald-600"
              />
              <button type="button" onClick={() => pick(maxSteps)} disabled={busy} className="h-11 px-3 text-sm font-bold text-emerald-700">
                {t('สูงสุด')}
              </button>
            </div>
          )}

          {confirming ? (
            <div className="mt-3">
              <p className="text-sm text-slate-700 mb-3 text-center">{t('แลกแล้วเปลี่ยนกลับเป็นแต้มไม่ได้')}</p>
              <div className="flex gap-2">
                <button type="button" onClick={() => setConfirming(false)} disabled={busy} className="flex-1 min-h-[48px] rounded-2xl border border-slate-300 font-bold text-sm">
                  {t('ยกเลิก')}
                </button>
                <button type="button" onClick={redeem} disabled={busy} className="flex-1 min-h-[48px] rounded-2xl bg-emerald-700 text-white font-black text-sm disabled:opacity-50">
                  {busy ? t('กำลังแลก...') : t('ยืนยันแลก')}
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => { requestId.current = crypto.randomUUID(); setPicked(steps); setConfirming(true); }}
              className="mt-3 w-full min-h-[48px] rounded-2xl bg-emerald-700 text-white font-black text-sm"
            >
              {t('แลกเลย')}
            </button>
          )}
        </>
      )}
    </section>
  );
};

export default RedeemPoints;
