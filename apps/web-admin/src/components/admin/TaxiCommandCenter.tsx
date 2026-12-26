'use client';

import React, { useEffect, useState, useCallback } from 'react';
import {
  Car,
  Power,
  Radar,
  Activity,
  Save,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  ShieldAlert,
  Clock,
  Gauge,
} from 'lucide-react';
import { adminFetch } from '@/lib/adminApi';

interface RoundCfg {
  round: number;
  radiusKm: number;
  timeoutSeconds: number;
}

interface TaxiConfig {
  rounds: RoundCfg[];
  maxLocationAgeMs: number;
  averageSpeedKmh: number;
  matchingEnabled: boolean;
  dispatchEnabled: boolean;
  publicBookingEnabled: boolean;
}

interface TelemetrySummary {
  totalDispatches: number;
  offersSent: number;
  noDriverFound: number;
  flagBlocked: number;
  totalLockConflicts: number;
  avgDurationMs: number;
  avgCandidates: number;
  offerRatePct: number;
}

interface TelemetryRow {
  tripId: string;
  startTime: number;
  durationMs?: number;
  searchRoundsCount: number;
  candidatesConsidered: number;
  eligibleCandidatesCount: number;
  offersSentCount: number;
  lockConflictsCount: number;
  finalState: string;
  assignedDriverId?: string;
  failureReason?: string;
}

export default function TaxiCommandCenter() {
  const [config, setConfig] = useState<TaxiConfig | null>(null);
  const [summary, setSummary] = useState<TelemetrySummary | null>(null);
  const [logs, setLogs] = useState<TelemetryRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [cfg, tel] = await Promise.all([
        adminFetch<TaxiConfig>('/api/v1/admin/taxi/config'),
        adminFetch<{ summary: TelemetrySummary; logs: TelemetryRow[] }>('/api/v1/admin/taxi/telemetry'),
      ]);
      setConfig(cfg);
      setSummary(tel?.summary || null);
      setLogs(Array.isArray(tel?.logs) ? tel.logs : []);
    } catch (e: any) {
      setError(e?.message || 'ไม่สามารถโหลดการตั้งค่าแท็กซี่ได้');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const saveConfig = async (nextConfig: TaxiConfig, label = 'บันทึกการตั้งค่า GOZIPP TAXI สำเร็จ (บันทึก Audit Log แล้ว)') => {
    setSaving(true);
    setError(null);
    try {
      const res = await adminFetch<{ config: TaxiConfig }>('/api/v1/admin/taxi/config', {
        method: 'POST',
        body: JSON.stringify(nextConfig),
      });
      setConfig(res.config || nextConfig);
      setToast(label);
      setTimeout(() => setToast(null), 4000);
    } catch (e: any) {
      setError(e?.message || 'บันทึกไม่สำเร็จ');
    } finally {
      setSaving(false);
    }
  };

  const toggleFlag = (key: 'matchingEnabled' | 'dispatchEnabled' | 'publicBookingEnabled') => {
    if (!config) return;
    const nextVal = !config[key];
    if (key === 'publicBookingEnabled' && nextVal) {
      const confirmed = window.confirm(
        'ยืนยันเปิดใช้งาน GOZIPP TAXI สำหรับผู้โดยสารสาธารณะ (Public Booking)?\nกรุณาตรวจสอบว่าคนขับแท็กซี่และระบบมิเตอร์พร้อมให้บริการแล้ว',
      );
      if (!confirmed) return;
    }
    const next = { ...config, [key]: nextVal };
    saveConfig(next, `อัปเดตสถานะ ${key} เป็น ${nextVal ? 'ON' : 'OFF'} เรียบร้อยแล้ว`);
  };

  const updateRound = (idx: number, field: 'radiusKm' | 'timeoutSeconds', value: number) => {
    if (!config) return;
    const rounds = config.rounds.map((r, i) => (i === idx ? { ...r, [field]: value } : r));
    setConfig({ ...config, rounds });
  };

  return (
    <div className="p-4 sm:p-6 space-y-4 sm:space-y-6">
      {/* Top Status Banner */}
      <div className="admin-glass rounded-3xl p-6 flex flex-wrap items-center justify-between gap-4 border border-amber-400/20">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-2xl bg-amber-400/15 border border-amber-400/30 flex items-center justify-center text-amber-300">
            <Car className="w-6 h-6" />
          </div>
          <div>
            <h2 className="text-lg font-black text-white">ศูนย์ควบคุมปฏิบัติการ GOZIPP TAXI (Feature Flags & Dispatch)</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              ควบคุมการเปิด-ปิดระบบจับคู่แท็กซี่ รัศมีค้นหาแบบขยายตัว 4 รอบ และติดตาม Dispatch Telemetry แบบ Real-time
            </p>
          </div>
        </div>
        <button
          onClick={loadData}
          className="px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-bold text-white flex items-center gap-2"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>อัปเดต Telemetry</span>
        </button>
      </div>

      {error && (
        <div className="p-3.5 rounded-2xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs font-bold flex items-center gap-2">
          <AlertTriangle className="w-4 h-4" />
          <span>{error}</span>
        </div>
      )}
      {toast && (
        <div className="p-3.5 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-bold flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4" />
          <span>{toast}</span>
        </div>
      )}

      {/* 3 Master Kill Switches */}
      {config && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {[
            {
              key: 'matchingEnabled' as const,
              title: '1. Taxi Matching Engine',
              desc: 'เปิดระบบค้นหาและคำนวณคะแนนจัดอันดับแท็กซี่ในรัศมีรอบจุดรับ',
              risk: 'Staging Safe',
            },
            {
              key: 'dispatchEnabled' as const,
              title: '2. Taxi Offer Dispatch',
              desc: 'ส่งคำขอรับงาน (Offer Timeout 15s) ไปยังแอปคนขับแท็กซี่พร้อมล็อกงานซ้อน',
              risk: 'Ops Control',
            },
            {
              key: 'publicBookingEnabled' as const,
              title: '3. Public Taxi Booking',
              desc: 'อนุญาตให้ผู้โดยสารทั่วไปกดเรียกรถแท็กซี่บนหน้าแอปสาธารณะได้ทันที',
              risk: 'Production Gate',
            },
          ].map((flag) => {
            const on = config[flag.key];
            return (
              <div
                key={flag.key}
                className={`admin-glass rounded-2xl p-5 border transition-all flex flex-col justify-between gap-4 ${
                  on ? 'border-emerald-500/40 bg-emerald-500/[0.04]' : 'border-white/10'
                }`}
              >
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-md bg-white/5 text-slate-400">
                      {flag.risk}
                    </span>
                    <span
                      className={`text-[10px] font-black px-2.5 py-0.5 rounded-full ${
                        on ? 'bg-emerald-500/20 text-emerald-400' : 'bg-slate-800 text-slate-400'
                      }`}
                    >
                      {on ? 'ACTIVE' : 'DISABLED'}
                    </span>
                  </div>
                  <h3 className="text-sm font-black text-white pt-1">{flag.title}</h3>
                  <p className="text-xs text-slate-400 leading-relaxed">{flag.desc}</p>
                </div>

                <button
                  disabled={saving}
                  onClick={() => toggleFlag(flag.key)}
                  className={`w-full py-2.5 rounded-xl font-black text-xs flex items-center justify-center gap-2 transition-all ${
                    on
                      ? 'bg-red-500/15 hover:bg-red-500/25 text-red-300 border border-red-500/30'
                      : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 shadow-lg shadow-emerald-500/15'
                  }`}
                >
                  <Power className="w-4 h-4" />
                  <span>{on ? 'ปิดสวิตช์ (Kill Switch)' : 'เปิดใช้งาน'}</span>
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Progressive Radius Editor & Live Telemetry Summary */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        {/* Progressive Radius Rounds */}
        {config && (
          <div className="admin-glass rounded-3xl p-6 space-y-5">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-black text-white flex items-center gap-2">
                  <Radar className="w-5 h-5 text-emerald-400" />
                  ตั้งค่ารัศมีค้นหาแบบขยายตัว (Progressive Radius Rounds)
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  ปรับระยะค้นหา (กม.) และเวลาหมดอายุต่อรอบ (วินาที) แบบสดโดยไม่ต้องรีสตาร์ตเซิร์ฟเวอร์
                </p>
              </div>
            </div>

            <div className="space-y-3">
              {config.rounds.map((r, idx) => (
                <div
                  key={r.round}
                  className="grid grid-cols-3 gap-3 items-center p-3 rounded-2xl bg-slate-950/80 border border-white/5 text-xs"
                >
                  <div className="font-black text-amber-300">รอบที่ {r.round}</div>
                  <div>
                    <label className="text-[10px] text-slate-500 block mb-1">รัศมี (กม.)</label>
                    <input
                      type="number"
                      step="0.5"
                      min={0.5}
                      max={30}
                      value={r.radiusKm}
                      onChange={(e) => updateRound(idx, 'radiusKm', parseFloat(e.target.value) || 1)}
                      className="w-full bg-slate-900 border border-white/10 rounded-lg px-2.5 py-1.5 text-white font-mono font-bold"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] text-slate-500 block mb-1">Timeout (วินาที)</label>
                    <input
                      type="number"
                      min={5}
                      max={60}
                      value={r.timeoutSeconds}
                      onChange={(e) => updateRound(idx, 'timeoutSeconds', parseInt(e.target.value, 10) || 15)}
                      className="w-full bg-slate-900 border border-white/10 rounded-lg px-2.5 py-1.5 text-white font-mono font-bold"
                    />
                  </div>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-4 pt-2">
              <div className="p-3.5 rounded-2xl bg-slate-950/80 border border-white/5">
                <label className="text-[11px] font-bold text-slate-400 flex items-center gap-1.5 mb-1.5">
                  <Clock className="w-3.5 h-3.5 text-emerald-400" />
                  อายุพิกัด GPS สูงสุด (วินาที)
                </label>
                <input
                  type="number"
                  min={30}
                  max={1800}
                  value={Math.round(config.maxLocationAgeMs / 1000)}
                  onChange={(e) =>
                    setConfig({ ...config, maxLocationAgeMs: (parseInt(e.target.value, 10) || 300) * 1000 })
                  }
                  className="w-full bg-slate-900 border border-white/10 rounded-xl px-3 py-2 text-sm font-mono font-black text-white"
                />
              </div>

              <div className="p-3.5 rounded-2xl bg-slate-950/80 border border-white/5">
                <label className="text-[11px] font-bold text-slate-400 flex items-center gap-1.5 mb-1.5">
                  <Gauge className="w-3.5 h-3.5 text-amber-400" />
                  ความเร็วเฉลี่ยคำนวณ ETA (กม./ชม.)
                </label>
                <input
                  type="number"
                  min={5}
                  max={100}
                  value={config.averageSpeedKmh}
                  onChange={(e) =>
                    setConfig({ ...config, averageSpeedKmh: parseInt(e.target.value, 10) || 30 })
                  }
                  className="w-full bg-slate-900 border border-white/10 rounded-xl px-3 py-2 text-sm font-mono font-black text-white"
                />
              </div>
            </div>

            <button
              disabled={saving}
              onClick={() => saveConfig(config)}
              className="w-full py-3 rounded-2xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-black text-xs flex items-center justify-center gap-2 shadow-lg shadow-emerald-500/20"
            >
              <Save className="w-4 h-4" />
              <span>{saving ? 'กำลังบันทึก...' : 'บันทึกพารามิเตอร์การจับคู่แท็กซี่'}</span>
            </button>
          </div>
        )}

        {/* Dispatch Telemetry Metrics & Recent Log */}
        <div className="admin-glass rounded-3xl p-6 flex flex-col space-y-5">
          <div>
            <h3 className="text-base font-black text-white flex items-center gap-2">
              <Activity className="w-5 h-5 text-sky-400" />
              สถิติการจ่ายงานแท็กซี่สด (Dispatch Telemetry)
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              ตรวจสอบอัตราการส่ง Offer สำเร็จ, Cross-Service Lock Conflicts และความเร็วการจับคู่
            </p>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {[
              { label: 'จ่ายงานทั้งหมด', value: summary?.totalDispatches ?? 0, color: 'text-white' },
              { label: 'อัตรา Offer สำเร็จ', value: `${summary?.offerRatePct ?? 0}%`, color: 'text-emerald-400' },
              { label: 'เวลาจับคู่เฉลี่ย', value: `${summary?.avgDurationMs ?? 0}ms`, color: 'text-sky-400' },
              { label: 'Lock Conflicts', value: summary?.totalLockConflicts ?? 0, color: 'text-amber-400' },
            ].map((m) => (
              <div key={m.label} className="p-3 rounded-2xl bg-slate-950/80 border border-white/5">
                <div className="text-[10px] font-bold text-slate-500">{m.label}</div>
                <div className={`text-xl font-black font-mono mt-1 ${m.color}`}>{m.value}</div>
              </div>
            ))}
          </div>

          <div className="flex-1 overflow-x-auto overflow-y-auto max-h-[340px] border border-white/5 rounded-2xl bg-slate-950/60 admin-scrollbar">
            {logs.length === 0 ? (
              <div className="py-16 text-center text-xs text-slate-500 space-y-1">
                <ShieldAlert className="w-8 h-8 text-slate-700 mx-auto" />
                <div>ยังไม่มีรายการ Dispatch Telemetry ในรอบการทำงานนี้</div>
              </div>
            ) : (
              <table className="w-full min-w-[440px] text-left text-[11px] whitespace-nowrap">
                <thead className="bg-slate-900 text-slate-400 sticky top-0 border-b border-white/5">
                  <tr>
                    <th className="py-2.5 px-3">Trip</th>
                    <th className="py-2.5 px-3">Rounds</th>
                    <th className="py-2.5 px-3">Candidates</th>
                    <th className="py-2.5 px-3">Latency</th>
                    <th className="py-2.5 px-3 text-right">State</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5 font-mono">
                  {logs.map((row, i) => (
                    <tr key={`${row.tripId}-${i}`} className="hover:bg-white/[0.02]">
                      <td className="py-2.5 px-3 text-slate-300">{row.tripId.slice(0, 10)}</td>
                      <td className="py-2.5 px-3 text-slate-400">{row.searchRoundsCount}</td>
                      <td className="py-2.5 px-3 text-slate-300">{row.eligibleCandidatesCount}</td>
                      <td className="py-2.5 px-3 text-sky-400">{row.durationMs ?? 0}ms</td>
                      <td className="py-2.5 px-3 text-right">
                        <span
                          className={`px-2 py-0.5 rounded font-bold text-[10px] ${
                            row.finalState === 'OFFER_SENT'
                              ? 'bg-emerald-500/15 text-emerald-400'
                              : row.finalState === 'FEATURE_FLAG_DISABLED'
                              ? 'bg-amber-500/15 text-amber-300'
                              : 'bg-red-500/15 text-red-400'
                          }`}
                        >
                          {row.finalState}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
