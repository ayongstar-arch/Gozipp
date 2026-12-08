'use client';

import React, { useEffect, useState, useCallback } from 'react';
import {
  Wallet,
  Download,
  Gift,
  Sparkles,
  CheckCircle2,
  RefreshCw,
  ToggleLeft,
  ToggleRight,
  Lock,
  Plus,
  Trash2,
  RotateCcw,
  ShieldCheck,
  CreditCard,
  XCircle,
} from 'lucide-react';
import { adminFetch } from '@/lib/adminApi';
import { useAdminStore } from '@/stores/adminStore';

interface LedgerEntry {
  id: string;
  tripId: string;
  serviceType?: string;
  date: string;
  passengerId: string;
  driverId?: string;
  totalFare: number;
  driverEarning: number;
  systemFee: number;
  status: string;
  pickup: string;
  destination: string;
}

interface WalletTxnEntry {
  id: string;
  passenger_id: string;
  passenger_name?: string;
  type: string;
  point_change: number;
  amount_baht: number;
  reference_id?: string;
  trip_id?: string;
  status: string;
  note?: string;
  created_at: string;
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
    commissionModel: string;
  };
  ledgerEntries: LedgerEntry[];
  walletTransactions?: WalletTxnEntry[];
  sealedDailyCloses?: any[];
}

interface TopupItem {
  paymentRef: string;
  passengerId: string;
  passengerName: string;
  passengerPhone: string;
  paymentMethod: string;
  amountBaht: number;
  bonusPoints: number;
  status: string;
  createdAt: string;
}

interface PromotionItem {
  id: string;
  code?: string;
  name: string;
  type: string;
  description: string;
  active: boolean;
  currentTotalUsage: number;
  maxTotalUsage: number;
  maxBudgetPoints?: number;
  spentBudgetPoints?: number;
}

export default function FinancePromotionsPanel() {
  const adminUser = useAdminStore((s) => s.adminUser);
  const [activeTab, setActiveTab] = useState<'ledger' | 'topups' | 'campaigns'>('ledger');
  const [ledger, setLedger] = useState<LedgerResponse | null>(null);
  const [topups, setTopups] = useState<TopupItem[]>([]);
  const [promos, setPromos] = useState<PromotionItem[]>([]);
  const [reconcileResult, setReconcileResult] = useState<any | null>(null);
  const [aiSummary, setAiSummary] = useState<string | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Refund Form
  const [refundForm, setRefundForm] = useState({ passengerId: '', tripId: '', points: 2, reason: '' });

  // New Campaign Form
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
      const [ledRes, topRes, proRes] = await Promise.all([
        adminFetch<LedgerResponse>('/api/v1/admin/finance/ledger?limit=100'),
        adminFetch<{ topups: TopupItem[] }>('/api/v1/admin/finance/topups?limit=50').catch(() => ({ topups: [] })),
        adminFetch<{ promotions: PromotionItem[] }>('/api/v1/admin/promotions'),
      ]);
      setLedger(ledRes);
      setTopups(Array.isArray(topRes?.topups) ? topRes.topups : []);
      setPromos(Array.isArray(proRes?.promotions) ? proRes.promotions : []);
    } catch (e: any) {
      setError(e?.message || 'โหลดข้อมูลบัญชีแยกประเภทและโปรโมชันไม่สำเร็จ');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleVerifyTopup = async (paymentRef: string) => {
    const note = window.prompt(`ยืนยันอนุมัติรายการเติมเงิน ${paymentRef} (ระบุเลขอ้างอิงสลิป):`, 'ตรวจสอบสลิปธนาคารถูกต้อง');
    if (note === null) return;
    try {
      const res = await adminFetch<{ message?: string }>(`/api/v1/admin/finance/topups/${encodeURIComponent(paymentRef)}/verify`, {
        method: 'POST',
        body: JSON.stringify({ note }),
      });
      notify(res?.message || `อนุมัติรายการ ${paymentRef} สำเร็จ`);
      loadData();
    } catch (e: any) {
      setError(e.message);
    }
  };

  const handleRejectTopup = async (paymentRef: string) => {
    const reason = window.prompt(`ระบุเหตุผลที่ปฏิเสธรายการ ${paymentRef}:`, 'ไม่พบยอดเงินเข้าบัญชี');
    if (!reason) return;
    try {
      await adminFetch(`/api/v1/admin/finance/topups/${encodeURIComponent(paymentRef)}/reject`, {
        method: 'POST',
        body: JSON.stringify({ reason }),
      });
      notify(`ปฏิเสธรายการ ${paymentRef} แล้ว`);
      loadData();
    } catch (e: any) {
      setError(e.message);
    }
  };

  const handleRefundSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!refundForm.passengerId.trim() || !refundForm.reason.trim()) return;
    try {
      const res = await adminFetch<{ message?: string }>('/api/v1/admin/finance/refund', {
        method: 'POST',
        body: JSON.stringify(refundForm),
      });
      notify(res?.message || 'คืนแต้มเข้ากระเป๋าผู้โดยสารสำเร็จ');
      setRefundForm({ passengerId: '', tripId: '', points: 2, reason: '' });
      loadData();
    } catch (e: any) {
      setError(e.message);
    }
  };

  const handleRunReconcile = async (autoHeal = false) => {
    try {
      const res = await adminFetch<any>(`/api/v1/admin/finance/reconcile?autoHeal=${autoHeal}`);
      setReconcileResult(res);
      notify(
        res.isHealthy
          ? `ตรวจสอบความถูกต้องสำเร็จ (${res.checkedCount} บัญชีตรงกัน 100%)`
          : autoHeal
          ? `ปรับยอดตรงกันอัตโนมัติ ${res.healedCount} บัญชีสำเร็จ`
          : `พบยอดไม่ตรงกัน ${res.discrepanciesCount} บัญชี`,
      );
    } catch (e: any) {
      setError(e.message);
    }
  };

  const handleCreatePromo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!promoForm.name.trim()) return;
    try {
      await adminFetch('/api/v1/admin/promotions', {
        method: 'POST',
        body: JSON.stringify(promoForm),
      });
      notify(`บันทึกแคมเปญ "${promoForm.name}" ลงฐานข้อมูล PostgreSQL สำเร็จ`);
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
    } catch (e: any) {
      setError(e.message);
    }
  };

  const handleTogglePromo = async (id: string) => {
    try {
      await adminFetch(`/api/v1/admin/promotions/${encodeURIComponent(id)}/toggle`, { method: 'POST' });
      notify('เปลี่ยนสถานะโปรโมชันสำเร็จ (บันทึก Audit Log แล้ว)');
      loadData();
    } catch (e: any) {
      setError(e.message);
    }
  };

  const handleDeletePromo = async (id: string, name: string) => {
    if (!window.confirm(`ยืนยันลบแคมเปญ "${name}"?`)) return;
    try {
      await adminFetch(`/api/v1/admin/promotions/${encodeURIComponent(id)}`, { method: 'DELETE' });
      notify(`ลบแคมเปญ "${name}" สำเร็จ`);
      loadData();
    } catch (e: any) {
      setError(e.message);
    }
  };

  const handleDailyClose = async () => {
    const today = new Date().toISOString().split('T')[0];
    if (!window.confirm(`ยืนยันการปิดยอดบัญชีประจำวันที่ ${today} (Daily Close Seal)?`)) return;
    try {
      const res = await adminFetch<{ message?: string }>('/api/v1/admin/daily-close', {
        method: 'POST',
        body: JSON.stringify({ date: today, confirmedBy: adminUser?.username || 'ADMIN' }),
      });
      notify(res?.message || `ปิดยอดบัญชีประจำวันที่ ${today} เรียบร้อยแล้ว`);
      loadData();
    } catch (e: any) {
      setError(e.message);
    }
  };

  const handleRunAiSummary = async () => {
    setAiLoading(true);
    try {
      const res = await adminFetch<{ summary: string }>('/api/v1/admin/ai-summary');
      setAiSummary(typeof res?.summary === 'string' ? res.summary : JSON.stringify(res?.summary));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setAiLoading(false);
    }
  };

  const handleExportCsv = () => {
    const rows = ledger?.ledgerEntries || [];
    if (rows.length === 0) return;
    const csvSafeCell = (raw: unknown): string => {
      const s = String(raw ?? '');
      const neutralized = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
      return `"${neutralized.replace(/"/g, '""')}"`;
    };
    const header = ['LedgerID', 'TripID', 'Service', 'Date', 'FareTHB_Driver100Pct', 'SystemFeePoints', 'VAT7Pct', 'Status'];
    const csv = [
      header.join(','),
      ...rows.map((r) =>
        [
          r.id,
          r.tripId,
          r.serviceType || 'MOTO',
          r.date,
          r.driverEarning,
          r.systemFee,
          ((r.systemFee * 7) / 107).toFixed(2),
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
    a.download = `GOZIPP_Ledger_${new Date().toISOString().split('T')[0]}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="p-6 space-y-6">
      {error && <div className="p-3.5 rounded-2xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs font-bold">⚠️ {error}</div>}
      {toast && (
        <div className="p-3.5 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-bold flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4" /> {toast}
        </div>
      )}

      {/* Summary Cards (GP 0% + VAT 7% + Topups + Refunds) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="admin-glass rounded-2xl p-5 border border-emerald-500/20">
          <div className="text-[11px] font-bold text-emerald-400">คนขับวิน & แท็กซี่รับเต็ม 100% (GP 0%)</div>
          <div className="text-2xl font-black text-emerald-400 font-mono mt-1">
            ฿{(ledger?.summary?.totalDriverEarnings || 0).toLocaleString()}
          </div>
          <div className="text-[11px] text-slate-500 mt-1">Gross Ride Volume ไม่หักคอมมิชชันคนขับ</div>
        </div>

        <div className="admin-glass rounded-2xl p-5">
          <div className="text-[11px] font-bold text-sky-400">รายได้ค่าธรรมเนียมระบบ (แต้ม)</div>
          <div className="text-2xl font-black text-sky-400 font-mono mt-1">
            ฿{(ledger?.summary?.totalPlatformFeesCollected || 0).toLocaleString()}
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            สุทธิก่อน VAT: ฿{ledger?.summary?.netPlatformRevenueExVat ?? 0} • VAT 7%: ฿{ledger?.summary?.vat7PctAmount ?? 0}
          </div>
        </div>

        <div className="admin-glass rounded-2xl p-5">
          <div className="text-[11px] font-bold text-amber-300">ยอดเติมแต้มยืนยันแล้วสะสม</div>
          <div className="text-2xl font-black text-white font-mono mt-1">
            ฿{(ledger?.summary?.totalTopupsBaht || 0).toLocaleString()}
          </div>
          <div className="text-[11px] text-slate-500 mt-1">จากตาราง wallet_transactions จริง</div>
        </div>

        <div className="admin-glass rounded-2xl p-5">
          <div className="text-[11px] font-bold text-rose-300">ยอดคืนแต้มสะสม (Refunds)</div>
          <div className="text-2xl font-black text-rose-300 font-mono mt-1">
            {(ledger?.summary?.totalRefundsPoints || 0).toLocaleString()} แต้ม
          </div>
          <div className="text-[11px] text-slate-500 mt-1">ป้องกันคืนซ้ำด้วย Idempotency Key</div>
        </div>
      </div>

      {/* Sub-navigation Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 bg-slate-950 p-1.5 rounded-2xl border border-white/10">
          <button
            onClick={() => setActiveTab('ledger')}
            className={`px-4 py-2 rounded-xl text-xs font-black ${
              activeTab === 'ledger' ? 'bg-emerald-500 text-slate-950' : 'text-slate-400 hover:text-white'
            }`}
          >
            📒 บัญชีแยกประเภท & คืนแต้ม
          </button>
          <button
            onClick={() => setActiveTab('topups')}
            className={`px-4 py-2 rounded-xl text-xs font-black ${
              activeTab === 'topups' ? 'bg-emerald-500 text-slate-950' : 'text-slate-400 hover:text-white'
            }`}
          >
            💳 อนุมัติเติมเงิน ({topups.filter((t) => t.status === 'PENDING').length} รอตรวจ)
          </button>
          <button
            onClick={() => setActiveTab('campaigns')}
            className={`px-4 py-2 rounded-xl text-xs font-black ${
              activeTab === 'campaigns' ? 'bg-emerald-500 text-slate-950' : 'text-slate-400 hover:text-white'
            }`}
          >
            🎁 แคมเปญ & รหัสคูปอง ({promos.length})
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => handleRunReconcile(false)}
            className="px-3.5 py-2 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/30 text-sky-300 font-bold text-xs flex items-center gap-1.5"
          >
            <ShieldCheck className="w-3.5 h-3.5" /> กระทบยอดกระเป๋า (Reconcile)
          </button>
          <button
            onClick={handleDailyClose}
            className="px-3.5 py-2 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-300 font-bold text-xs flex items-center gap-1.5"
          >
            <Lock className="w-3.5 h-3.5" /> ปิดงบรายวัน (Seal)
          </button>
          <button
            onClick={handleExportCsv}
            className="px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-white font-bold text-xs flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" /> Export CSV
          </button>
        </div>
      </div>

      {reconcileResult && (
        <div className="p-4 rounded-2xl bg-slate-950/90 border border-sky-500/30 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div>
            <span className="font-black text-sky-300">ผลกระทบยอดบัญชีคู่:</span>{' '}
            <span className="text-slate-300">
              ตรวจแล้ว {reconcileResult.checkedCount} บัญชี • ความคลาดเคลื่อน {reconcileResult.discrepanciesCount} รายการ
            </span>
          </div>
          {reconcileResult.discrepanciesCount > 0 && (
            <button
              onClick={() => handleRunReconcile(true)}
              className="px-3 py-1.5 rounded-xl bg-emerald-500 text-slate-950 font-black"
            >
              ซิงค์ยอดให้ตรงกันอัตโนมัติ (Auto-Heal)
            </button>
          )}
        </div>
      )}

      {/* TAB 1: LEDGER & REFUND */}
      {activeTab === 'ledger' && (
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
          <div className="xl:col-span-2 admin-glass rounded-3xl p-6 space-y-4">
            <h3 className="text-base font-black text-white flex items-center gap-2">
              <Wallet className="w-5 h-5 text-emerald-400" />
              บัญชีแยกประเภททริป GP 0% ({ledger?.ledgerEntries?.length || 0} รายการล่าสุด)
            </h3>
            <div className="overflow-x-auto rounded-2xl border border-white/10 bg-slate-950/60 max-h-[380px] admin-scrollbar">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-900 text-slate-400 sticky top-0 border-b border-white/10">
                  <tr>
                    <th className="py-3 px-4">Ledger / วันที่</th>
                    <th className="py-3 px-4">บริการ</th>
                    <th className="py-3 px-4">เส้นทาง</th>
                    <th className="py-3 px-4 text-right">คนขับรับ 100%</th>
                    <th className="py-3 px-4 text-right">แต้มระบบ</th>
                    <th className="py-3 px-4 text-right">จัดการ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {(ledger?.ledgerEntries || []).length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-12 text-center text-slate-500">ยังไม่มีรายการเดินบัญชีในฐานข้อมูล</td>
                    </tr>
                  ) : (
                    (ledger?.ledgerEntries || []).map((row) => (
                      <tr key={row.id} className="hover:bg-white/[0.02]">
                        <td className="py-3 px-4">
                          <div className="font-mono font-bold text-white">{row.id}</div>
                          <div className="text-[10px] text-slate-500">{new Date(row.date).toLocaleString('th-TH')}</div>
                        </td>
                        <td className="py-3 px-4">
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-black ${
                              row.serviceType === 'TAXI'
                                ? 'bg-amber-400/15 text-amber-300'
                                : 'bg-emerald-500/15 text-emerald-400'
                            }`}
                          >
                            {row.serviceType === 'TAXI' ? '🚕 TAXI' : '🛵 MOTO'}
                          </span>
                        </td>
                        <td className="py-3 px-4 max-w-[220px] truncate text-slate-300">
                          {row.pickup || '-'} → {row.destination || '-'}
                        </td>
                        <td className="py-3 px-4 text-right font-mono font-black text-emerald-400">
                          ฿{row.driverEarning.toLocaleString()}
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-sky-400">{row.systemFee} แต้ม</td>
                        <td className="py-3 px-4 text-right">
                          <button
                            onClick={() =>
                              setRefundForm({
                                passengerId: row.passengerId || '',
                                tripId: row.tripId,
                                points: Math.max(1, row.systemFee || 2),
                                reason: `คืนแต้มค่าบริการทริป #${row.tripId.slice(0, 8)}`,
                              })
                            }
                            className="px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 text-[10px] font-bold inline-flex items-center gap-1"
                          >
                            <RotateCcw className="w-3 h-3" /> คืนแต้ม
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Refund & AI Executive Box */}
          <div className="space-y-5">
            <form onSubmit={handleRefundSubmit} className="admin-glass rounded-3xl p-5 space-y-3 text-xs">
              <h3 className="text-sm font-black text-white flex items-center gap-2">
                <RotateCcw className="w-4 h-4 text-rose-400" />
                คืนแต้มผู้โดยสาร (Audited Refund)
              </h3>
              <div>
                <label className="text-slate-400 font-bold block mb-1">รหัสผู้โดยสาร (Passenger UUID)</label>
                <input
                  required
                  value={refundForm.passengerId}
                  onChange={(e) => setRefundForm({ ...refundForm, passengerId: e.target.value })}
                  placeholder="คลิกปุ่ม 'คืนแต้ม' จากตารางซ้ายมือได้"
                  className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white font-mono"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-slate-400 font-bold block mb-1">รหัสทริป (ป้องกันคืนซ้ำ)</label>
                  <input
                    value={refundForm.tripId}
                    onChange={(e) => setRefundForm({ ...refundForm, tripId: e.target.value })}
                    className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white font-mono"
                  />
                </div>
                <div>
                  <label className="text-slate-400 font-bold block mb-1">จำนวนแต้มที่คืน</label>
                  <input
                    type="number"
                    min={1}
                    max={1000}
                    value={refundForm.points}
                    onChange={(e) => setRefundForm({ ...refundForm, points: parseInt(e.target.value, 10) || 1 })}
                    className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-emerald-400 font-mono font-black"
                  />
                </div>
              </div>
              <div>
                <label className="text-slate-400 font-bold block mb-1">เหตุผลในการคืนแต้ม (บังคับระบุ)</label>
                <input
                  required
                  value={refundForm.reason}
                  onChange={(e) => setRefundForm({ ...refundForm, reason: e.target.value })}
                  placeholder="เช่น คนขับไม่มารับตามจุดนัดหมาย"
                  className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white"
                />
              </div>
              <button
                type="submit"
                className="w-full py-2.5 rounded-xl bg-rose-500 hover:bg-rose-400 text-slate-950 font-black"
              >
                ยืนยันคืนแต้มเข้ากระเป๋า + ลง Audit Log
              </button>
            </form>

            <div className="admin-glass rounded-3xl p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-black text-white flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-violet-400" />
                  วิเคราะห์ปฏิบัติการด้วย AI
                </h3>
                <button
                  onClick={handleRunAiSummary}
                  disabled={aiLoading}
                  className="px-3 py-1.5 rounded-xl bg-violet-500/20 text-violet-300 font-bold text-xs"
                >
                  {aiLoading ? 'กำลังวิเคราะห์...' : 'วิเคราะห์สด'}
                </button>
              </div>
              <div className="p-3.5 rounded-2xl bg-slate-950/80 border border-white/5 text-xs text-slate-300 min-h-[90px] whitespace-pre-wrap">
                {aiSummary || 'กดปุ่มวิเคราะห์สดเพื่อสรุปแนวโน้มรายได้และปริมาณทริปจากฐานข้อมูล'}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: TOP-UP VERIFICATION */}
      {activeTab === 'topups' && (
        <div className="admin-glass rounded-3xl p-6 space-y-4">
          <h3 className="text-base font-black text-white flex items-center gap-2">
            <CreditCard className="w-5 h-5 text-emerald-400" />
            รายการแจ้งเติมแต้ม PromptPay / Payment Gateway ({topups.length} รายการ)
          </h3>
          <div className="overflow-x-auto rounded-2xl border border-white/10 bg-slate-950/60">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-900 text-slate-400 border-b border-white/10">
                <tr>
                  <th className="py-3 px-4">เลขอ้างอิง</th>
                  <th className="py-3 px-4">ผู้โดยสาร</th>
                  <th className="py-3 px-4">ช่องทาง</th>
                  <th className="py-3 px-4 text-right">ยอดโอน (฿)</th>
                  <th className="py-3 px-4 text-right">โบนัส</th>
                  <th className="py-3 px-4">สถานะ</th>
                  <th className="py-3 px-4 text-right">อนุมัติรายการ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {topups.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-12 text-center text-slate-500">ยังไม่มีรายการแจ้งเติมแต้มในระบบ</td>
                  </tr>
                ) : (
                  topups.map((t) => (
                    <tr key={t.paymentRef} className="hover:bg-white/[0.02]">
                      <td className="py-3 px-4 font-mono font-bold text-white">{t.paymentRef}</td>
                      <td className="py-3 px-4 text-slate-200">
                        {t.passengerName} <span className="text-slate-500">({t.passengerPhone})</span>
                      </td>
                      <td className="py-3 px-4 text-slate-400">{t.paymentMethod}</td>
                      <td className="py-3 px-4 text-right font-mono font-black text-emerald-400">฿{t.amountBaht}</td>
                      <td className="py-3 px-4 text-right font-mono text-amber-300">+{t.bonusPoints}</td>
                      <td className="py-3 px-4">
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-black ${
                            t.status === 'CONFIRMED'
                              ? 'bg-emerald-500/15 text-emerald-400'
                              : t.status === 'PENDING'
                              ? 'bg-amber-400/15 text-amber-300'
                              : 'bg-red-500/15 text-red-300'
                          }`}
                        >
                          {t.status}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right">
                        {t.status === 'PENDING' && (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              onClick={() => handleVerifyTopup(t.paymentRef)}
                              className="px-2.5 py-1 rounded-lg bg-emerald-500 text-slate-950 font-black text-[11px]"
                            >
                              อนุมัติ
                            </button>
                            <button
                              onClick={() => handleRejectTopup(t.paymentRef)}
                              className="px-2.5 py-1 rounded-lg bg-red-500/15 text-red-300 font-bold text-[11px]"
                            >
                              ปฏิเสธ
                            </button>
                          </div>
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

      {/* TAB 3: PERSISTENT PROMOTIONS & VOUCHER CAMPAIGNS */}
      {activeTab === 'campaigns' && (
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
          <form onSubmit={handleCreatePromo} className="admin-glass rounded-3xl p-6 space-y-3.5 text-xs">
            <h3 className="text-sm font-black text-white flex items-center gap-2">
              <Plus className="w-4 h-4 text-emerald-400" />
              สร้างแคมเปญ / รหัสคูปองส่วนลดถาวร (PostgreSQL)
            </h3>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="text-slate-400 font-bold block mb-1">รหัสคูปอง (Code)</label>
                <input
                  required
                  placeholder="เช่น PAKNAM50"
                  value={promoForm.code}
                  onChange={(e) => setPromoForm({ ...promoForm, code: e.target.value.toUpperCase() })}
                  className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-emerald-400 font-mono font-black"
                />
              </div>
              <div>
                <label className="text-slate-400 font-bold block mb-1">ประเภทแคมเปญ</label>
                <select
                  value={promoForm.type}
                  onChange={(e) => setPromoForm({ ...promoForm, type: e.target.value })}
                  className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white"
                >
                  <option value="PROMO_CODE">กรอกรหัสส่วนลดแต้ม</option>
                  <option value="TOPUP_BONUS">โบนัสเมื่อเติมแต้ม</option>
                  <option value="RIDE_DISCOUNT">ส่วนลดอัตโนมัติ</option>
                </select>
              </div>
            </div>

            <div>
              <label className="text-slate-400 font-bold block mb-1">ชื่อแคมเปญ</label>
              <input
                required
                placeholder="เช่น ฟรีค่าธรรมเนียมเปิดเมืองสมุทรปราการ"
                value={promoForm.name}
                onChange={(e) => setPromoForm({ ...promoForm, name: e.target.value })}
                className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white"
              />
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="text-slate-400 font-bold block mb-1">
                  {promoForm.type === 'TOPUP_BONUS' ? 'โบนัสแต้มที่แถม' : 'ส่วนลดแต้มต่อเที่ยว'}
                </label>
                <input
                  type="number"
                  min={1}
                  value={promoForm.type === 'TOPUP_BONUS' ? promoForm.bonusPoints : promoForm.discountPoints}
                  onChange={(e) =>
                    promoForm.type === 'TOPUP_BONUS'
                      ? setPromoForm({ ...promoForm, bonusPoints: parseInt(e.target.value, 10) || 0 })
                      : setPromoForm({ ...promoForm, discountPoints: parseInt(e.target.value, 10) || 0 })
                  }
                  className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white font-mono"
                />
              </div>
              <div>
                <label className="text-slate-400 font-bold block mb-1">เพดานงบรวม (แต้มสูงสุด)</label>
                <input
                  type="number"
                  min={50}
                  value={promoForm.maxBudgetPoints}
                  onChange={(e) => setPromoForm({ ...promoForm, maxBudgetPoints: parseInt(e.target.value, 10) || 500 })}
                  className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-amber-300 font-mono font-black"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="text-slate-400 font-bold block mb-1">จำกัดสิทธิ์/คน</label>
                <input
                  type="number"
                  min={0}
                  value={promoForm.maxUsagePerUser}
                  onChange={(e) => setPromoForm({ ...promoForm, maxUsagePerUser: parseInt(e.target.value, 10) || 0 })}
                  className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white font-mono"
                />
              </div>
              <div>
                <label className="text-slate-400 font-bold block mb-1">โควตารวมทั้งหมด</label>
                <input
                  type="number"
                  min={1}
                  value={promoForm.maxTotalUsage}
                  onChange={(e) => setPromoForm({ ...promoForm, maxTotalUsage: parseInt(e.target.value, 10) || 100 })}
                  className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white font-mono"
                />
              </div>
            </div>

            <label className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-950 border border-white/5 cursor-pointer">
              <input
                type="checkbox"
                checked={promoForm.isFreeRide}
                onChange={(e) => setPromoForm({ ...promoForm, isFreeRide: e.target.checked })}
              />
              <span className="text-slate-200 font-bold">ยกเว้นค่าธรรมเนียมระบบทั้งเที่ยว (Free System Fee)</span>
            </label>

            <button
              type="submit"
              className="w-full py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black"
            >
              บันทึกแคมเปญและเปิดใช้งานทันที
            </button>
          </form>

          <div className="xl:col-span-2 admin-glass rounded-3xl p-6 space-y-4">
            <h3 className="text-base font-black text-white flex items-center gap-2">
              <Gift className="w-5 h-5 text-emerald-400" />
              แคมเปญที่บันทึกในฐานข้อมูล ({promos.length} แคมเปญ)
            </h3>
            <div className="space-y-3">
              {promos.map((p) => (
                <div
                  key={p.id}
                  className="p-4 rounded-2xl bg-slate-950/70 border border-white/5 flex flex-wrap items-center justify-between gap-3 text-xs"
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 font-mono font-black">
                        {p.code || p.id}
                      </span>
                      <span className="font-black text-white">{p.name}</span>
                    </div>
                    <div className="text-slate-400">{p.description}</div>
                    <div className="text-[10px] font-mono text-slate-500">
                      ใช้สิทธิ์แล้ว {p.currentTotalUsage} / {p.maxTotalUsage || '∞'} ครั้ง • งบใช้ไป{' '}
                      {p.spentBudgetPoints || 0} / {p.maxBudgetPoints || '∞'} แต้ม
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => handleTogglePromo(p.id)}
                      className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl font-bold ${
                        p.active
                          ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                          : 'bg-slate-800 text-slate-400'
                      }`}
                    >
                      {p.active ? <ToggleRight className="w-4 h-4" /> : <ToggleLeft className="w-4 h-4" />}
                      {p.active ? 'เปิดอยู่' : 'ปิดอยู่'}
                    </button>
                    <button
                      onClick={() => handleDeletePromo(p.id, p.name)}
                      className="p-2 rounded-xl bg-red-500/10 hover:bg-red-500/20 text-red-400"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
