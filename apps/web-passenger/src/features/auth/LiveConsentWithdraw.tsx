'use client';
import React, { useEffect, useState } from 'react';
import { apiFetch } from '@/services/api';
import { useT } from '@/lib/i18n';

/** Taking the live-location consent back must be as easy as giving it. Hidden when none was given. */
export default function LiveConsentWithdraw() {
  const t = useT();
  const [state, setState] = useState<'NONE' | 'GIVEN' | 'WITHDRAWN' | 'FAILED'>('NONE');
  useEffect(() => {
    apiFetch('/api/v1/passenger/ride/live-location').then((r) => { if (r?.consented) setState('GIVEN'); }).catch(() => undefined);
  }, []);
  if (state === 'NONE') return null;
  if (state === 'WITHDRAWN') return <p role="status" className="text-sm text-emerald-300">{t('ถอนความยินยอมแชร์ตำแหน่งสดแล้ว')}</p>;
  return (
    <div className="space-y-2">
      {state === 'FAILED' && <p role="alert" className="text-sm text-amber-200">{t('ถอนความยินยอมไม่สำเร็จ กรุณาลองใหม่')}</p>}
      <button
        type="button"
        onClick={() => apiFetch('/api/v1/passenger/ride/live-location/withdraw', { method: 'POST' }).then(() => setState('WITHDRAWN'), () => setState('FAILED'))}
        className="min-h-12 w-full rounded-xl border border-slate-600 text-sm font-bold text-white"
      >
        {t('ถอนความยินยอมแชร์ตำแหน่งสด')}
      </button>
    </div>
  );
}
