/**
 * WalletView.tsx — GoZipp Passenger Wallet
 * Supports Custom Amount Input + PromptPay QR Generation + Save QR to Gallery for Mobile Banking Scan
 */
'use client';
import React, { useEffect, useState, useCallback } from 'react';
import { useAuthStore } from '../../stores/authStore';
import { useUIStore } from '../../stores/uiStore';
import { apiFetch } from '../../services/api';
import { createTopup, saveTopupQr, useTopupPackages, type TopupPayment } from './topup';
import { Download, QrCode, ArrowLeft, CheckCircle2, AlertTriangle, X, Smartphone } from 'lucide-react';
import { useT } from '@/lib/i18n';
import PassCard from '../pass/PassCard';
import { usePassStore } from '../pass/passStore';

interface Transaction {
  id: string;
  type: 'TOPUP' | 'DEDUCT' | 'REFUND' | 'BONUS';
  point_change: number;
  amount_baht?: number;
  note?: string;
  created_at: string;
}

const TXN_ICONS: Record<string, string> = {
  TOPUP: '💰',
  DEDUCT: '🛵',
  REFUND: '↩️',
  BONUS: '🎁',
};

const TXN_LABELS: Record<string, string> = {
  TOPUP: 'เติมเงิน',
  DEDUCT: 'ใช้บริการ GOZIPP',
  REFUND: 'คืนเงิน',
  BONUS: 'โบนัสพิเศษ',
};

const WalletView: React.FC = () => {
  const t = useT();
  const { user } = useAuthStore();
  const { setToastMessage } = useUIStore();
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [isLoading, setIsLoading] = useState(false);

  // Top-up Modal Flow States
  const [showTopup, setShowTopup] = useState(false);
  const [topupStep, setTopupStep] = useState<'INPUT' | 'QR'>('INPUT');
  const { packages, selected: selectedPackage, select: selectPackage, failed: packagesFailed, reload: reloadPackages } =
    useTopupPackages(showTopup);
  const [paymentData, setPaymentData] = useState<TopupPayment | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSavingImage, setIsSavingImage] = useState(false);

  const balance = user?.pointsBalance ?? 0;
  const pass = usePassStore((s) => s.pass);
  const loadPass = usePassStore((s) => s.load);
  useEffect(() => {
    void loadPass();
  }, [loadPass]);

  const effectiveAmount = selectedPackage?.amountBaht ?? 0;
  const effectivePoints = selectedPackage ? selectedPackage.points + selectedPackage.bonusPoints : 0;

  // Display transactions: if history is empty but user has welcome points balance, show welcome bonus transaction
  const displayTransactions: Transaction[] = transactions.length > 0
    ? transactions
    : (balance > 0 && !pass?.enabled ? [{
        id: 'TXN-WELCOME-BONUS',
        type: 'BONUS',
        point_change: balance,
        amount_baht: balance,
        note: t('โบนัสต้อนรับผู้โดยสารใหม่ (Welcome Bonus)'),
        created_at: new Date().toISOString()
      }] : []);

  // Fetch transaction history
  const loadHistory = useCallback(() => {
    if (!user?.id) return;
    setIsLoading(true);
    apiFetch('/api/v1/credit/history')
      .then((data) => {
        if (Array.isArray(data)) setTransactions(data);
        else if (Array.isArray(data.transactions)) setTransactions(data.transactions);
      })
      .catch(() => {})
      .finally(() => setIsLoading(false));
  }, [user?.id]);

  useEffect(() => {
    loadHistory();
  }, [loadHistory, user?.pointsBalance]);

  // Step 1 -> Step 2: Request Topup & Generate PromptPay QR
  const handleGenerateQr = async () => {
    if (!selectedPackage) return;

    setIsSubmitting(true);
    try {
      setPaymentData(await createTopup(selectedPackage.id));
      setTopupStep('QR');
      setToastMessage(`📲 สร้าง QR Code พร้อมเพย์ ${effectiveAmount} บาท สำเร็จ!`);
    } catch (err: any) {
      setToastMessage('❌ ' + (err.message || t('ไม่สามารถสร้างรายการเติมเงินได้')));
    } finally {
      setIsSubmitting(false);
    }
  };

  // Step 2: Save QR Image for Mobile Banking App Scan
  const handleSaveQrImage = async () => {
    if (!paymentData) return;
    setIsSavingImage(true);
    const saved = await saveTopupQr(paymentData);
    setToastMessage(saved
      ? '📥 บันทึกภาพ QR Code ลงเครื่องแล้ว! เปิดแอปธนาคารเพื่อสแกนรูปภาพได้เลย'
      : '📥 เปิดรูปภาพ QR Code แล้ว กดค้างที่ภาพเพื่อบันทึกลงอัลบั้ม');
    setIsSavingImage(false);
  };

  // Step 2: Check payment status. Points are credited by the server only after the bank / Omise
  // confirms the payment; the app never adds points on its own (P0-2).
  const checkPayment = useCallback(async (silent: boolean) => {
    if (!paymentData) return;
    if (!silent) setIsSubmitting(true);
    try {
      const res = await apiFetch('/api/v1/credit/topup/confirm', {
        method: 'POST',
        body: JSON.stringify({ paymentRef: paymentData.paymentRef }),
      });
      if (res?.status === 'CONFIRMED') {
        const bal = await apiFetch('/api/v1/credit/balance').catch(() => null);
        const newBalance = typeof bal?.balance === 'number' ? bal.balance : balance + paymentData.points;
        useAuthStore.getState().updatePointsBalance(newBalance);
        setToastMessage(`✅ ได้รับการชำระเงินแล้ว +${paymentData.points} แต้ม (คงเหลือ ${newBalance} แต้ม)`);
        setShowTopup(false);
        setTopupStep('INPUT');
        setPaymentData(null);
        loadHistory();
      } else if (res?.status === 'FAILED') {
        setToastMessage('❌ การชำระเงินไม่สำเร็จหรือ QR หมดอายุ กรุณาสร้างรายการใหม่');
      } else if (!silent) {
        setToastMessage('⏳ ยังไม่ได้รับการยืนยันจากธนาคาร ระบบจะเติมแต้มให้อัตโนมัติเมื่อชำระสำเร็จ');
      }
    } catch (err: any) {
      if (!silent) setToastMessage('❌ ' + (err.message || t('ตรวจสอบสถานะไม่สำเร็จ')));
    } finally {
      if (!silent) setIsSubmitting(false);
    }
  }, [paymentData, balance, loadHistory, setToastMessage]);

  const handleConfirmPaid = () => checkPayment(false);

  // Poll every 5 s while the QR is shown (up to 15 minutes).
  useEffect(() => {
    if (topupStep !== 'QR' || !paymentData) return;
    const started = Date.now();
    const timer = setInterval(() => {
      if (Date.now() - started > 15 * 60 * 1000) return clearInterval(timer);
      checkPayment(true);
    }, 5000);
    return () => clearInterval(timer);
  }, [topupStep, paymentData, checkPayment]);

  const handleCloseModal = () => {
    setShowTopup(false);
    setTopupStep('INPUT');
    setPaymentData(null);
  };


  return (
    <div className="p-6 pb-24 font-kanit">
      <h2 className="text-2xl font-black text-white mb-6 tracking-tight">{t('กระเป๋าเงิน')}</h2>

      {pass?.enabled && <PassCard onChanged={loadHistory} />}

      {/* Balance Card (points mode only) */}
      {!pass?.enabled && <div
        className={`rounded-[32px] p-8 text-white shadow-2xl mb-6 relative overflow-hidden transition-all ${
          balance < 0
            ? 'bg-gradient-to-br from-rose-600 via-rose-700 to-slate-900 shadow-rose-900/20'
            : 'bg-gradient-to-br from-emerald-500 to-green-700 shadow-emerald-900/20'
        }`}
      >
        <div className="absolute -top-10 -right-10 w-40 h-40 bg-white/10 rounded-full blur-3xl pointer-events-none" />
        <div className="absolute -bottom-8 -left-8 w-32 h-32 bg-white/5 rounded-full pointer-events-none" />
        <div className="relative z-10">
          <div className="text-xs font-bold opacity-70 mb-1 uppercase tracking-widest">
            {balance < 0 ? 'แต้มติดลบ (ค้างชำระฉุกเฉิน)' : t('แต้มคงเหลือ')}
          </div>
          <div className="text-6xl font-black mb-1 tracking-tight">
            {balance.toLocaleString()} <span className="text-xl opacity-70 font-normal">{t('แต้ม')}</span>
          </div>
          {balance < 0 && (
            <div className="inline-flex items-center gap-1.5 bg-black/30 border border-white/20 rounded-full px-3 py-1 text-xs font-bold mb-4">
              <AlertTriangle className="w-3.5 h-3.5 text-rose-300 shrink-0" />
              <span>{t('มียอดค้างชำระฉุกเฉิน เมื่อเติมเงินจะหักลบยอดหนี้อัตโนมัติ')}</span>
            </div>
          )}
          {balance >= 0 && <div className="mb-6" />}
          <button
            id="btn-topup"
            onClick={() => {
              setTopupStep('INPUT');
              setShowTopup(true);
            }}
            className={`w-full font-black py-4 rounded-2xl shadow-lg transition-transform active:scale-[0.98] flex items-center justify-center gap-2 text-sm ${
              balance < 0
                ? 'bg-white text-rose-700 hover:bg-rose-50 shadow-rose-950/20'
                : 'bg-white text-green-700 hover:bg-green-50 shadow-green-950/20'
            }`}
          >
            <span className="text-base">➕</span>
            <span>{balance < 0 ? 'เติมเงินเพื่อเคลียร์ยอดหนี้ (PromptPay)' : t('เติมเงิน / ซื้อแต้ม (PromptPay QR)')}</span>
          </button>
        </div>
      </div>}

      {/* Topup Modal (Step 1: Input / Step 2: PromptPay QR) */}
      {showTopup && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4 animate-in fade-in">
          <div className="bg-white w-full max-w-sm rounded-t-[32px] sm:rounded-3xl p-6 shadow-2xl relative max-h-[92vh] overflow-y-auto">
            <div className="w-12 h-1.5 bg-slate-200 rounded-full mx-auto mb-4 sm:hidden" />

            {topupStep === 'INPUT' ? (
              <>
                {/* Header */}
                <div className="flex items-center justify-between mb-4">
                  <div>
                    <h3 className="text-xl font-black text-slate-900 tracking-tight">{t('เติมเงินกระเป๋า GoZipp')}</h3>
                    <p className="text-xs text-slate-400 mt-0.5">{t('เลือกแพ็กเกจที่ต้องการ (1 บาท = 1 แต้ม)')}</p>
                  </div>
                  <button
                    onClick={handleCloseModal}
                    className="w-8 h-8 rounded-full bg-slate-100 flex items-center justify-center text-slate-500 hover:bg-slate-200 transition-colors"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {/* Preset Chips */}
                <div className="mb-4">
                  <label className="text-xs font-bold text-slate-500 mb-2 block uppercase tracking-wider">
                    {t('เลือกแพ็กเกจ')}
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    {packages.map((pkg) => (
                      <button
                        key={pkg.id}
                        onClick={() => selectPackage(pkg.id)}
                        className={`py-3 px-2 rounded-2xl font-black text-sm border-2 transition-all active:scale-95 text-center ${
                          selectedPackage?.id === pkg.id
                            ? 'border-emerald-500 bg-emerald-50 text-emerald-700 shadow-sm'
                            : 'border-slate-100 bg-slate-50 text-slate-700 hover:border-slate-200'
                        }`}
                      >
                        <div>{pkg.amountBaht} ฿</div>
                        <div className="text-xs font-normal opacity-60 mt-0.5">+{pkg.points + pkg.bonusPoints} แต้ม</div>
                      </button>
                    ))}
                    {packagesFailed && (
                      <button onClick={reloadPackages} className="col-span-3 py-3 text-xs font-bold text-rose-600">
                        {t('โหลดแพ็กเกจไม่สำเร็จ แตะเพื่อลองใหม่')}
                      </button>
                    )}
                  </div>
                </div>

                {/* Balance & Debt Projection */}
                {balance < 0 && selectedPackage && (
                  <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-3 text-xs text-emerald-800 mb-5">
                    <span className="font-bold block mb-1">{t('ระบบจะนำไป Balance หักล้างยอดหนี้อัตโนมัติ:')}</span>
                    <div className="text-xs text-emerald-700">
                      ยอดติดลบ {balance} + เติม {effectivePoints} = แต้มคงเหลือสุทธิ{' '}
                      <strong className="text-emerald-900 font-extrabold">{balance + effectivePoints} แต้ม</strong>
                    </div>
                  </div>
                )}

                {/* Next CTA: Generate PromptPay QR */}
                <div className="space-y-2 pt-1">
                  <button
                    onClick={handleGenerateQr}
                    disabled={!selectedPackage || isSubmitting}
                    className="w-full py-4 rounded-2xl font-black text-sm text-white bg-gradient-to-r from-emerald-500 via-teal-600 to-green-600 hover:brightness-105 active:scale-[0.98] transition-all shadow-lg shadow-emerald-500/25 disabled:opacity-40 flex items-center justify-center gap-2"
                  >
                    {isSubmitting ? (
                      <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                    ) : (
                      <>
                        <QrCode className="w-4 h-4" />
                        <span>สร้าง QR Code พร้อมเพย์ ({effectiveAmount || 0} ฿)</span>
                      </>
                    )}
                  </button>

                  <button
                    onClick={handleCloseModal}
                    className="w-full py-2.5 rounded-xl border border-slate-200 font-bold text-slate-500 hover:text-slate-800 text-xs transition-colors"
                  >
                    {t('ยกเลิก')}
                  </button>
                </div>
              </>
            ) : (
              /* Step 2: PromptPay QR Display & Save for Mobile Banking */
              <div className="flex flex-col items-center text-center animate-in fade-in duration-200">
                {/* Modal Title */}
                <div className="flex items-center justify-between w-full mb-3">
                  <button
                    onClick={() => setTopupStep('INPUT')}
                    className="flex items-center gap-1 text-slate-500 hover:text-slate-800 text-xs font-bold"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>{t('เปลี่ยนจำนวนเงิน')}</span>
                  </button>
                  <button
                    onClick={handleCloseModal}
                    className="w-7 h-7 rounded-full bg-slate-100 flex items-center justify-center text-slate-500 hover:bg-slate-200 transition-colors"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                {/* Thai QR / PromptPay Header Box */}
                <div className="w-full bg-[#003B70] text-white rounded-t-2xl py-2 px-4 flex items-center justify-between shadow-sm">
                  <div className="flex items-center gap-2">
                    <div className="bg-white text-[#003B70] font-black text-xs px-1.5 py-0.5 rounded leading-none">
                      THAI QR
                    </div>
                    <span className="text-xs font-black tracking-wide">{t('พร้อมเพย์ (PromptPay)')}</span>
                  </div>
                  <span className="text-xs text-blue-200 font-medium">{t('สแกนได้ทุกธนาคาร')}</span>
                </div>

                {/* QR Code Image Container */}
                <div className="bg-white border-2 border-[#003B70] border-t-0 rounded-b-2xl p-4 w-full flex flex-col items-center shadow-md mb-3.5">
                  <div className="bg-white p-2 rounded-xl border border-slate-200 shadow-inner inline-block">
                    {/* Issued by the API: own-account PromptPay QR or Omise charge QR */}
                    <img
                      src={paymentData?.qrImageUrl}
                      alt="PromptPay QR Code"
                      className="w-48 h-48 sm:w-52 sm:h-52 object-contain"
                    />
                  </div>

                  <div className="mt-3 text-center">
                    <div className="text-xs text-slate-500 font-medium">{t('จำนวนเงินที่ต้องชำระ')}</div>
                    <div className="text-3xl font-black text-slate-900 tracking-tight">
                      {paymentData?.amount.toFixed(2)} <span className="text-base font-bold text-slate-600">{t('บาท')}</span>
                    </div>
                    <div className="text-xs text-emerald-600 font-bold mt-0.5">
                      ได้รับ +{paymentData?.points} แต้มเมื่อยืนยันการโอนแล้ว
                    </div>
                  </div>
                </div>

                {/* Receiver Info */}
                <div className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-xs text-left mb-3.5 space-y-1">
                  <div className="flex justify-between text-slate-500 text-xs">
                    <span>{t('บัญชีผู้รับ:')}</span>
                    <span className="font-bold text-slate-800">{t('GoZipp Official (พร้อมเพย์)')}</span>
                  </div>
                  <div className="flex justify-between text-slate-500 text-xs">
                    <span>{t('รหัสอ้างอิง:')}</span>
                    <span className="font-mono font-bold text-slate-700 text-xs">{paymentData?.paymentRef}</span>
                  </div>
                </div>

                {/* Instructions pill */}
                <div className="bg-blue-50 border border-blue-200 rounded-xl p-2.5 text-xs text-blue-800 text-left w-full mb-3.5 flex items-start gap-2">
                  <Smartphone className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
                  <div>
                    <strong>{t('วิธีสแกนด้วยโมบายแบงค์กิ้ง:')}</strong>
                    <div className="text-xs text-blue-700 mt-0.5 leading-relaxed">
                      {t('กดปุ่ม')} <strong>{t('"บันทึกภาพ QR Code"')}</strong> {t('ด้านล่าง แล้วเปิดแอปธนาคารของคุณ (K PLUS / SCB EASY / Krungthai NEXT ฯลฯ) เลือก')} <strong>{t('"สแกน"')}</strong> {t('แล้วเลือกภาพจากอัลบั้ม')}
                    </div>
                  </div>
                </div>

                {/* Save QR Image Button */}
                <button
                  onClick={handleSaveQrImage}
                  disabled={isSavingImage}
                  className="w-full py-3 px-4 rounded-xl font-bold text-xs text-slate-800 bg-slate-100 hover:bg-slate-200 border border-slate-300 transition-colors flex items-center justify-center gap-2 mb-2 active:scale-98 shadow-sm"
                >
                  <Download className="w-4 h-4 text-emerald-600" />
                  <span>{isSavingImage ? 'กำลังดาวน์โหลด...' : t('📥 บันทึกภาพ QR Code (ลงเครื่อง)')}</span>
                </button>

                {/* Confirm Paid Button */}
                <button
                  onClick={handleConfirmPaid}
                  disabled={isSubmitting}
                  className="w-full py-3.5 px-4 rounded-xl font-black text-sm text-white bg-gradient-to-r from-emerald-500 to-green-600 hover:brightness-105 active:scale-98 transition-all shadow-lg shadow-emerald-500/25 flex items-center justify-center gap-2"
                >
                  {isSubmitting ? (
                    <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  ) : (
                    <>
                      <CheckCircle2 className="w-4 h-4" />
                      <span>{t('ฉันโอนเงินเรียบร้อยแล้ว')}</span>
                    </>
                  )}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Transaction History */}
      <div>
        <h3 className="font-black text-white mb-4 tracking-tight">{t('รายการธุรกรรม')}</h3>
        {isLoading ? (
          <div className="text-center py-8 text-slate-300">
            <div className="w-8 h-8 border-2 border-green-500 border-t-transparent rounded-full animate-spin mx-auto mb-2" />
          </div>
        ) : displayTransactions.length === 0 ? (
          <div className="text-center py-16 text-slate-400">
            <div className="text-5xl mb-4">📭</div>
            <div className="font-bold mb-1">{t('ยังไม่มีรายการ')}</div>
            <div className="text-xs">{t('ธุรกรรมจะแสดงที่นี่หลังใช้งาน')}</div>
          </div>
        ) : (
          <div className="space-y-3">
            {displayTransactions.map((tx) => (
              <div
                key={tx.id}
                className="bg-white p-4 rounded-2xl border border-slate-100 flex items-center gap-4 shadow-sm"
              >
                <div
                  className={`w-12 h-12 rounded-xl flex items-center justify-center text-xl ${
                    tx.type === 'TOPUP' || tx.type === 'BONUS' ? 'bg-emerald-50' : 'bg-slate-50'
                  }`}
                >
                  {TXN_ICONS[tx.type] || '💳'}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="font-bold text-sm text-slate-800 truncate">
                    {TXN_LABELS[tx.type] || tx.type}
                  </div>
                  <div className="text-xs text-slate-400">
                    {new Date(tx.created_at).toLocaleString('th-TH', {
                      dateStyle: 'short',
                      timeStyle: 'short',
                    })}
                  </div>
                  {tx.note && <div className="text-xs text-slate-500 truncate">{tx.note}</div>}
                </div>
                <div
                  className={`font-black text-sm text-right ${
                    tx.point_change > 0 ? 'text-emerald-600' : 'text-slate-700'
                  }`}
                >
                  <div>{tx.point_change > 0 ? `+${tx.point_change}` : tx.point_change}</div>
                  <div className="text-xs font-medium opacity-60">{t('แต้ม')}</div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

export default WalletView;
