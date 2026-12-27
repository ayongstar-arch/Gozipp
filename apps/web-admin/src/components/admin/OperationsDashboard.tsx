'use client';

import React from 'react';
import { motion } from 'framer-motion';
import {
  Users,
  Navigation,
  Clock,
  Activity,
  Car,
  Bike,
  UserCheck,
  RefreshCw,
  ArrowUpRight,
  AlertCircle,
} from 'lucide-react';
import {
  AreaChart,
  Area,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from 'recharts';

import KpiCard from './KpiCard';
import LiveActivityFeed from './LiveActivityFeed';
import OtpFunnelPanel from './OtpFunnelPanel';
import { useAdminDashboard } from '@/hooks/useAdminDashboard';
import { useAdminStore } from '@/stores/adminStore';
import { adminFetch } from '@/lib/adminApi';
import { usePassCatalog, type PassOverview } from '@/lib/passMode';
import { CalendarDays } from 'lucide-react';

function ChartTooltip({ active, payload, label }: any) {
  if (!active || !payload?.length) return null;
  return (
    <div className="bg-slate-800/95 backdrop-blur-md border border-white/10 rounded-xl px-3 py-2 shadow-xl">
      <p className="text-[10px] font-bold text-slate-400 uppercase mb-1">{label}</p>
      <p className="text-sm font-black text-white">
        {typeof payload[0].value === 'number'
          ? payload[0].value.toLocaleString()
          : payload[0].value}
      </p>
    </div>
  );
}

export default function OperationsDashboard() {
  const { kpis, hourlyTrips, dailyRevenue, recentActivity, activeQueues, isLoading, error, refresh } =
    useAdminDashboard();
  const setActiveSection = useAdminStore((s) => s.setActiveSection);
  const passOn = usePassCatalog().enabled;
  const [passOverview, setPassOverview] = React.useState<PassOverview | null>(null);

  React.useEffect(() => {
    if (!passOn) return;
    let active = true;
    adminFetch<PassOverview>('/api/v1/admin/pass/overview')
      .then((res) => {
        if (active && res?.enabled) setPassOverview(res);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [passOn]);

  const healthColor =
    kpis.systemHealth === 'HEALTHY'
      ? 'emerald'
      : kpis.systemHealth === 'WARNING'
      ? 'amber'
      : 'red';

  const maxQueue = Math.max(1, ...activeQueues.map((q) => q.queueCount || 0));

  return (
    <div className="space-y-4 sm:space-y-6 p-4 sm:p-6">
      {/* Live Data Status Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/20 font-bold">
            <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
            Real-time PostgreSQL & Redis (0% Mock Data)
          </span>
          <span
            className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full font-bold border ${
              kpis.taxiFlags.publicBookingEnabled
                ? 'bg-amber-400/15 text-amber-300 border-amber-400/30'
                : 'bg-slate-900 text-slate-400 border-white/10'
            }`}
          >
            <Car className="w-3.5 h-3.5" />
            GOZIPP TAXI: {kpis.taxiFlags.publicBookingEnabled ? 'LIVE PUBLIC' : 'STAGING / GATED'}
          </span>
        </div>

        <button
          type="button"
          onClick={refresh}
          className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-bold text-white flex items-center gap-1.5"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
          <span>อัปเดต KPI</span>
        </button>
      </div>

      {error && (
        <div className="p-3.5 rounded-2xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs font-bold flex items-center gap-2">
          <AlertCircle className="w-4 h-4" />
          <span>{error}</span>
        </div>
      )}

      {/* ── Primary KPI Row ── */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <KpiCard
          title="คนขับออนไลน์ทั้งหมด"
          value={kpis.activeDrivers}
          icon={Users}
          color="green"
          loading={isLoading}
          index={0}
        />
        <KpiCard
          title="เที่ยววิ่งวันนี้ (วิน + แท็กซี่)"
          value={kpis.tripsToday}
          icon={Navigation}
          color="blue"
          loading={isLoading}
          index={1}
        />
        <KpiCard
          title="เวลารอจับคู่เฉลี่ย"
          value={kpis.avgWaitTime}
          icon={Clock}
          color="amber"
          loading={isLoading}
          index={2}
        />
        <KpiCard
          title="สถานะระบบโครงสร้าง"
          value={kpis.systemHealth}
          icon={Activity}
          color={healthColor}
          loading={isLoading}
          index={3}
        />
      </div>

      {/* ── Dual-Mobility Breakdown + Pending Action Cards ── */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="admin-glass rounded-2xl p-4 sm:p-5 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[10px] font-black text-emerald-400 uppercase tracking-wider flex items-center gap-1.5">
              <Bike className="w-3.5 h-3.5 shrink-0" /> GOZIPP MOTO (วิน 0% GP)
            </div>
            <div className="text-2xl font-black text-white mt-1.5 font-mono tabular-nums">
              {kpis.serviceBreakdown.motoTripsToday} <span className="text-xs font-sans text-slate-400">เที่ยววันนี้</span>
            </div>
            <div className="text-xs text-slate-400 mt-1">
              คนขับวินออนไลน์: <strong className="text-emerald-400 tabular-nums">{kpis.serviceBreakdown.motoDriversOnline}</strong> • ผู้โดยสารรวม {kpis.totalPassengers.toLocaleString()}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setActiveSection('warroom')}
            className="min-w-[40px] min-h-[40px] shrink-0 flex items-center justify-center rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400"
            title="เปิดแผนที่ War Room"
          >
            <ArrowUpRight className="w-5 h-5" />
          </button>
        </div>

        <div className="admin-glass rounded-2xl p-4 sm:p-5 flex items-center justify-between gap-3 border border-amber-400/15">
          <div className="min-w-0">
            <div className="text-[10px] font-black text-amber-300 uppercase tracking-wider flex items-center gap-1.5">
              <Car className="w-3.5 h-3.5 shrink-0" /> GOZIPP TAXI (DLT มิเตอร์)
            </div>
            <div className="text-2xl font-black text-white mt-1.5 font-mono tabular-nums">
              {kpis.serviceBreakdown.taxiTripsToday} <span className="text-xs font-sans text-slate-400">เที่ยววันนี้</span>
            </div>
            <div className="text-xs text-slate-400 mt-1">
              แท็กซี่พร้อมรับงาน: <strong className="text-amber-300 tabular-nums">{kpis.serviceBreakdown.taxiDriversOnline}</strong> • รถผ่าน DLT {kpis.serviceBreakdown.totalTaxiVehicles} คัน
            </div>
          </div>
          <button
            type="button"
            onClick={() => setActiveSection('taxi')}
            className="min-w-[40px] min-h-[40px] shrink-0 flex items-center justify-center rounded-xl bg-amber-400/10 hover:bg-amber-400/20 text-amber-300"
            title="เปิดศูนย์ควบคุมแท็กซี่"
          >
            <ArrowUpRight className="w-5 h-5" />
          </button>
        </div>

        <div className="admin-glass rounded-2xl p-4 sm:p-5 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[10px] font-black text-sky-400 uppercase tracking-wider flex items-center gap-1.5">
              <UserCheck className="w-3.5 h-3.5 shrink-0" /> คิวรอตรวจ KYC & รถ DLT
            </div>
            <div className="text-2xl font-black text-white mt-1.5 font-mono tabular-nums">
              {kpis.pendingDrivers + kpis.pendingVehicles}{' '}
              <span className="text-xs font-sans text-slate-400">รายการค้างตรวจ</span>
            </div>
            <div className="text-xs text-slate-400 mt-1">
              คนขับใหม่ <strong className="text-white tabular-nums">{kpis.pendingDrivers}</strong> • ยานพาหนะใหม่{' '}
              <strong className="text-amber-300 tabular-nums">{kpis.pendingVehicles}</strong>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setActiveSection('kyc')}
            className="min-w-[40px] min-h-[40px] shrink-0 flex items-center justify-center rounded-xl bg-sky-500/10 hover:bg-sky-500/20 text-sky-400"
            title="เปิดหน้าอนุมัติเอกสาร PDPA"
          >
            <ArrowUpRight className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* ── GOZIPP Pass Live Summary Strip ── */}
      {passOn && passOverview && (
        <div className="admin-glass rounded-2xl p-4 sm:p-5 border border-emerald-500/20 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/25 flex items-center justify-center shrink-0">
              <CalendarDays className="w-5 h-5 text-emerald-400" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-white">สรุปแพ็กเกจ GOZIPP Pass (ผู้โดยสาร)</h3>
              <p className="text-xs text-slate-400 mt-0.5 tabular-nums">
                ยอดขายวันนี้ <strong className="text-emerald-400">฿{passOverview.salesBaht.today.toLocaleString()}</strong> •
                30 วัน <strong className="text-white">฿{passOverview.salesBaht.last30Days.toLocaleString()}</strong> •
                ผู้โดยสารมี Pass <strong className="text-white">{passOverview.members.withPass.toLocaleString()}</strong> คน •
                ช่วงทดลองฟรี {passOverview.rules?.trialDays ?? 14} วัน <strong className="text-sky-300">{passOverview.members.onTrial.toLocaleString()}</strong> คน
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setActiveSection('finance')}
            className="min-h-[38px] px-4 py-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 font-bold text-xs inline-flex items-center justify-center gap-1.5 shrink-0 transition-colors"
          >
            <span>จัดการแพ็กเกจ GOZIPP Pass</span>
            <ArrowUpRight className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* ── Real Charts Row ── */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          className="admin-glass rounded-2xl p-4 sm:p-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 mb-5">
            <div>
              <h3 className="text-sm font-black text-white tracking-tight">จำนวนเที่ยวรายชั่วโมง (ฐานข้อมูลจริง)</h3>
              <p className="text-[10px] font-bold text-slate-500 uppercase tracking-widest mt-0.5">
                Hourly Trips Today
              </p>
            </div>
            <span className="text-[10px] font-bold text-emerald-400 bg-emerald-500/10 px-2.5 py-1 rounded-lg">
              สำเร็จ {kpis.completedTripsToday} เที่ยว
            </span>
          </div>
          <div className="h-56">
            {isLoading ? (
              <div className="w-full h-full bg-white/[0.02] rounded-xl animate-pulse" />
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={hourlyTrips} margin={{ top: 5, right: 5, left: -20, bottom: 0 }}>
                  <defs>
                    <linearGradient id="tripGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#22C55E" stopOpacity={0.3} />
                      <stop offset="95%" stopColor="#22C55E" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" vertical={false} />
                  <XAxis dataKey="hour" stroke="#334155" tick={{ fill: '#64748b', fontSize: 10, fontWeight: 700 }} axisLine={false} tickLine={false} />
                  <YAxis stroke="#334155" tick={{ fill: '#64748b', fontSize: 10, fontWeight: 700 }} axisLine={false} tickLine={false} allowDecimals={false} />
                  <Tooltip content={<ChartTooltip />} />
                  <Area type="monotone" dataKey="count" stroke="#22C55E" strokeWidth={2} fill="url(#tripGrad)" />
                </AreaChart>
              </ResponsiveContainer>
            )}
          </div>
        </motion.div>

        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          className="admin-glass rounded-2xl p-4 sm:p-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 mb-5">
            <div>
              <h3 className="text-sm font-black text-white tracking-tight">มูลค่าค่าโดยสาร 7 วันย้อนหลัง (฿)</h3>
              <p className="text-[10px] font-bold text-slate-500 uppercase tracking-widest mt-0.5">
                7-Day Gross Volume (100% To Drivers)
              </p>
            </div>
            <span className="text-[10px] font-bold text-slate-300 bg-white/5 px-2.5 py-1 rounded-lg font-mono tabular-nums">
              วันนี้ ฿{kpis.revenueToday.toLocaleString()}
            </span>
          </div>
          <div className="h-56">
            {isLoading ? (
              <div className="w-full h-full bg-white/[0.02] rounded-xl animate-pulse" />
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={dailyRevenue} margin={{ top: 5, right: 5, left: -20, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" vertical={false} />
                  <XAxis dataKey="day" stroke="#334155" tick={{ fill: '#64748b', fontSize: 10, fontWeight: 700 }} axisLine={false} tickLine={false} />
                  <YAxis stroke="#334155" tick={{ fill: '#64748b', fontSize: 10, fontWeight: 700 }} axisLine={false} tickLine={false} />
                  <Tooltip content={<ChartTooltip />} />
                  <Bar dataKey="amount" fill="#22C55E" radius={[6, 6, 0, 0]} maxBarSize={40} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </motion.div>
      </div>

      {/* ── Bottom Row: Real Activity Feed & Active Win Stations ── */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <LiveActivityFeed events={recentActivity} loading={isLoading} />

        <div className="admin-glass rounded-2xl p-4 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-5">
            <div>
              <h3 className="text-sm font-black text-white tracking-tight">สถานะคิววินปัจจุบัน (Live Redis Queues)</h3>
              <p className="text-[10px] font-bold text-slate-500 uppercase tracking-widest mt-0.5">
                Active Win Stations
              </p>
            </div>
            <button
              onClick={() => setActiveSection('queue')}
              className="text-[11px] font-bold text-emerald-400 hover:text-emerald-300"
            >
              จัดการคิวทั้งหมด →
            </button>
          </div>

          {activeQueues.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-500">
              ยังไม่มีข้อมูลจุดวินที่เชื่อมต่อคิวสด
            </div>
          ) : (
            <div className="space-y-4">
              {activeQueues.map((zone, i) => {
                const pct = Math.min(100, Math.round(((zone.queueCount || 0) / maxQueue) * 100));
                return (
                  <div key={zone.id}>
                    <div className="flex items-center justify-between mb-1.5 text-xs">
                      <span className="font-bold text-slate-200">
                        {i + 1}. {zone.name}{' '}
                        <span className="text-[10px] text-slate-500">({zone.area || zone.id})</span>
                      </span>
                      <span className="font-mono font-black text-emerald-400">{zone.queueCount} คัน</span>
                    </div>
                    <div className="h-2 rounded-full bg-white/5 overflow-hidden">
                      <div
                        style={{ width: `${Math.max(6, pct)}%` }}
                        className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-teal-400 transition-all"
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
      <OtpFunnelPanel />
    </div>
  );
}
