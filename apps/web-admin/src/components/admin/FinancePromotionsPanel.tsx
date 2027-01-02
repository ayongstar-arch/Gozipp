'use client';

import React, { useEffect, useState, useCallback, useMemo } from 'react';
import {
  AlertCircle,
  Bike,
  CalendarDays,
  Car,
  CheckCircle2,
  CreditCard,
  Download,
  Gift,
  Lock,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Users,
  Wallet,
  X,
  XCircle,
} from 'lucide-react';
import { adminFetch } from '@/lib/adminApi';
import { adjustPassDays, usePassCatalog, type PassOverview } from '@/lib/passMode';
import PassOverviewPanel from './PassOverviewPanel';
import PointOfferForm from './PointOfferForm';
import ReferralReportPanel from './ReferralReportPanel';
import DriverRewardsPanel from './DriverRewardsPanel';
import RefundPaymentModal from './RefundPaymentModal';
import StripeMoneyCard from './StripeMoneyCard';
import BankTransferPanel from './BankTransferPanel';
import { useAdminStore } from '@/stores/adminStore';

interface LedgerEntry {
  id: string;
  tripId: string;
  passengerId?: string;
  serviceType?: string;
  date: string;
  totalFare: number;
  driverEarning: number;
  systemFee: number;
  access?: 'PASS' | 'FREE' | null;
  status: string;
  pickup: string;
  destination: string;
}

interface LedgerResponse {
  summary: {
    totalGrossVolume: number;
    totalDriverEarnings: number;
    totalPlatformFeesCollected: number;
    netPlatformRevenueExVat?: number;
    vat7PctAmount?: number;
    totalTopupsBaht?: number;
    totalRefundsPoints?: number;
    motoTrips?: number;
    taxiTrips?: number;
    completedCount: number;
  };
  ledgerEntries: LedgerEntry[];
}

interface TopupItem {
  paymentRef: string;
  passengerId: string;
  passengerName: string;
  passengerPhone: string;
  providerName: string;
  paymentMethod: string;
  amountBaht: number;
  bonusPoints: number;
  passPackageId?: string | null;
  passDays?: number;
  status: string;
  /** What Stripe says about the refund; requires_action = waiting for the customer's bank account. */
  refundStatus?: string | null;
  createdAt: string;
  confirmedAt?: string | null;
}

interface PromotionItem {
  id: string;
  code: string;
  name: string;
  type: string;
  discountPoints: number;
  bonusPoints: number;
  minTopupAmount: number;
  isFreeRide: boolean;
  usedCount: number;
  maxTotalUsage: number;
  isActive: boolean;
  description?: string;
}

type FinanceTab = 'packages' | 'topups' | 'ledger' | 'campaigns' | 'driverRewards';

const QUICK_DAYS = [1, 3, 7, 14];

export default function FinancePromotionsPanel() {
  const adminUser = useAdminStore((s) => s.adminUser);
  const catalog = usePassCatalog();
  const passOn = catalog.enabled;

  const [refreshKey, setRefreshKey] = useState(0);
  const [activeTab, setActiveTab] = useState<FinanceTab>(passOn ? 'packages' : 'ledger');
  const [ledger, setLedger] = useState<LedgerResponse | null>(null);
  const [passOverview, setPassOverview] = useState<PassOverview | null>(null);
  const [topups, setTopups] = useState<TopupItem[]>([]);
  const [promos, setPromos] = useState<PromotionItem[]>([]);
  const [referralDays, setReferralDays] = useState<number>(3);
  const [referralBonusPoints, setReferralBonusPoints] = useState<number>(0);
  const [driverReferralPoints, setDriverReferralPoints] = useState<number>(0);
  const [savingReferral, setSavingReferral] = useState(false);

  const [topupStatusFilter, setTopupStatusFilter] = useState<'ALL' | 'PENDING' | 'CONFIRMED' | 'FAILED' | 'REFUND'>('ALL');
  const [refundItem, setRefundItem] = useState<TopupItem | null>(null);
  const [topupSearch, setTopupSearch] = useState('');
  const [verifyModal, setVerifyModal] = useState<{ item: TopupItem; note: string; busy: boolean } | null>(null);

  const [reconcileResult, setReconcileResult] = useState<any | null>(null);
  const [dailyCloseModal, setDailyCloseModal] = useState(false);
  const [dailyCloseBusy, setDailyCloseBusy] = useState(false);
  const [aiSummary, setAiSummary] = useState<string | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Day compensation / legacy refund form
  const [refundForm, setRefundForm] = useState({ passengerId: '', tripId: '', points: 1, reason: '' });

  // Legacy campaign form (only shown when passOn === false)
  const [promoForm, setPromoForm] = useState({
    code: '',
    name: '',
    type: 'PROMO_CODE',
    discountPoints: 5,
    bonusPoints: 10,
    minTopupAmount: 50,
    isFreeRide: false,
    maxUsagePerUser: 1,
    maxTotalUsage: 500,
    maxBudgetPoints: 2500,
    description: '',
  });

  const notify = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 4000);
  };

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ledRes, topRes, proRes, passRes, refRes] = await Promise.all([
        adminFetch<LedgerResponse>('/api/v1/admin/finance/ledger?limit=100'),
        adminFetch<{ topups: TopupItem[] }>('/api/v1/admin/finance/topups?limit=100').catch(() => ({ topups: [] })),
        adminFetch<{ promotions: PromotionItem[] }>('/api/v1/admin/promotions').catch(() => ({ promotions: [] })),
        adminFetch<PassOverview>('/api/v1/admin/pass/overview').catch(() => null),
        adminFetch<{ referralDays?: number; referralPoints?: number; referralBonusPoints?: number; driverReferralPoints?: number }>('/api/v1/admin/config/referral').catch(() => null),
      ]);
      setLedger(ledRes);
      setTopups(Array.isArray(topRes?.topups) ? topRes.topups : []);
      setPromos(Array.isArray(proRes?.promotions) ? proRes.promotions : []);
      setPassOverview(passRes && passRes.enabled ? passRes : null);
      if (refRes && typeof refRes.referralDays === 'number') setReferralDays(refRes.referralDays);
      setReferralBonusPoints(refRes?.referralBonusPoints ?? 0);
      setDriverReferralPoints(refRes?.driverReferralPoints ?? 0);
      setRefreshKey((k) => k + 1);
    } catch (e: any) {
      setError(e?.message || 'โหลดข้อมูลการเงินและแพ็กเกจ GOZIPP Pass ไม่สำเร็จ');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const pendingTopupsCount = useMemo(
    () => topups.filter((t) => t.status === 'PENDING').length,
    [topups],
  );

  const filteredTopups = useMemo(() => {
    const q = topupSearch.trim().toLowerCase();
    return topups.filter((t) => {
      if (topupStatusFilter === 'REFUND' ? !t.status.startsWith('REFUND') : topupStatusFilter !== 'ALL' && t.status !== topupStatusFilter) return false;
      if (!q) return true;
      return (
        t.paymentRef.toLowerCase().includes(q) ||
        (t.passengerName || '').toLowerCase().includes(q) ||
        (t.passengerPhone || '').toLowerCase().includes(q) ||
        (t.passPackageId || '').toLowerCase().includes(q)
      );
    });
  }, [topups, topupStatusFilter, topupSearch]);

  const handleConfirmVerifyTopup = async () => {
    if (!verifyModal) return;
    setVerifyModal((prev) => (prev ? { ...prev, busy: true } : null));
    setError(null);
    try {
      const res = await adminFetch<{ message?: string }>(
        `/api/v1/admin/finance/topups/${encodeURIComponent(verifyModal.item.paymentRef)}/verify`,
        {
          method: 'POST',
          body: JSON.stringify({ note: verifyModal.note.trim() || 'ตรวจสอบสลิปธนาคารถูกต้อง' }),
        },
      );
      notify(res?.message || `อนุมัติรายการ ${verifyModal.item.paymentRef} สำเร็จ`);
      setVerifyModal(null);
      loadData();
    } catch (e: any) {
      setError(e?.message || 'อนุมัติรายการไม่สำเร็จ');
      setVerifyModal((prev) => (prev ? { ...prev, busy: false } : null));
    }
  };

  const handleRefundSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!refundForm.passengerId.trim() || !refundForm.reason.trim()) return;
    setError(null);
    try {
      if (passOn) {
        await adjustPassDays({
          passengerId: refundForm.passengerId.trim(),
          days: refundForm.points,
          reason: refundForm.reason.trim(),
          ...(refundForm.tripId.trim() ? { tripId: refundForm.tripId.trim() } : {}),
        });
        notify(`เพิ่มวันใช้งาน +${refundForm.points} วันให้ผู้โดยสารสำเร็จ`);
      } else {
        const res = await adminFetch<{ message?: string }>('/api/v1/admin/finance/refund', {
          method: 'POST',
          body: JSON.stringify(refundForm),
        });
        notify(res?.message || 'คืนแต้มเข้ากระเป๋าผู้โดยสารสำเร็จ');
      }
      setRefundForm({ passengerId: '', tripId: '', points: passOn ? 1 : 2, reason: '' });
      loadData();
    } catch (e: any) {
      setError(e?.message || 'ดำเนินการไม่สำเร็จ');
    }
  };

  const handleSaveReferralDays = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingReferral(true);
    setError(null);
    try {
      await adminFetch('/api/v1/admin/config/referral', {
        method: 'POST',
        body: JSON.stringify({ days: referralDays, bonusPoints: referralBonusPoints, driverPoints: driverReferralPoints }),
      });
      notify(`บันทึกแล้ว: ผู้โดยสารได้ ${referralDays} วัน และ ${referralBonusPoints} แต้ม, คนขับได้ ${driverReferralPoints} แต้ม ต่อผู้สมัครใหม่ 1 คน`);
    } catch (err: any) {
      setError(err?.message || 'บันทึกรางวัลชวนเพื่อนไม่สำเร็จ');
    } finally {
      setSavingReferral(false);
    }
  };

  const handleCreatePromo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!promoForm.code.trim() || !promoForm.name.trim()) return;
    try {
      await adminFetch('/api/v1/admin/promotions', {
        method: 'POST',
        body: JSON.stringify({
          ...promoForm,
          code: promoForm.code.trim().toUpperCase(),
        }),
      });
      notify(`สร้างแคมเปญรหัส "${promoForm.code.toUpperCase()}" ลง PostgreSQL สำเร็จ`);
      setPromoForm({
        code: '',
        name: '',
        type: 'PROMO_CODE',
        discountPoints: 5,
        bonusPoints: 10,
        minTopupAmount: 50,
        isFreeRide: false,
        maxUsagePerUser: 1,
        maxTotalUsage: 500,
        maxBudgetPoints: 2500,
        description: '',
      });
      loadData();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleTogglePromo = async (id: string, isActive: boolean) => {
    try {
      await adminFetch(`/api/v1/admin/promotions/${encodeURIComponent(id)}/toggle`, {
        method: 'POST',
        body: JSON.stringify({ isActive: !isActive }),
      });
      notify(`เปลี่ยนสถานะแคมเปญสำเร็จ`);
      loadData();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleRunReconcile = async (autoHeal = false) => {
    try {
      const res = await adminFetch<any>(`/api/v1/admin/finance/reconcile${autoHeal ? '?autoHeal=true' : ''}`);
      setReconcileResult(res);
      notify(
        autoHeal
          ? `กระทบยอดและปรับสมดุลบัญชีเรียบร้อย (แก้ไข ${res.healedCount} บัญชี)`
          : `ตรวจสมดุลบัญชีคู่แล้ว ${res.checkedCount} บัญชี (พบความคลาดเคลื่อน ${res.discrepanciesCount} บัญชี)`,
      );
    } catch (e: any) {
      setError(e.message);
    }
  };

  const handleDailyClose = async () => {
    setDailyCloseBusy(true);
    try {
      const res = await adminFetch<any>('/api/v1/admin/finance/daily-close', {
        method: 'POST',
        body: JSON.stringify({ closedBy: adminUser?.username || 'FINANCE' }),
      });
      setDailyCloseModal(false);
      notify(`ปิดงบรายวันสำเร็จ (Seal Hash: ${String(res.sealHash || '').slice(0, 14)}...)`);
    } catch (e: any) {
      setDailyCloseModal(false);
      setError(e.message);
    } finally {
      setDailyCloseBusy(false);
    }
  };

  const handleRunAiSummary = async () => {
    setAiLoading(true);
    try {
      const res = await adminFetch<{ summary?: string }>('/api/v1/admin/ai/summary', {
        method: 'POST',
        body: JSON.stringify({ context: { summary: ledger?.summary, passOverview } }),
      });
      setAiSummary(res?.summary || 'ระบบวิเคราะห์สรุปผลเรียบร้อยแล้ว');
    } catch (e: any) {
      setError(e.message);
    } finally {
      setAiLoading(false);
    }
  };

  const handleExportCsv = () => {
    const rows = ledger?.ledgerEntries || [];
    const csvSafeCell = (v: unknown) => {
      const s = String(v ?? '');
      const neutralized = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
      return `"${neutralized.replace(/"/g, '""')}"`;
    };
    const header = [
      'LedgerID',
      'TripID',
      'Service',
      'Date',
      'FareTHB_Driver100Pct',
      ...(passOn ? ['RideAccess'] : ['SystemFeePoints', 'VAT7Pct']),
      'Status',
    ];
    const csv = [
      header.join(','),
      ...rows.map((r) =>
        [
          r.id,
          r.tripId,
          r.serviceType || 'MOTO',
          r.date,
          r.driverEarning,
          ...(passOn ? [r.access || ''] : [r.systemFee, ((r.systemFee * 7) / 107).toFixed(2)]),
          r.status,
        ]
          .map(csvSafeCell)
          .join(','),
      ),
    ].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `gozipp-finance-ledger-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const passTotalBaht = passOverview?.salesBaht.total ?? ledger?.summary?.totalPlatformFeesCollected ?? 0;
  const passVat7 = Number(((passTotalBaht * 7) / 107).toFixed(2));
  const totalDaysGranted30 = passOverview
    ? passOverview.days30Days.purchased +
      passOverview.days30Days.rewards +
      passOverview.days30Days.converted +
      passOverview.days30Days.staff
    : 0;
  const legacyTopupBaht = ledger?.summary?.totalTopupsBaht ?? 0;
  const legacyRefundPts = ledger?.summary?.totalRefundsPoints ?? 0;

  return (
    <div className="p-4 sm:p-6 space-y-4 sm:space-y-6">
      {error && (
        <div role="alert" className="p-3.5 rounded-2xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs font-semibold flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
          <span>{error}</span>
        </div>
      )}
      {toast && (
        <div role="status" className="p-3.5 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-semibold flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{toast}</span>
        </div>
      )}

      {/* Unified 4-Card KPI Row (eliminates duplicate 8-card stack) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5 sm:gap-4">
        <div className="admin-glass rounded-2xl p-4 sm:p-5 border border-emerald-500/20">
          <div className="text-[11px] font-semibold text-emerald-400">ค่าโดยสารถึงมือคนขับ 100% (GP 0%)</div>
          <div className="text-2xl font-bold text-emerald-400 tabular-nums mt-1">
            ฿{(ledger?.summary?.totalDriverEarnings || 0).toLocaleString()}
          </div>
          <div className="text-[11px] text-slate-400 mt-1">วิน + แท็กซี่ ไม่หักคอมมิชชันคนขับ</div>
        </div>

        <div className="admin-glass rounded-2xl p-4 sm:p-5">
          <div className="text-[11px] font-semibold text-sky-400">
            {passOn ? 'รายได้ขายแพ็กเกจ GOZIPP Pass' : 'รายได้ค่าธรรมเนียมระบบ (แต้ม)'}
          </div>
          <div className="text-2xl font-bold text-sky-400 tabular-nums mt-1">
            ฿{passTotalBaht.toLocaleString()}
          </div>
          <div className="text-[11px] text-slate-400 mt-1 tabular-nums">
            {passOn && passOverview
              ? `วันนี้ ฿${passOverview.salesBaht.today.toLocaleString()} • 30 วัน ฿${passOverview.salesBaht.last30Days.toLocaleString()} • VAT 7%: ฿${passVat7.toLocaleString()}`
              : `สุทธิก่อน VAT: ฿${ledger?.summary?.netPlatformRevenueExVat ?? 0} • VAT 7%: ฿${ledger?.summary?.vat7PctAmount ?? 0}`}
          </div>
        </div>

        {passOn ? (
          <div className="admin-glass rounded-2xl p-4 sm:p-5">
            <div className="text-[11px] font-semibold text-amber-300">สมาชิกผู้โดยสาร GOZIPP Pass</div>
            <div className="text-2xl font-bold text-white tabular-nums mt-1">
              {(passOverview?.members.withPass ?? 0).toLocaleString()} <span className="text-sm font-medium text-slate-400">คนมี Pass</span>
            </div>
            <div className="text-[11px] text-slate-400 mt-1 tabular-nums">
              ทดลองฟรี {passOverview?.rules?.trialDays ?? catalog.trialDays ?? 14} วัน: {(passOverview?.members.onTrial ?? 0).toLocaleString()} • หมดอายุ: {(passOverview?.members.expired ?? 0).toLocaleString()}
            </div>
          </div>
        ) : (
          <div className="admin-glass rounded-2xl p-4 sm:p-5">
            <div className="text-[11px] font-semibold text-amber-300">ยอดเติมแต้มยืนยันแล้วสะสม</div>
            <div className="text-2xl font-bold text-white tabular-nums mt-1">
              ฿{legacyTopupBaht.toLocaleString()}
            </div>
            <div className="text-[11px] text-slate-400 mt-1">จากตาราง wallet_transactions จริง</div>
          </div>
        )}

        {passOn ? (
          <div className="admin-glass rounded-2xl p-4 sm:p-5">
            <div className="text-[11px] font-semibold text-slate-300">วันใช้งานที่ออกให้ (30 วันล่าสุด)</div>
            <div className="text-2xl font-bold text-white tabular-nums mt-1">
              +{totalDaysGranted30.toLocaleString()} <span className="text-sm font-medium text-slate-400">วัน</span>
            </div>
            <div className="text-[11px] text-slate-400 mt-1 tabular-nums">
              ซื้อ {passOverview?.days30Days.purchased ?? 0} • ชวนเพื่อน {passOverview?.days30Days.rewards ?? 0} • แปลงแต้ม {passOverview?.days30Days.converted ?? 0} • ทีมงาน {passOverview?.days30Days.staff ?? 0}
            </div>
          </div>
        ) : (
          <div className="admin-glass rounded-2xl p-4 sm:p-5">
            <div className="text-[11px] font-semibold text-rose-300">ยอดคืนแต้มสะสม (Refunds)</div>
            <div className="text-2xl font-bold text-rose-300 tabular-nums mt-1">
              {legacyRefundPts.toLocaleString()} แต้ม
            </div>
            <div className="text-[11px] text-slate-400 mt-1">ป้องกันคืนซ้ำด้วย Idempotency Key</div>
          </div>
        )}
      </div>

      {/* Sub-navigation Tabs + Actions Toolbar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center max-w-full gap-1.5 bg-slate-950 p-1.5 rounded-2xl border border-white/10 whitespace-nowrap">
          {passOn && (
            <button
              type="button"
              onClick={() => setActiveTab('packages')}
              className={`min-h-[38px] px-3.5 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 transition-colors ${
                activeTab === 'packages' ? 'bg-emerald-500 text-slate-950' : 'text-slate-400 hover:text-white'
              }`}
            >
              <CalendarDays className="w-3.5 h-3.5" />
              <span>แพ็กเกจ & ราคาขาย</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setActiveTab('topups')}
            className={`min-h-[38px] px-3.5 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 transition-colors ${
              activeTab === 'topups' ? 'bg-emerald-500 text-slate-950' : 'text-slate-400 hover:text-white'
            }`}
          >
            <CreditCard className="w-3.5 h-3.5" />
            <span>{passOn ? 'รายการชำระเงินซื้อ Pass' : 'อนุมัติเติมเงิน'}</span>
            {pendingTopupsCount > 0 && (
              <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold tabular-nums ${
                activeTab === 'topups' ? 'bg-slate-950/20 text-slate-950' : 'bg-amber-500/20 text-amber-300'
              }`}>
                {pendingTopupsCount}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('ledger')}
            className={`min-h-[38px] px-3.5 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 transition-colors ${
              activeTab === 'ledger' ? 'bg-emerald-500 text-slate-950' : 'text-slate-400 hover:text-white'
            }`}
          >
            <Wallet className="w-3.5 h-3.5" />
            <span>{passOn ? 'บัญชีทริป GP 0% & ชดเชยวัน' : 'บัญชีแยกประเภท & คืนแต้ม'}</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('campaigns')}
            className={`min-h-[38px] px-3.5 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 transition-colors ${
              activeTab === 'campaigns' ? 'bg-emerald-500 text-slate-950' : 'text-slate-400 hover:text-white'
            }`}
          >
            <Gift className="w-3.5 h-3.5" />
            <span>{passOn ? 'ชวนเพื่อน & แลกแต้ม' : `แคมเปญ & รหัสคูปอง (${promos.length})`}</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('driverRewards')}
            className={`min-h-[38px] px-3.5 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 transition-colors ${
              activeTab === 'driverRewards' ? 'bg-emerald-500 text-slate-950' : 'text-slate-400 hover:text-white'
            }`}
          >
            <Gift className="w-3.5 h-3.5" />
            <span>ของรางวัลคนขับ</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadData()}
            className="min-h-[38px] px-3 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-white font-semibold text-xs inline-flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>รีเฟรช</span>
          </button>
          <button
            type="button"
            onClick={() => setDailyCloseModal(true)}
            className="min-h-[38px] px-3.5 py-2 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-300 font-semibold text-xs inline-flex items-center gap-1.5"
          >
            <Lock className="w-3.5 h-3.5" />
            <span>ปิดงบรายวัน (Seal)</span>
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            className="min-h-[38px] px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-white font-semibold text-xs inline-flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export CSV</span>
          </button>
        </div>
      </div>

      {/* TAB 1: GOZIPP PASS PACKAGE CATALOG */}
      {activeTab === 'packages' && passOn && (
        <div className="admin-glass rounded-2xl p-4 sm:p-6">
          <PassOverviewPanel embedded refreshKey={refreshKey} onChanged={() => void loadData()} />
        </div>
      )}

      {/* TAB 2: PASS PURCHASES / TOPUP VERIFICATION */}
      {activeTab === 'topups' && <BankTransferPanel refreshKey={refreshKey} onChanged={(message) => { notify(message); void loadData(); }} />}
      {activeTab === 'topups' && <StripeMoneyCard refreshKey={refreshKey} />}
      {activeTab === 'topups' && (
        <div className="admin-glass rounded-2xl p-4 sm:p-6 space-y-4">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <CreditCard className="w-5 h-5 text-emerald-400 shrink-0" />
                <span>{passOn ? 'รายการชำระเงินซื้อ GOZIPP Pass' : 'รายการแจ้งเติมแต้ม PromptPay'} ({filteredTopups.length})</span>
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                รายการ Stripe / Omise ยืนยันอัตโนมัติ ส่วนการโอนเข้าบัญชีตรงต้องอนุมัติก่อน ระบบจึงจะเพิ่มวันใช้งาน
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1 sm:flex-none min-w-[200px]">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={topupSearch}
                  onChange={(e) => setTopupSearch(e.target.value)}
                  placeholder="ค้นหา Ref, เบอร์, ชื่อ..."
                  className="h-9 w-full bg-slate-950 border border-white/10 rounded-xl pl-8 pr-3 text-xs text-white placeholder:text-slate-500 outline-none focus:border-emerald-500"
                />
              </div>
              <div className="flex items-center gap-1 bg-slate-950 p-1 rounded-xl border border-white/10 text-[11px] font-semibold">
                {(['ALL', 'PENDING', 'CONFIRMED', 'FAILED', 'REFUND'] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setTopupStatusFilter(st)}
                    className={`px-2.5 py-1 rounded-lg transition-colors ${
                      topupStatusFilter === st
                        ? 'bg-emerald-500 text-slate-950 font-bold'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {st === 'ALL' ? 'ทั้งหมด' : st === 'PENDING' ? 'รอตรวจ' : st === 'CONFIRMED' ? 'สำเร็จ' : st === 'REFUND' ? 'คืนเงิน' : 'ล้มเหลว'}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="overflow-x-auto rounded-2xl border border-white/10 bg-slate-950/60">
            <table className="w-full min-w-[680px] text-left text-xs whitespace-nowrap tabular-nums">
              <thead className="bg-slate-900 text-slate-400 border-b border-white/10">
                <tr>
                  <th className="py-3 px-4">เลขอ้างอิง / วันที่</th>
                  <th className="py-3 px-4">ผู้โดยสาร</th>
                  <th className="py-3 px-4">ช่องทาง</th>
                  <th className="py-3 px-4 text-right">ยอดชำระ</th>
                  <th className="py-3 px-4 text-right">{passOn ? 'แพ็กเกจ / วัน' : 'โบนัส'}</th>
                  <th className="py-3 px-4">สถานะ</th>
                  <th className="py-3 px-4 text-right">การจัดการ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {filteredTopups.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-12 text-center text-slate-500">
                      ยังไม่มีรายการชำระเงินตามเงื่อนไขที่เลือก
                    </td>
                  </tr>
                ) : (
                  filteredTopups.map((t) => (
                    <tr key={t.paymentRef} className="hover:bg-white/[0.02]">
                      <td className="py-3 px-4">
                        <div className="font-mono font-semibold text-white">{t.paymentRef}</div>
                        <div className="text-[10px] text-slate-500">{new Date(t.createdAt).toLocaleString('th-TH')}</div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-semibold text-slate-200">{t.passengerName || 'ผู้โดยสาร GOZIPP'}</div>
                        <div className="text-[10px] font-mono text-slate-500">{t.passengerPhone || t.passengerId?.slice(0, 8)}</div>
                      </td>
                      <td className="py-3 px-4 text-slate-300">
                        {t.providerName === 'STRIPE' ? 'Stripe PromptPay' : t.paymentMethod || t.providerName}
                      </td>
                      <td className="py-3 px-4 text-right font-mono font-bold text-emerald-400">
                        ฿{t.amountBaht.toLocaleString()}
                      </td>
                      <td className="py-3 px-4 text-right">
                        {t.passPackageId ? (
                          <span className="inline-flex rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[10px] font-bold text-emerald-300">
                            {t.passPackageId} • +{t.passDays} วัน
                          </span>
                        ) : (
                          <span className="text-slate-400 font-mono">
                            {passOn ? 'แต้มเดิม' : `+${t.bonusPoints}`}
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-bold ${
                            t.status === 'CONFIRMED'
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : t.status === 'PENDING'
                              ? 'bg-amber-500/20 text-amber-300'
                              : 'bg-red-500/15 text-red-300'
                          }`}
                        >
                          {t.status === 'REFUNDED' ? (t.refundStatus === 'succeeded' ? 'คืนเงินแล้ว' : 'กำลังคืนเงิน') : t.status === 'REFUNDING' ? 'คืนเงินค้างอยู่' : t.status === 'REFUND_FAILED' ? 'คืนเงินไม่สำเร็จ' : t.status}
                        </span>
                        {t.status === 'REFUNDED' && t.refundStatus && t.refundStatus !== 'succeeded' && (
                          <div className="mt-1 text-[10px] text-amber-300">
                            {t.refundStatus === 'requires_action' ? 'รอลูกค้าแจ้งเลขบัญชีทางอีเมล' : 'Stripe กำลังโอนคืน'}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right">
                        {t.providerName === 'STRIPE' && t.passPackageId && ['CONFIRMED', 'REFUNDING', 'REFUND_FAILED'].includes(t.status) ? (
                          <button
                            type="button"
                            onClick={() => setRefundItem(t)}
                            className="min-h-[34px] px-3 py-1.5 rounded-lg border border-rose-400/40 text-rose-300 hover:bg-rose-500/10 font-bold text-[11px] inline-flex items-center gap-1"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>{t.status === 'CONFIRMED' ? 'คืนเงิน' : 'คืนเงินอีกครั้ง'}</span>
                          </button>
                        ) : t.providerName === 'BANK' ? (
                          <span className="text-[11px] text-slate-400">{t.status === 'PENDING' ? 'ตรวจในเมนูตรวจสลิป' : 'เรียบร้อย'}</span>
                        ) : t.status === 'PENDING' ? (
                          <button
                            type="button"
                            onClick={() =>
                              setVerifyModal({
                                item: t,
                                note: 'ตรวจสอบสลิปธนาคารถูกต้อง',
                                busy: false,
                              })
                            }
                            className="min-h-[34px] px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-[11px] inline-flex items-center gap-1"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>{t.providerName === 'STRIPE' ? 'ตรวจกับ Stripe' : t.passPackageId ? 'อนุมัติเปิด Pass' : 'อนุมัติเติมเงิน'}</span>
                          </button>
                        ) : (
                          <span className="text-[11px] text-slate-500">เรียบร้อย</span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: RIDE ACCESS LEDGER (GP 0%) & DAY COMPENSATION */}
      {activeTab === 'ledger' && (
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-5">
          <div className="xl:col-span-2 admin-glass rounded-2xl p-4 sm:p-6 space-y-4">
            <h3 className="text-base font-bold text-white flex items-center gap-2">
              <Wallet className="w-5 h-5 text-emerald-400 shrink-0" />
              <span>บัญชีแยกประเภททริป GP 0% ({ledger?.ledgerEntries?.length || 0} รายการล่าสุด)</span>
            </h3>
            <div className="overflow-x-auto rounded-2xl border border-white/10 bg-slate-950/60 max-h-[420px] admin-scrollbar">
              <table className="w-full min-w-[640px] text-left text-xs whitespace-nowrap tabular-nums">
                <thead className="bg-slate-900 text-slate-400 sticky top-0 border-b border-white/10">
                  <tr>
                    <th className="py-3 px-4">Ledger / วันที่</th>
                    <th className="py-3 px-4">บริการ</th>
                    <th className="py-3 px-4">เส้นทาง</th>
                    <th className="py-3 px-4 text-right">คนขับรับ 100%</th>
                    <th className="py-3 px-4 text-right">{passOn ? 'สิทธิ์ที่ใช้' : 'แต้มระบบ'}</th>
                    <th className="py-3 px-4 text-right">จัดการ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {(ledger?.ledgerEntries || []).length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-12 text-center text-slate-500">
                        ยังไม่มีรายการเดินบัญชีในฐานข้อมูล
                      </td>
                    </tr>
                  ) : (
                    (ledger?.ledgerEntries || []).map((row) => (
                      <tr key={row.id} className="hover:bg-white/[0.02]">
                        <td className="py-3 px-4">
                          <div className="font-mono font-semibold text-white">{row.id}</div>
                          <div className="text-[10px] text-slate-500">{new Date(row.date).toLocaleString('th-TH')}</div>
                        </td>
                        <td className="py-3 px-4">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              row.serviceType === 'TAXI'
                                ? 'bg-amber-400/15 text-amber-300'
                                : 'bg-emerald-500/15 text-emerald-400'
                            }`}
                          >
                            {row.serviceType === 'TAXI' ? <Car className="w-3 h-3" /> : <Bike className="w-3 h-3" />}
                            <span>{row.serviceType === 'TAXI' ? 'TAXI' : 'MOTO'}</span>
                          </span>
                        </td>
                        <td className="py-3 px-4 max-w-[200px] truncate text-slate-300">
                          {row.pickup || '-'} → {row.destination || '-'}
                        </td>
                        <td className="py-3 px-4 text-right font-mono font-bold text-emerald-400">
                          ฿{row.driverEarning.toLocaleString()}
                        </td>
                        <td className="py-3 px-4 text-right">
                          {row.access === 'PASS' ? (
                            <span className="inline-flex rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
                              GOZIPP Pass
                            </span>
                          ) : row.access === 'FREE' ? (
                            <span className="inline-flex rounded-full bg-sky-500/15 px-2 py-0.5 text-[10px] font-bold text-sky-300">
                              เที่ยวฟรีรายเดือน
                            </span>
                          ) : (
                            <span className="font-mono text-slate-400">{row.systemFee} แต้ม</span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right">
                          <button
                            type="button"
                            onClick={() =>
                              setRefundForm({
                                passengerId: row.passengerId || '',
                                tripId: row.tripId,
                                points: passOn ? 1 : Math.max(1, row.systemFee || 2),
                                reason: `${passOn ? 'ชดเชยทริป' : 'คืนแต้มค่าบริการทริป'} #${row.tripId.slice(0, 8)}`,
                              })
                            }
                            className="min-h-[32px] px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 text-[11px] font-semibold inline-flex items-center gap-1"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>{passOn ? 'ชดเชยวัน' : 'คืนแต้ม'}</span>
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="space-y-4">
            <form onSubmit={handleRefundSubmit} className="admin-glass rounded-2xl p-4 sm:p-5 space-y-3.5 text-xs">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <RotateCcw className="w-4 h-4 text-rose-400" />
                <span>{passOn ? 'ชดเชยวันใช้งานให้ผู้โดยสาร (Audited)' : 'คืนแต้มผู้โดยสาร (Audited Refund)'}</span>
              </h3>
              <div>
                <label className="text-slate-300 font-semibold block mb-1">รหัสผู้โดยสาร (Passenger UUID)</label>
                <input
                  required
                  value={refundForm.passengerId}
                  onChange={(e) => setRefundForm({ ...refundForm, passengerId: e.target.value })}
                  placeholder={`คลิกปุ่ม '${passOn ? 'ชดเชยวัน' : 'คืนแต้ม'}' จากตารางซ้ายมือได้`}
                  className="h-10 w-full bg-slate-950 border border-white/10 rounded-xl px-3 text-white font-mono outline-none focus:border-emerald-500"
                />
              </div>

              {passOn && (
                <div>
                  <span className="text-slate-400 block mb-1.5">เลือกจำนวนวันด่วน</span>
                  <div className="grid grid-cols-4 gap-1.5">
                    {QUICK_DAYS.map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => setRefundForm((prev) => ({ ...prev, points: d }))}
                        className={`h-8 rounded-lg border text-xs font-bold tabular-nums transition-colors ${
                          refundForm.points === d
                            ? 'border-emerald-400 bg-emerald-500/20 text-emerald-300'
                            : 'border-white/10 bg-slate-950 text-slate-300 hover:border-white/25'
                        }`}
                      >
                        +{d} วัน
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="text-slate-300 font-semibold block mb-1">รหัสทริป (กันซ้ำ 1 ครั้ง/ทริป)</label>
                  <input
                    value={refundForm.tripId}
                    onChange={(e) => setRefundForm({ ...refundForm, tripId: e.target.value })}
                    className="h-10 w-full bg-slate-950 border border-white/10 rounded-xl px-3 text-white font-mono outline-none focus:border-emerald-500"
                  />
                </div>
                <div>
                  <label className="text-slate-300 font-semibold block mb-1">{passOn ? 'จำนวนวันเพิ่ม' : 'จำนวนแต้มที่คืน'}</label>
                  <input
                    type="number"
                    min={1}
                    max={passOn ? 365 : 1000}
                    value={refundForm.points}
                    onChange={(e) => setRefundForm({ ...refundForm, points: Math.max(1, parseInt(e.target.value, 10) || 1) })}
                    className="h-10 w-full bg-slate-950 border border-white/10 rounded-xl px-3 text-emerald-400 font-mono font-bold outline-none focus:border-emerald-500"
                  />
                </div>
              </div>
              <div>
                <label className="text-slate-300 font-semibold block mb-1">เหตุผล (บังคับระบุลง Audit Log)</label>
                <input
                  required
                  value={refundForm.reason}
                  onChange={(e) => setRefundForm({ ...refundForm, reason: e.target.value })}
                  placeholder="เช่น คนขับไม่มารับตามจุดนัดหมาย"
                  className="h-10 w-full bg-slate-950 border border-white/10 rounded-xl px-3 text-white outline-none focus:border-emerald-500"
                />
              </div>
              <button
                type="submit"
                className="min-h-[42px] w-full py-2.5 rounded-xl bg-rose-500 hover:bg-rose-400 text-slate-950 font-bold transition-colors"
              >
                {passOn ? 'ยืนยันเพิ่มวัน + ลง Audit Log' : 'ยืนยันคืนแต้มเข้ากระเป๋า + ลง Audit Log'}
              </button>
            </form>

            <div className="admin-glass rounded-2xl p-4 sm:p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-violet-400" />
                  <span>วิเคราะห์ปฏิบัติการด้วย AI</span>
                </h3>
                <button
                  type="button"
                  onClick={handleRunAiSummary}
                  disabled={aiLoading}
                  className="min-h-[34px] px-3 py-1.5 rounded-xl bg-violet-500/20 hover:bg-violet-500/30 text-violet-300 font-semibold text-xs disabled:opacity-50"
                >
                  {aiLoading ? 'กำลังวิเคราะห์...' : 'วิเคราะห์สด'}
                </button>
              </div>
              <div className="p-3.5 rounded-xl bg-slate-950/80 border border-white/5 text-xs text-slate-300 min-h-[84px] whitespace-pre-wrap leading-relaxed">
                {aiSummary || 'กดปุ่มวิเคราะห์สดเพื่อสรุปแนวโน้มยอดขายแพ็กเกจ GOZIPP Pass และปริมาณทริป'}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: REFERRAL REWARD DAYS & LEGACY RECONCILE / CAMPAIGNS */}
      {activeTab === 'driverRewards' && <DriverRewardsPanel />}

      {activeTab === 'campaigns' && (
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-5">
          {passOn ? (
            <form onSubmit={handleSaveReferralDays} className="admin-glass rounded-2xl p-4 sm:p-6 space-y-4 text-xs">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Users className="w-4 h-4 text-emerald-400" />
                <span>รางวัลชวนเพื่อนสมัครใหม่</span>
              </h3>
              <p className="text-slate-400 leading-relaxed">
                เมื่อเพื่อนที่ชวนมาสมัครนั่งเที่ยวแรกจบ ผู้แนะนำจะได้รางวัลนี้อัตโนมัติ (สมัครอย่างเดียวยังไม่ได้ และ GPS ต้องยืนยันว่ารถเดินทางจริงอย่างน้อย 500 เมตร) ให้เป็นวัน เป็นแต้ม หรือทั้งสองอย่างก็ได้ (ใส่ 0 = ไม่ให้)
              </p>
              <div>
                <label htmlFor="finance-referral-days" className="text-slate-300 font-semibold block mb-1.5">
                  ผู้โดยสารที่ชวนได้วันใช้งาน (0 – 90 วัน)
                </label>
                <input
                  id="finance-referral-days"
                  type="number"
                  min={0}
                  max={90}
                  value={referralDays}
                  onChange={(e) => setReferralDays(Math.max(0, Math.min(90, parseInt(e.target.value, 10) || 0)))}
                  className="h-12 w-full bg-slate-950 border border-white/10 rounded-xl px-4 text-xl font-bold tabular-nums text-emerald-400 outline-none focus:border-emerald-500"
                />
              </div>
              <div>
                <label htmlFor="finance-referral-points" className="text-slate-300 font-semibold block mb-1.5">
                  ผู้โดยสารที่ชวนได้แต้มสะสม (0 – 1,000 แต้ม)
                </label>
                <input
                  id="finance-referral-points"
                  type="number"
                  min={0}
                  max={1000}
                  value={referralBonusPoints}
                  onChange={(e) => setReferralBonusPoints(Math.max(0, Math.min(1000, parseInt(e.target.value, 10) || 0)))}
                  className="h-12 w-full bg-slate-950 border border-white/10 rounded-xl px-4 text-xl font-bold tabular-nums text-amber-300 outline-none focus:border-emerald-500"
                />
              </div>
              <div>
                <label htmlFor="finance-driver-referral-points" className="text-slate-300 font-semibold block mb-1.5">
                  คนขับที่ชวนได้แต้มสะสม (0 – 1,000 แต้ม)
                </label>
                <input
                  id="finance-driver-referral-points"
                  type="number"
                  min={0}
                  max={1000}
                  value={driverReferralPoints}
                  onChange={(e) => setDriverReferralPoints(Math.max(0, Math.min(1000, parseInt(e.target.value, 10) || 0)))}
                  className="h-12 w-full bg-slate-950 border border-white/10 rounded-xl px-4 text-xl font-bold tabular-nums text-sky-300 outline-none focus:border-emerald-500"
                />
                <p className="mt-1.5 text-slate-400 leading-relaxed">
                  แต้มคนขับถอนเป็นเงินไม่ได้ ถ้าเที่ยวแรกคนขับที่ชวนเป็นคนขับเอง รายการจะรอทีมงานตรวจก่อนจ่าย
                </p>
              </div>
              <button
                type="submit"
                disabled={savingReferral}
                className="min-h-[42px] w-full py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold disabled:opacity-50"
              >
                {savingReferral ? 'กำลังบันทึก...' : 'บันทึกรางวัลชวนเพื่อน'}
              </button>
            </form>
          ) : (
            <form onSubmit={handleCreatePromo} className="admin-glass rounded-2xl p-4 sm:p-6 space-y-3.5 text-xs">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Plus className="w-4 h-4 text-emerald-400" />
                <span>สร้างแคมเปญ / รหัสคูปองส่วนลดถาวร</span>
              </h3>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="text-slate-400 font-semibold block mb-1">รหัสคูปอง</label>
                  <input
                    required
                    value={promoForm.code}
                    onChange={(e) => setPromoForm({ ...promoForm, code: e.target.value.toUpperCase() })}
                    placeholder="GOZIPP2026"
                    className="h-10 w-full bg-slate-950 border border-white/10 rounded-xl px-3 text-white font-mono"
                  />
                </div>
                <div>
                  <label className="text-slate-400 font-semibold block mb-1">ประเภท</label>
                  <select
                    value={promoForm.type}
                    onChange={(e) => setPromoForm({ ...promoForm, type: e.target.value })}
                    className="h-10 w-full bg-slate-950 border border-white/10 rounded-xl px-3 text-white"
                  >
                    <option value="PROMO_CODE">ส่วนลดค่าบริการ</option>
                    <option value="TOPUP_BONUS">โบนัสเติมแต้ม</option>
                    <option value="FREE_RIDE">นั่งฟรี</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="text-slate-400 font-semibold block mb-1">ชื่อแคมเปญ</label>
                <input
                  required
                  value={promoForm.name}
                  onChange={(e) => setPromoForm({ ...promoForm, name: e.target.value })}
                  className="h-10 w-full bg-slate-950 border border-white/10 rounded-xl px-3 text-white"
                />
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="text-slate-400 font-semibold block mb-1">ส่วนลด (แต้ม)</label>
                  <input
                    type="number"
                    min={0}
                    value={promoForm.discountPoints}
                    onChange={(e) => setPromoForm({ ...promoForm, discountPoints: parseInt(e.target.value, 10) || 0 })}
                    className="h-10 w-full bg-slate-950 border border-white/10 rounded-xl px-3 text-white font-mono"
                  />
                </div>
                <div>
                  <label className="text-slate-400 font-semibold block mb-1">โบนัสเติมแต้ม</label>
                  <input
                    type="number"
                    min={0}
                    value={promoForm.bonusPoints}
                    onChange={(e) => setPromoForm({ ...promoForm, bonusPoints: parseInt(e.target.value, 10) || 0 })}
                    className="h-10 w-full bg-slate-950 border border-white/10 rounded-xl px-3 text-white font-mono"
                  />
                </div>
              </div>
              <button
                type="submit"
                className="min-h-[42px] w-full py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold"
              >
                บันทึกแคมเปญและเปิดใช้งานทันที
              </button>
            </form>
          )}

          <div className="xl:col-span-2 space-y-5">
            {passOn && <PointOfferForm redeemedDays30={passOverview?.days30Days.converted} />}
            {passOn && (
              <div className="admin-glass rounded-2xl p-4 sm:p-6 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-bold text-white flex items-center gap-2">
                      <ShieldCheck className="w-4 h-4 text-sky-400" />
                      <span>ดูแลแต้มเดิม (Legacy Wallet Reconcile)</span>
                    </h3>
                    <p className="text-slate-400 mt-0.5 tabular-nums">
                      ยอดขายแต้มเดิมสะสม: ฿{legacyTopupBaht.toLocaleString()} • ยอดคืนแต้มเดิม: {legacyRefundPts.toLocaleString()} แต้ม
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleRunReconcile(false)}
                    className="min-h-[38px] px-3.5 py-2 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/30 text-sky-300 font-semibold inline-flex items-center gap-1.5"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span>กระทบยอดแต้มเดิม</span>
                  </button>
                </div>

                {reconcileResult && (
                  <div className="p-3.5 rounded-xl bg-slate-950 border border-sky-500/30 flex flex-wrap items-center justify-between gap-3">
                    <span className="text-slate-300">
                      ตรวจแล้ว <strong className="text-white">{reconcileResult.checkedCount}</strong> บัญชี • ความคลาดเคลื่อน{' '}
                      <strong className={reconcileResult.discrepanciesCount > 0 ? 'text-amber-300' : 'text-emerald-400'}>
                        {reconcileResult.discrepanciesCount}
                      </strong>{' '}
                      รายการ
                    </span>
                    {reconcileResult.discrepanciesCount > 0 && (
                      <button
                        type="button"
                        onClick={() => void handleRunReconcile(true)}
                        className="px-3 py-1.5 rounded-lg bg-emerald-500 text-slate-950 font-bold"
                      >
                        ซิงค์ยอดอัตโนมัติ (Auto-Heal)
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            <div className="admin-glass rounded-2xl p-4 sm:p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <Gift className="w-4 h-4 text-amber-300" />
                  <span>{passOn ? `ประวัติคูปองแต้มเดิม (${promos.length})` : `แคมเปญและรหัสคูปองทั้งหมด (${promos.length})`}</span>
                </h3>
                {passOn && (
                  <span className="text-[11px] text-slate-400">
                    คูปองแต้มปิดใช้งานในโหมด GOZIPP Pass (ใช้ปรับวันใช้งานแทน)
                  </span>
                )}
              </div>
              <div className="space-y-2.5">
                {promos.length === 0 ? (
                  <div className="py-8 text-center text-xs text-slate-500 rounded-xl border border-white/5 bg-slate-950/50">
                    ไม่มีรายการคูปองในระบบ
                  </div>
                ) : (
                  promos.map((pr) => (
                    <div
                      key={pr.id}
                      className="p-3.5 rounded-xl bg-slate-950/70 border border-white/10 flex flex-wrap items-center justify-between gap-3 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-mono font-bold text-emerald-400">{pr.code}</span>
                          <span className="font-semibold text-white">{pr.name}</span>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                              pr.isActive ? 'bg-emerald-500/15 text-emerald-300' : 'bg-slate-800 text-slate-400'
                            }`}
                          >
                            {pr.isActive ? 'ACTIVE' : 'PAUSED'}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-400 mt-1 tabular-nums">
                          ใช้แล้ว {pr.usedCount} / {pr.maxTotalUsage} ครั้ง • {pr.type}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleTogglePromo(pr.id, pr.isActive)}
                        className="min-h-[34px] px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-slate-200 font-semibold text-[11px] inline-flex items-center gap-1"
                      >
                        {pr.isActive ? <XCircle className="w-3.5 h-3.5 text-amber-300" /> : <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />}
                        <span>{pr.isActive ? 'ปิด' : 'เปิด'}</span>
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
          <ReferralReportPanel />
        </div>
      )}

      {/* MODAL: Verify Pass Payment / Slip */}
      {refundItem && (
        <RefundPaymentModal
          payment={refundItem}
          onClose={() => setRefundItem(null)}
          onDone={(message) => {
            setRefundItem(null);
            notify(message);
            void loadData();
          }}
        />
      )}

      {verifyModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div role="dialog" aria-modal="true" className="w-full max-w-md rounded-2xl border border-white/10 bg-slate-900 p-5 sm:p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h4 className="text-base font-bold text-white">
                  {verifyModal.item.providerName === 'STRIPE' ? 'ตรวจสอบการชำระเงินกับ Stripe' : 'ยืนยันอนุมัติการชำระเงิน'}
                </h4>
                <p className="text-xs font-mono text-emerald-400 mt-0.5">{verifyModal.item.paymentRef}</p>
              </div>
              <button
                type="button"
                onClick={() => setVerifyModal(null)}
                className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/5"
                aria-label="ปิด"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-xl border border-white/10 bg-slate-950 p-3.5 text-xs space-y-1.5 tabular-nums">
              <div className="flex justify-between gap-2">
                <span className="text-slate-400">ผู้โดยสาร</span>
                <span className="font-semibold text-white">{verifyModal.item.passengerName || verifyModal.item.passengerPhone}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-400">ยอดเงินที่โอน</span>
                <span className="font-bold text-emerald-400">฿{verifyModal.item.amountBaht.toLocaleString()}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-400">สิทธิ์ที่ได้รับ</span>
                <span className="font-semibold text-white">
                  {verifyModal.item.passPackageId
                    ? `GOZIPP Pass ${verifyModal.item.passPackageId} (+${verifyModal.item.passDays} วัน)`
                    : `+${verifyModal.item.amountBaht + verifyModal.item.bonusPoints} แต้ม`}
                </span>
              </div>
            </div>

            {verifyModal.item.providerName === 'STRIPE' ? (
              <p className="text-xs text-slate-300">ระบบจะเพิ่มวันใช้งานเฉพาะเมื่อ Stripe ยืนยันว่าได้รับเงินแล้ว</p>
            ) : (
            <div>
              <label htmlFor="verify-slip-note" className="block text-xs font-semibold text-slate-300 mb-1.5">
                หมายเหตุการตรวจสอบสลิป (ลง Audit Log)
              </label>
              <input
                id="verify-slip-note"
                value={verifyModal.note}
                onChange={(e) => setVerifyModal({ ...verifyModal, note: e.target.value })}
                className="h-10 w-full rounded-xl border border-white/10 bg-slate-950 px-3 text-sm text-white outline-none focus:border-emerald-500"
              />
            </div>
            )}

            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                disabled={verifyModal.busy}
                onClick={() => void handleConfirmVerifyTopup()}
                className="flex-1 min-h-[42px] rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs disabled:opacity-50"
              >
                {verifyModal.item.providerName === 'STRIPE'
                  ? verifyModal.busy ? 'กำลังตรวจสอบ...' : 'ตรวจสอบตอนนี้'
                  : verifyModal.busy
                  ? 'กำลังอนุมัติ...'
                  : verifyModal.item.passPackageId
                  ? `ยืนยันอนุมัติ (+${verifyModal.item.passDays} วัน)`
                  : 'ยืนยันอนุมัติรายการ'}
              </button>
              <button
                type="button"
                disabled={verifyModal.busy}
                onClick={() => setVerifyModal(null)}
                className="min-h-[42px] px-4 rounded-xl bg-white/5 hover:bg-white/10 text-slate-200 font-semibold text-xs"
              >
                ยกเลิก
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: Daily Close Seal Confirmation */}
      {dailyCloseModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div role="dialog" aria-modal="true" className="w-full max-w-sm rounded-2xl border border-amber-400/30 bg-slate-900 p-5 sm:p-6 space-y-4">
            <h4 className="text-base font-bold text-white flex items-center gap-2">
              <Lock className="w-4 h-4 text-amber-300" />
              <span>ยืนยันปิดงบรายวัน (Seal)</span>
            </h4>
            <p className="text-xs text-slate-300 leading-relaxed">
              ระบบจะคำนวณและผนึกยอดขาย GOZIPP Pass จำนวนเที่ยววิ่ง และค่าโดยสารของวันนี้ด้วย Seal Hash (ไม่สามารถแก้ไขย้อนหลังได้)
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={dailyCloseBusy}
                onClick={() => void handleDailyClose()}
                className="flex-1 min-h-[42px] rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-bold text-xs disabled:opacity-50"
              >
                {dailyCloseBusy ? 'กำลังปิดงบ...' : 'ยืนยันปิดงบวันนี้'}
              </button>
              <button
                type="button"
                disabled={dailyCloseBusy}
                onClick={() => setDailyCloseModal(false)}
                className="min-h-[42px] px-4 rounded-xl bg-white/5 hover:bg-white/10 text-slate-200 font-semibold text-xs"
              >
                ยกเลิก
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
