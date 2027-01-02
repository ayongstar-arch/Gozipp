'use client';
import React, { useEffect, useRef, useState } from 'react';
import { Clock, ImagePlus, Upload, XCircle } from 'lucide-react';
import { useT } from '@/lib/i18n';
import { uploadSlip, type BankPayment } from './bankPayment';

/** Slip upload and review status for a pass paid straight into GOZIPP's bank account. Staff decide, never the app. */
const BankSlipStep: React.FC<{
  payment: BankPayment;
  onChange: (payment: BankPayment) => void;
  onRestart: () => void;
}> = ({ payment, onChange, onRestart }) => {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!file) return setPreview(null);
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const send = async () => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      onChange(await uploadSlip(payment.paymentRef, file));
      setFile(null);
    } catch (err: any) {
      setError(err?.message || t('ส่งสลิปไม่สำเร็จ กรุณาลองใหม่'));
    } finally {
      setBusy(false);
    }
  };

  if (payment.status === 'FAILED') {
    return (
      <div className="w-full text-center">
        <XCircle className="mx-auto h-12 w-12 text-red-600" aria-hidden="true" />
        <h3 className="mt-3 text-lg font-black text-slate-900">{t('รายการนี้ไม่ผ่านการตรวจสอบ')}</h3>
        {payment.rejectReason && <p className="mt-2 rounded-xl bg-red-50 p-3 text-sm text-red-800">{payment.rejectReason}</p>}
        <p className="mt-3 text-sm leading-relaxed text-slate-600">
          {t('หากโอนเงินแล้ว อย่าโอนซ้ำ กรุณาติดต่อฝ่ายบริการลูกค้า')}{' '}
          <a href="tel:0952387891" className="inline-block py-2 font-bold text-emerald-700 underline">095-238-7891</a>
        </p>
        <button onClick={onRestart} className="mt-4 min-h-[48px] w-full rounded-xl bg-slate-900 text-sm font-bold text-white">
          {t('เลือกแพ็กเกจใหม่')}
        </button>
      </div>
    );
  }

  if (payment.slip?.status === 'SUBMITTED') {
    return (
      <div className="w-full text-center" role="status">
        <Clock className="mx-auto h-12 w-12 text-amber-600" aria-hidden="true" />
        <h3 className="mt-3 text-lg font-black text-slate-900">{t('ได้รับสลิปแล้ว กำลังรอตรวจสอบ')}</h3>
        <p className="mt-2 text-sm leading-relaxed text-slate-600">
          {t('เจ้าหน้าที่ตรวจสอบเวลา 08:00–17:00 น. เมื่อผ่านแล้ววันใช้งานจะเพิ่มให้ ปิดหน้านี้ได้เลย')}
        </p>
        <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">
          <div><b className="text-slate-900">{payment.amount.toFixed(2)} {t('บาท')}</b> · +{payment.passDays} {t('วัน')}</div>
          <div className="mt-1 break-all font-mono text-xs text-slate-500">{payment.paymentRef}</div>
        </div>
      </div>
    );
  }

  return (
    <div className="w-full">
      {payment.slip?.status === 'REJECTED' && (
        <p role="alert" className="mb-3 rounded-xl border border-red-200 bg-red-50 p-3 text-left text-sm text-red-800">
          <b>{t('กรุณาแนบสลิปใหม่')}</b><br />{payment.slip.reason}
        </p>
      )}
      <p className="mb-3 text-left text-sm leading-relaxed text-slate-600">
        {t('โอนแล้วแนบสลิปที่นี่ เจ้าหน้าที่ตรวจสอบเวลา 08:00–17:00 น. วันใช้งานจะเพิ่มหลังตรวจผ่าน')}
      </p>
      <input ref={input} type="file" accept="image/*" className="sr-only" tabIndex={-1} aria-label={t('เลือกรูปสลิป')}
        onChange={(e) => {
          setError(null);
          setFile(e.target.files?.[0] ?? null);
          e.target.value = '';
        }} />
      {preview && <img src={preview} alt={t('สลิปที่เลือก')} className="mx-auto mb-3 max-h-56 rounded-xl border border-slate-200 object-contain" />}
      <button onClick={() => input.current?.click()} disabled={busy}
        className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl border border-slate-300 bg-slate-100 text-sm font-bold text-slate-800 disabled:opacity-50">
        <ImagePlus className="h-4 w-4" /> {file ? t('เปลี่ยนรูปสลิป') : t('เลือกรูปสลิป')}
      </button>
      {error && <p role="alert" className="mt-2 text-left text-sm text-red-700">{error}</p>}
      <button onClick={send} disabled={!file || busy}
        className="mt-2 flex min-h-[52px] w-full items-center justify-center gap-2 rounded-xl bg-emerald-700 text-base font-black text-white disabled:opacity-40">
        <Upload className="h-4 w-4" /> {busy ? t('กำลังส่งสลิป...') : t('ส่งสลิปให้ตรวจสอบ')}
      </button>
    </div>
  );
};

export default BankSlipStep;
