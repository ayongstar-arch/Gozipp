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

interface LedgerResponse {
  summary: {
    totalGrossVolume: number;
    totalDriverEarnings: number;
    totalPlatformFeesCollected: number;
    commissionModel: string;
  };
  ledgerEntries: LedgerEntry[];
}

interface PromotionItem {
  id: string;
  name: string;
  type: string;
  description: string;
  active: boolean;
  currentTotalUsage: number;
  maxTotalUsage: number;
}

export default function FinancePromotionsPanel() {
  const adminUser = useAdminStore((s) => s.adminUser);
  const [ledger, setLedger] = useState<LedgerResponse | null>(null);
  const [promos, setPromos] = useState<PromotionItem[]>([]);
  const [aiSummary, setAiSummary] = useState<string | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const notify = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 4000);
  };

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ledRes, proRes] = await Promise.all([
        adminFetch<LedgerResponse>('/api/v1/admin/finance/ledger?limit=100'),
        adminFetch<{ promotions: PromotionItem[] }>('/api/v1/admin/promotions'),
      ]);
      setLedger(ledRes);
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

  const handleTogglePromo = async (id: string) => {
    try {
      await adminFetch(`/api/v1/admin/promotions/${id}/toggle`, { method: 'POST' });
      notify('เปลี่ยนสถานะโปรโมชันสำเร็จ (บันทึก Audit Log แล้ว)');
      loadData();
    } catch (e: any) {
      setError(e.message);
    }
  };

  const handleDailyClose = async () => {
    const today = new Date().toISOString().split('T')[0];
    if (!window.confirm(`ยืนยันการปิดยอดบัญชีประจำวันที่ ${today} (Daily Close Seal)?`)) return;
    try {
      await adminFetch('/api/v1/admin/daily-close', {
        method: 'POST',
        body: JSON.stringify({ date: today, confirmedBy: adminUser?.username || 'ADMIN' }),
      });
      notify(`ปิดยอดบัญชีประจำวันที่ ${today} เรียบร้อยแล้ว`);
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
    const header = ['LedgerID', 'TripID', 'Service', 'Date', 'FareTHB', 'DriverEarningTHB', 'SystemFeeTHB', 'Status'];
    const csv = [
      header.join(','),
      ...rows.map((r) =>
        [r.id, r.tripId, r.serviceType || 'MOTO', r.date, r.totalFare, r.driverEarning, r.systemFee, r.status].join(','),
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

      {/* Summary Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="admin-glass rounded-2xl p-5">
          <div className="text-[11px] font-bold text-slate-400">ยอดค่าโดยสารหมุนเวียน (Gross Volume)</div>
          <div className="text-2xl font-black text-white font-mono mt-1">
            ฿{(ledger?.summary?.totalGrossVolume || 0).toLocaleString()}
          </div>
          <div className="text-[11px] text-slate-500 mt-1">ฐานข้อมูลธุรกรรมจริง PostgreSQL</div>
        </div>

        <div className="admin-glass rounded-2xl p-5 border border-emerald-500/20">
          <div className="text-[11px] font-bold text-emerald-400">คนขับรับเต็ม 100% (GP 0%)</div>
          <div className="text-2xl font-black text-emerald-400 font-mono mt-1">
            ฿{(ledger?.summary?.totalDriverEarnings || 0).toLocaleString()}
          </div>
          <div className="text-[11px] text-slate-500 mt-1">Model: {ledger?.summary?.commissionModel || 'ZERO_COMMISSION_GP0'}</div>
        </div>

        <div className="admin-glass rounded-2xl p-5">
          <div className="text-[11px] font-bold text-sky-400">รายได้ค่าบริการระบบเหมาจ่าย (Platform Fee)</div>
          <div className="text-2xl font-black text-sky-400 font-mono mt-1">
            ฿{(ledger?.summary?.totalPlatformFeesCollected || 0).toLocaleString()}
          </div>
          <div className="text-[11px] text-slate-500 mt-1">หักเหมาจ่าย 2 แต้ม/เที่ยว จากกระเป๋าผู้โดยสาร</div>
        </div>
      </div>

      {/* Ledger Table */}
      <div className="admin-glass rounded-3xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-base font-black text-white flex items-center gap-2">
            <Wallet className="w-5 h-5 text-emerald-400" />
            บัญชีแยกประเภทการเดินทาง (Real Financial Ledger)
          </h3>
          <div className="flex items-center gap-2">
            <button
              onClick={handleDailyClose}
              className="px-3.5 py-2 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-300 font-bold text-xs flex items-center gap-1.5"
            >
              <Lock className="w-3.5 h-3.5" /> ปิดยอดรายวัน (Daily Close)
            </button>
            <button
              onClick={handleExportCsv}
              className="px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-white font-bold text-xs flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" /> Export CSV
            </button>
            <button
              onClick={loadData}
              className="p-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-white"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        <div className="overflow-x-auto rounded-2xl border border-white/10 bg-slate-950/60 max-h-[380px] admin-scrollbar">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-900 text-slate-400 sticky top-0 border-b border-white/10">
              <tr>
                <th className="py-3 px-4">Ledger / วันที่</th>
                <th className="py-3 px-4">บริการ</th>
                <th className="py-3 px-4">เส้นทาง</th>
                <th className="py-3 px-4 text-right">ค่าโดยสาร (คนขับ 100%)</th>
                <th className="py-3 px-4 text-right">ค่าบริการระบบ</th>
                <th className="py-3 px-4 text-right">สถานะ</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {(ledger?.ledgerEntries || []).length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-14 text-center text-slate-500">ยังไม่มีรายการเดินบัญชีในฐานข้อมูล</td>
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
                    <td className="py-3 px-4 max-w-[260px] truncate text-slate-300">
                      {row.pickup || '-'} → {row.destination || '-'}
                    </td>
                    <td className="py-3 px-4 text-right font-mono font-black text-emerald-400">
                      ฿{row.driverEarning.toLocaleString()}
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-sky-400">฿{row.systemFee}</td>
                    <td className="py-3 px-4 text-right">
                      <span className="px-2 py-0.5 rounded bg-white/5 text-[10px] font-bold text-slate-300">
                        {row.status}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Promotions & AI Executive Summary */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <div className="admin-glass rounded-3xl p-6 space-y-4">
          <h3 className="text-base font-black text-white flex items-center gap-2">
            <Gift className="w-5 h-5 text-emerald-400" />
            จัดการแคมเปญ & โปรโมชัน ({promos.length})
          </h3>
          <div className="space-y-3">
            {promos.map((p) => (
              <div
                key={p.id}
                className="p-4 rounded-2xl bg-slate-950/70 border border-white/5 flex items-center justify-between gap-3 text-xs"
              >
                <div>
                  <div className="font-black text-white">{p.name}</div>
                  <div className="text-slate-400 mt-0.5">{p.description}</div>
                  <div className="text-[10px] font-mono text-slate-500 mt-1">
                    ใช้แล้ว {p.currentTotalUsage} / {p.maxTotalUsage || '∞'} ครั้ง
                  </div>
                </div>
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
              </div>
            ))}
          </div>
        </div>

        <div className="admin-glass rounded-3xl p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-black text-white flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-violet-400" />
              สรุปวิเคราะห์ปฏิบัติการ AI (Live Backend AI)
            </h3>
            <button
              onClick={handleRunAiSummary}
              disabled={aiLoading}
              className="px-4 py-2 rounded-xl bg-violet-500/20 hover:bg-violet-500/30 border border-violet-500/30 text-violet-300 font-bold text-xs"
            >
              {aiLoading ? 'กำลังวิเคราะห์...' : 'เรียกวิเคราะห์สด'}
            </button>
          </div>
          <div className="p-4 rounded-2xl bg-slate-950/80 border border-white/5 text-xs text-slate-300 leading-relaxed min-h-[150px] whitespace-pre-wrap">
            {aiSummary || 'กดปุ่ม "เรียกวิเคราะห์สด" เพื่อดึงข้อมูลจริงจาก PostgreSQL และประมวลผลสรุปภาพรวมปฏิบัติการ'}
          </div>
        </div>
      </div>
    </div>
  );
}
