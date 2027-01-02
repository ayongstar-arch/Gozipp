'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, CheckCircle2, Download, X } from 'lucide-react';
import { useT } from '@/lib/i18n';
import { apiFetch } from '../../services/api';
import { useUIStore } from '../../stores/uiStore';
import { createPassPayment, saveTopupQr, type TopupPayment } from '../wallet/topup';
import PassPricing from './PassPricing';
import BankSlipStep from './BankSlipStep';
import { currentBankPayment, readBankPayment, type BankPayment } from './bankPayment';
import { useActivePass, usePassStore } from './passStore';

const POLL_MS = 5000;
const BANK_POLL_MS = 20000; // staff check slips by hand, so there is no hurry
const POLL_LIMIT_MS = 15 * 60 * 1000;

/** Buy a GOZIPP Pass: choose a package, scan the QR, wait for the server to confirm the payment. */
const PassModal: React.FC<{ onClose: () => void; initialPackageId?: string | null }> = ({ onClose, initialPackageId }) => {
  const t = useT();
  const pass = useActivePass();
  const load = usePassStore((s) => s.load);
  const setToastMessage = useUIStore((s) => s.setToastMessage);
  const [payment, setPayment] = useState<TopupPayment | null>(null);
  /** Set when the money goes into GOZIPP's own account: then a slip is needed and staff decide. */
  const [bankPayment, setBankPayment] = useState<BankPayment | null>(null);
  const [resumed, setResumed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const createQr = async (packageId: string) => {
    const selected = pass?.packages.find((p) => p.id === packageId);
    if (!selected) return;
    setBusyId(packageId);
    try {
      const made = await createPassPayment(selected);
      if (made.providerName === 'BANK') setBankPayment(await readBankPayment(made.paymentRef));
      else setPayment(made);
    } catch (err: any) {
      setToastMessage('❌ ' + (err?.message || 'ไม่สามารถสร้าง QR ได้ กรุณาลองใหม่'));
      void load(); // the package may have been changed or closed: show the current list
    } finally {
      setBusyId(null);
    }
  };

  // Come back to a payment that was left open, so nobody pays twice because they closed the app.
  useEffect(() => {
    let alive = true;
    currentBankPayment()
      .then((open) => alive && open && setBankPayment(open))
      .catch(() => undefined)
      .finally(() => alive && setResumed(true));
    return () => { alive = false; };
  }, []);

  const bankRef = bankPayment?.status === 'PENDING' ? bankPayment.paymentRef : null;
  useEffect(() => {
    if (!bankRef) return;
    const timer = setInterval(async () => {
      const fresh = await readBankPayment(bankRef).catch(() => null);
      if (!fresh) return;
      if (fresh.status === 'CONFIRMED') {
        await load();
        setToastMessage('✅ ตรวจสอบสลิปแล้ว เพิ่มวันใช้งานเรียบร้อย');
        onClose();
      } else {
        // Keep the same QR picture; only the review status matters here.
        setBankPayment((old) => (old?.paymentRef === fresh.paymentRef ? fresh : old));
      }
    }, BANK_POLL_MS);
    return () => clearInterval(timer);
  }, [bankRef, load, onClose, setToastMessage]);

  const shown = payment ?? bankPayment;
  const awaitingTransfer = bankPayment?.status === 'PENDING' && bankPayment.slip?.status !== 'SUBMITTED';
  const back = () => { setPayment(null); setBankPayment(null); };

  // Package already picked on the landing page: go straight to its QR, once.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || !resumed || bankPayment || !initialPackageId || !pass?.packages.some((p) => p.id === initialPackageId)) return;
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
    if (!shown?.qrImageUrl) return;
    setToastMessage((await saveTopupQr({ qrImageUrl: shown.qrImageUrl, amount: shown.amount }))
      ? '📥 บันทึกภาพ QR แล้ว เปิดแอปธนาคารเพื่อสแกนได้เลย'
      : '📥 เปิดภาพ QR แล้ว กดค้างที่ภาพเพื่อบันทึก');
  };

  if (!pass) return null;

  // Rendered on <body>: inside the app shell the bottom navigation would cover the payment buttons.
  return createPortal(
    <div className="fixed inset-0 z-[1500] bg-slate-950/70 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4">
      <div role="dialog" aria-modal="true" aria-label="GOZIPP Pass"
        className={`bg-white w-full ${shown ? 'max-w-sm' : 'max-w-md sm:max-w-2xl lg:max-w-6xl'} rounded-t-[32px] sm:rounded-3xl p-6 shadow-2xl max-h-[92vh] overflow-y-auto font-kanit`}>
        <div className="flex items-center justify-between mb-4">
          {bankPayment && !payment && !awaitingTransfer ? (
            <h2 className="text-lg font-black text-slate-900">{t('สถานะการซื้อ')}</h2>
          ) : shown ? (
            <button onClick={back} className="flex min-h-[44px] items-center gap-1 text-slate-600 text-sm font-bold">
              <ArrowLeft className="w-3.5 h-3.5" /> {t('เปลี่ยนแพ็กเกจ')}
            </button>
          ) : (
            <h2 className="text-xl font-black text-slate-900 sm:text-2xl">
              {t('เลือกแพ็กเกจที่')}<span className="text-green-700">{t('เหมาะกับคุณ')}</span>
            </h2>
          )}
          <button onClick={onClose} aria-label={t('ปิด')}
            className="w-11 h-11 shrink-0 rounded-full bg-slate-100 flex items-center justify-center text-slate-500">
            <X className="w-4 h-4" />
          </button>
        </div>

        {!shown ? (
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
        ) : bankPayment && !payment ? (
          <div className="flex flex-col items-center text-center">
            {awaitingTransfer && (
              <>
                {bankPayment.qrImageUrl && (
                  <img src={bankPayment.qrImageUrl} alt="PromptPay QR Code" className="w-56 h-56 object-contain border border-slate-200 rounded-2xl p-2" />
                )}
                <div className="mt-3 text-3xl font-black text-slate-900">
                  {bankPayment.amount.toFixed(2)} <span className="text-base text-slate-600">{t('บาท')}</span>
                </div>
                <div className="text-sm text-emerald-700 font-bold">+{bankPayment.passDays} {t('วัน')}</div>
                {bankPayment.bank && (
                  <p className="my-2 w-full rounded-xl bg-slate-50 border border-slate-200 px-3 py-2 text-sm leading-relaxed text-slate-700">
                    {t('ตรวจชื่อผู้รับก่อนโอน')}<br />
                    <b className="text-slate-900">{bankPayment.bank.accountName}</b><br />
                    {bankPayment.bank.bankName}{bankPayment.bank.accountNo ? ` · ${bankPayment.bank.accountNo}` : ''}
                  </p>
                )}
                <div className="mb-3 break-all text-xs font-mono text-slate-500">{bankPayment.paymentRef}</div>
                <button onClick={saveQr}
                  className="mb-4 flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl border border-slate-300 bg-slate-100 text-sm font-bold text-slate-800">
                  <Download className="w-4 h-4" /> {t('บันทึกภาพ QR')}
                </button>
              </>
            )}
            <BankSlipStep payment={bankPayment} onChange={setBankPayment} onRestart={back} />
          </div>
        ) : payment && (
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
