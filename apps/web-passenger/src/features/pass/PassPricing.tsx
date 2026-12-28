'use client';
import React from 'react';
import { CalendarDays, CheckCircle2, ChevronRight, Gift, Info, QrCode, ShieldCheck, Star, Zap } from 'lucide-react';
import { useT } from '@/lib/i18n';
import type { PassPackage } from './passStore';

const COLUMNS = ['', '', '', 'lg:grid-cols-3', 'lg:grid-cols-4', 'lg:grid-cols-5', 'lg:grid-cols-3']; // by number of cards; six make two even rows

interface CardProps {
  name: string;
  price: React.ReactNode;
  days: string;
  fit: string;
  points: string[];
  badge?: React.ReactNode;
  action: React.ReactNode;
}

// Phones get a compact row (name / days left, price / button right); from sm up it is the full card.
const Card: React.FC<CardProps> = ({ name, price, days, fit, points, badge, action }) => (
  <li className={`relative flex flex-col rounded-2xl border-2 bg-white p-4 text-center max-sm:grid max-sm:grid-cols-[1fr_9rem] max-sm:items-center max-sm:gap-x-3 ${
    badge ? 'border-green-600 shadow-lg shadow-green-900/10' : 'border-slate-200'
  }`}>
    {badge && (
      <div className="absolute -top-3.5 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-green-700 px-3.5 py-1 text-xs font-bold text-white flex items-center gap-1.5">
        {badge}
      </div>
    )}
    <h3 className={`mx-auto mt-1 rounded-full max-sm:mx-0 max-sm:justify-self-start px-6 py-0.5 text-lg font-bold text-slate-900 ${badge ? 'bg-green-100' : 'bg-indigo-50'}`}>
      {name}
    </h3>
    <div className="mt-2 text-slate-900 max-sm:mt-0">{price}</div>
    <div className="mt-1 flex items-center justify-center gap-1.5 text-base max-sm:col-start-1 max-sm:justify-start font-bold text-slate-800">
      <CalendarDays className="h-4 w-4 text-slate-500" aria-hidden /> {days}
    </div>
    <div className={`mt-3 rounded-lg px-2 py-1.5 text-[13px] font-semibold text-slate-800 max-sm:col-start-1 max-sm:mt-0.5 max-sm:bg-transparent max-sm:p-0 max-sm:text-left max-sm:font-normal ${badge ? 'bg-green-100' : 'bg-indigo-50'}`}>
      {fit}
    </div>
    <ul className="my-3 space-y-1.5 text-left max-sm:hidden text-[13px] text-slate-700">
      {points.map((p) => (
        <li key={p} className="flex items-start gap-1.5">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-green-600" aria-hidden /> {p}
        </li>
      ))}
    </ul>
    <div className="mt-auto max-sm:col-start-2 max-sm:row-start-2 max-sm:row-span-2 max-sm:mt-1">{action}</div>
  </li>
);

const buttonClass =
  'flex w-full items-center justify-center gap-1 rounded-xl bg-green-700 py-3 text-sm font-bold text-white hover:bg-green-800 disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-green-700';

export interface PassPricingProps {
  packages: PassPackage[];
  trialDays: number;
  /** Shown only to people who can still use the trial; `action` replaces its button. */
  trial?: { action: React.ReactNode };
  busyId?: string | null;
  onSelect: (id: string) => void;
}

/**
 * Pricing table for GOZIPP Pass, shared by the app and the landing page.
 * Every package unlocks the same service, so the cards may differ only in days, price and price per day.
 */
const PassPricing: React.FC<PassPricingProps> = ({ packages, trialDays, trial, busyId, onSelect }) => {
  const t = useT();
  const common = [t('เรียกรถได้จนครบกำหนด'), t('นัดเวลาล่วงหน้าได้')];
  const facts = [
    { icon: QrCode, title: t('ชำระเงินง่าย'), text: t('สแกนจ่ายผ่าน PromptPay') },
    { icon: Zap, title: t('เริ่มใช้งานหลังยืนยันการชำระเงิน'), text: t('ไม่ต่ออายุหรือตัดเงินเอง') },
    { icon: ShieldCheck, title: t('ไม่มีค่าคอมมิชชันคนขับ'), text: t('ค่าโดยสารจ่ายให้คนขับโดยตรง') },
  ];

  return (
    <div className="text-slate-900">
      <p className="mt-2 text-center text-xs text-slate-600 sm:hidden">{t('ทุกแพ็กเกจ')}: {common.join(' · ')}</p>
      <ul className={`grid grid-cols-1 gap-x-3 gap-y-5 pt-4 sm:grid-cols-2 ${COLUMNS[packages.length + (trial ? 1 : 0)] ?? 'lg:grid-cols-4'}`}>
        {trial && (
          <Card
            name="Free"
            price={<span className="text-4xl font-black text-green-700">{t('ฟรี')}</span>}
            days={`${trialDays} ${t('วัน')}`}
            fit={t('สำหรับผู้โดยสารใหม่')}
            points={[...common, t('ไม่ต้องชำระเงินก่อน')]}
            badge={<><Gift className="h-3.5 w-3.5" aria-hidden /> {t('เริ่มต้นใช้งานฟรี')}</>}
            action={trial.action}
          />
        )}
        {packages.map((p) => (
          <Card
            key={p.id}
            name={p.name}
            price={<><span className="text-4xl font-black">{p.amountBaht.toLocaleString()}</span> <span className="text-base font-bold">{t('บาท')}</span></>}
            days={`${p.days} ${t('วัน')}`}
            fit={t(p.tagline || 'ใช้งานตามจำนวนวัน')}
            points={[...common, `${t('เฉลี่ยวันละ')} ${(p.amountBaht / p.days).toFixed(2)} ${t('บาท')}`]}
            badge={p.recommended ? <><Star className="h-3.5 w-3.5 fill-current" aria-hidden /> {t('แนะนำ')}</> : undefined}
            action={
              <button type="button" onClick={() => onSelect(p.id)} disabled={Boolean(busyId)}
                aria-label={`${t('เลือกแพ็กเกจ')} ${p.name}`} className={buttonClass}>
                {busyId === p.id ? t('กำลังสร้าง QR...') : t('เลือกแพ็กเกจ')}
                {busyId !== p.id && <ChevronRight className="h-4 w-4" aria-hidden />}
              </button>
            }
          />
        ))}
      </ul>

      <ul className="mt-5 grid gap-3 rounded-2xl bg-green-50 p-4 sm:grid-cols-3">
        {facts.map(({ icon: Icon, title, text }) => (
          <li key={title} className="flex items-center gap-3">
            <Icon className="h-7 w-7 shrink-0 text-green-700" aria-hidden />
            <div>
              <div className="text-sm font-bold">{title}</div>
              <div className="text-xs text-slate-600">{text}</div>
            </div>
          </li>
        ))}
      </ul>
      <p className="mt-3 flex items-start justify-center gap-2 rounded-xl bg-indigo-50 px-3 py-2 text-xs text-slate-700">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
        {t('แพ็กเกจเป็นสิทธิ์ใช้งาน GOZIPP ตามจำนวนวัน ไม่ใช่ยอดเงินหรือเครดิต และไม่รวมค่าโดยสาร')}
      </p>
    </div>
  );
};

export { buttonClass as passButtonClass };
export default PassPricing;
