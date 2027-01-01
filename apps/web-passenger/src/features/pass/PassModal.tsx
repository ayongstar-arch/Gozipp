'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, CheckCircle2, Download, X } from 'lucide-react';
import { useT } from '@/lib/i18n';
import { apiFetch } from '../../services/api';
import { useUIStore } from '../../stores/uiStore';
import { createPassPayment, saveTopupQr, type TopupPayment } from '../wallet/topup';
import PassPricing from './PassPricing';
import { useActivePass, usePassStore } from './passStore';

const POLL_MS = 5000;
const POLL_LIMIT_MS = 15 * 60 * 1000;

/** Buy a GOZIPP Pass: choose a package, scan the QR, wait for the server to confirm the payment. */
const PassModal: React.FC<{ onClose: () => void; initialPackageId?: string | null }> = ({ onClose, initialPackageId }) => {
  const t = useT();
  const pass = useActivePass();
  const load = usePassStore((s) => s.load);
  const setToastMessage = useUIStore((s) => s.setToastMessage);
  const [payment, setPayment] = useState<TopupPayment | null>(null);
  const [busy, setBusy] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const createQr = async (packageId: string) => {
    const selected = pass?.packages.find((p) => p.id === packageId);
    if (!selected) return;
    setBusyId(packageId);
    try {
      setPayment(await createPassPayment(selected));
    } catch (err: any) {
      setToastMessage('❌ ' + (err?.message || 'ไม่สามารถสร้าง QR ได้ กรุณาลองใหม่'));
      void load(); // the package may have been changed or closed: show the current list
    } finally {
      setBusyId(null);
    }
  };

  // Package already picked on the landing page: go straight to its QR, once.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || !initialPackageId || !pass?.packages.some((p) => p.id === initialPackageId)) return;
    opened.current = true;
    void createQr(initialPackageId);
  });

  // Days are added by the server only after the payment provider confirms; the app never adds them itself.
  const check = useCallback(async (silent: boolean) => {
    if (!payment) return;
    if (!silent) setBusy(true);
    try {
      const res = await apiFetch('/api/v1/credit/topup/confirm', {
        method: 'POST',
        body: JSON.stringify({ paymentRef: payment.paymentRef }),
      });
      if (res?.status === 'CONFIRMED') {
        await load();
        setToastMessage('✅ ได้รับการชำระเงินแล้ว เพิ่มวันใช้งานเรียบร้อย');
        onClose();
      } else if (res?.status === 'FAILED') {
        setPayment(null);
        setToastMessage('❌ การชำระเงินไม่สำเร็จหรือ QR หมดอายุ กรุณาสร้างรายการใหม่');
      } else if (!silent) {
        setToastMessage('⏳ ยังไม่ได้รับการยืนยันจากธนาคาร วันใช้งานจะเพิ่มอัตโนมัติเมื่อชำระสำเร็จ');
      }
    } catch (err: any) {
      if (!silent) setToastMessage('❌ ' + (err?.message || 'ตรวจสอบสถานะไม่สำเร็จ'));
    } finally {
      if (!silent) setBusy(false);
    }
  }, [payment, load, onClose, setToastMessage]);

  useEffect(() => {
    if (!payment) return;
    const started = Date.now();
    const timer = setInterval(() => {
      if (Date.now() - started > POLL_LIMIT_MS) return clearInterval(timer);
      void check(true);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [payment, check]);

  const saveQr = async () => {
    if (!payment) return;
    setToastMessage((await saveTopupQr(payment))
      ? '📥 บันทึกภาพ QR แล้ว เปิดแอปธนาคารเพื่อสแกนได้เลย'
      : '📥 เปิดภาพ QR แล้ว กดค้างที่ภาพเพื่อบันทึก');
  };

  if (!pass) return null;

  // Rendered on <body>: inside the app shell the bottom navigation would cover the payment buttons.
  return createPortal(
    <div className="fixed inset-0 z-[1500] bg-slate-950/70 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4">
      <div role="dialog" aria-modal="true" aria-label="GOZIPP Pass"
        className={`bg-white w-full ${payment ? 'max-w-sm' : 'max-w-md sm:max-w-2xl lg:max-w-6xl'} rounded-t-[32px] sm:rounded-3xl p-6 shadow-2xl max-h-[92vh] overflow-y-auto font-kanit`}>
        <div className="flex items-center justify-between mb-4">
          {payment ? (
            <button onClick={() => setPayment(null)} className="flex items-center gap-1 text-slate-500 text-xs font-bold">
              <ArrowLeft className="w-3.5 h-3.5" /> {t('เปลี่ยนแพ็กเกจ')}
            </button>
          ) : (
            <h2 className="text-xl font-black text-slate-900 sm:text-2xl">
              {t('เลือกแพ็กเกจที่')}<span className="text-green-700">{t('เหมาะกับคุณ')}</span>
            </h2>
          )}
          <button onClick={onClose} aria-label={t('ปิด')}
            className="w-8 h-8 rounded-full bg-slate-100 flex items-center justify-center text-slate-500">
            <X className="w-4 h-4" />
          </button>
        </div>

        {!payment ? (
          <>
            <p className="text-sm text-slate-600 text-center">
              {pass.active
                ? t('วันที่ซื้อจะต่อจากวันใช้งานเดิม ไม่มีวันหาย')
                : t('ใช้งาน GOZIPP ได้ต่อเนื่อง ตามจำนวนวันที่ต้องการ')}
            </p>
            <PassPricing
              packages={pass.packages}
              trialDays={pass.trialDays}
              busyId={busyId}
              onSelect={createQr}
            />
          </>
        ) : (
          <div className="flex flex-col items-center text-center">
            {/* Issued by the API: own-account PromptPay QR or the payment gateway's QR */}
            <img src={payment.qrImageUrl} alt="PromptPay QR Code" className="w-56 h-56 object-contain border border-slate-200 rounded-2xl p-2" />
            <div className="mt-3 text-3xl font-black text-slate-900">
              {payment.amount.toFixed(2)} <span className="text-base text-slate-600">{t('บาท')}</span>
            </div>
            <div className="text-xs text-emerald-700 font-bold mb-1">
              +{payment.passDays} {t('วัน')} {t('เมื่อยืนยันการโอนแล้ว')}
            </div>
            {payment.payeeName && (
              <p className="my-2 w-full rounded-xl bg-slate-50 border border-slate-200 px-3 py-2 text-sm leading-relaxed text-slate-700">
                {t('ชื่อผู้รับเงินในแอปธนาคารคือ')}<br />
                <b className="text-slate-900">{payment.payeeName}</b>
              </p>
            )}
            {payment.expiresAt && (
              <p className="text-sm text-slate-600">
                {t('กรุณาชำระก่อนเวลา')} {new Date(payment.expiresAt).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })}
              </p>
            )}
            <div className="text-xs font-mono text-slate-500 mb-4">{payment.paymentRef}</div>
            <button onClick={saveQr}
              className="w-full py-3 rounded-xl font-bold text-xs text-slate-800 bg-slate-100 border border-slate-300 flex items-center justify-center gap-2 mb-2">
              <Download className="w-4 h-4" /> {t('📥 บันทึกภาพ QR Code (ลงเครื่อง)')}
            </button>
            <button onClick={() => check(false)} disabled={busy}
              className="w-full py-3.5 rounded-xl font-black text-sm text-white bg-emerald-600 disabled:opacity-40 flex items-center justify-center gap-2">
              <CheckCircle2 className="w-4 h-4" /> {t('ฉันโอนเงินเรียบร้อยแล้ว')}
            </button>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
};

export default PassModal;
