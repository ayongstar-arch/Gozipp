'use client';

import React, { useEffect, useState, useCallback } from 'react';
import {
  Scale,
  Calculator,
  SlidersHorizontal,
  Users,
  CheckCircle2,
  RefreshCw,
  ShieldCheck,
  AlertCircle,
} from 'lucide-react';
import { adminFetch } from '@/lib/adminApi';

interface DltAuditResponse {
  regulation: string;
  standardBaseFareThb: number;
  largeVehicleBaseFareThb: number;
  trafficDelayRateThbPerMin: number;
  trafficDelayCondition: string;
  statutoryRoundingRule: string;
  tiers: Array<{ range: string; ratePerKm: number; largeRatePerKm?: number; note: string }>;
  simulationInput: { distanceKm: number; durationMins: number; isLargeVehicle: boolean };
  simulationResult: {
    estimatedFare: number;
    minFare: number;
    maxFare: number;
    breakdown: {
      baseFare: number;
      distanceFare: number;
      trafficDelayMins: number;
      trafficDelayFare: number;
      tierBreakdown: Array<{ tier: string; km: number; ratePerKm: number; subtotal: number }>;
      legalReference: string;
    };
  };
}

export default function DltPricingEngine() {
  const [dlt, setDlt] = useState<DltAuditResponse | null>(null);
  const [simDistance, setSimDistance] = useState(12.5);
  const [simDuration, setSimDuration] = useState(32);
  const [simLarge, setSimLarge] = useState(false);
  const [simLoading, setSimLoading] = useState(false);

  // MOTO Flat-Fee & Referral Policy
  const [baseFarePoints, setBaseFarePoints] = useState(2);
  const [overdraftLimit, setOverdraftLimit] = useState(5);
  const [referralPoints, setReferralPoints] = useState(50);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const runSimulation = useCallback(async (dist: number, dur: number, isLarge: boolean) => {
    setSimLoading(true);
    try {
      const res = await adminFetch<DltAuditResponse>(
        `/api/v1/admin/pricing/dlt-meter?distanceKm=${dist}&durationMins=${dur}&isLargeVehicle=${isLarge}`,
      );
      setDlt(res);
    } catch (e: any) {
      setError(e?.message || 'ไม่สามารถคำนวณมิเตอร์ DLT ได้');
    } finally {
      setSimLoading(false);
    }
  }, []);

  const loadPolicies = useCallback(async () => {
    try {
      const [pricing, referral] = await Promise.all([
        adminFetch<{ baseFarePoints: number; emergencyOverdraftLimit: number }>('/api/v1/admin/config/pricing'),
        adminFetch<{ referralPoints: number }>('/api/v1/admin/config/referral'),
      ]);
      if (pricing?.baseFarePoints !== undefined) setBaseFarePoints(pricing.baseFarePoints);
      if (pricing?.emergencyOverdraftLimit !== undefined) setOverdraftLimit(pricing.emergencyOverdraftLimit);
      if (referral?.referralPoints !== undefined) setReferralPoints(referral.referralPoints);
    } catch {}
  }, []);

  useEffect(() => {
    runSimulation(12.5, 32, false);
    loadPolicies();
  }, [runSimulation, loadPolicies]);

  const handleSavePolicies = async () => {
    setSavingPolicy(true);
    setError(null);
    try {
      await Promise.all([
        adminFetch('/api/v1/admin/config/pricing', {
          method: 'POST',
          body: JSON.stringify({ baseFarePoints, emergencyOverdraftLimit: overdraftLimit }),
        }),
        adminFetch('/api/v1/admin/config/referral', {
          method: 'POST',
          body: JSON.stringify({ points: referralPoints }),
        }),
      ]);
      setToast('บันทึกนโยบายค่าบริการวิน (GP 0%) และแต้มแนะนำเพื่อนลงฐานข้อมูลสำเร็จ');
      setTimeout(() => setToast(null), 4000);
    } catch (e: any) {
      setError(e?.message || 'บันทึกนโยบายไม่สำเร็จ');
    } finally {
      setSavingPolicy(false);
    }
  };

  return (
    <div className="p-6 space-y-6">
      {error && (
        <div className="p-3.5 rounded-2xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs font-bold flex items-center gap-2">
          <AlertCircle className="w-4 h-4" />
          {error}
        </div>
      )}
      {toast && (
        <div className="p-3.5 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-bold flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4" />
          {toast}
        </div>
      )}

      {/* SECTION 1: Official DLT 6-Tier Statutory Taxi Meter + Live Simulator */}
      <div className="grid grid-cols-1 xl:grid-cols-5 gap-6">
        {/* Statutory Rate Table (3 cols) */}
        <div className="xl:col-span-3 admin-glass rounded-3xl p-6 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-base font-black text-white flex items-center gap-2">
                <Scale className="w-5 h-5 text-amber-400" />
                ตารางอัตรามิเตอร์แท็กซี่ตามกฎหมาย (กรมการขนส่งทางบก)
              </h3>
              <p className="text-xs text-slate-400 mt-1">
                {dlt?.regulation || 'กฎกระทรวงคมนาคม พ.ศ. 2565 (มีผลบังคับใช้ 13 ม.ค. 2566)'}
              </p>
            </div>
            <span className="px-3 py-1 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/20 text-[10px] font-black whitespace-nowrap">
              DLT Statutory 100%
            </span>
          </div>

          <div className="overflow-x-auto rounded-2xl border border-white/10 bg-slate-950/70">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-900 text-slate-400 border-b border-white/10">
                <tr>
                  <th className="py-3 px-4">ช่วงระยะทาง</th>
                  <th className="py-3 px-4">อัตราปกติ (≤ 2000cc)</th>
                  <th className="py-3 px-4">หมายเหตุ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {(dlt?.tiers || []).map((t) => (
                  <tr key={t.range} className="hover:bg-white/[0.02]">
                    <td className="py-2.5 px-4 font-bold text-white">{t.range}</td>
                    <td className="py-2.5 px-4 font-mono font-black text-amber-300">
                      {t.largeRatePerKm
                        ? `฿${t.ratePerKm.toFixed(2)} (รถใหญ่ ฿${t.largeRatePerKm.toFixed(2)})`
                        : `฿${t.ratePerKm.toFixed(2)} / กม.`}
                    </td>
                    <td className="py-2.5 px-4 text-slate-400">{t.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div className="p-3.5 rounded-2xl bg-amber-400/5 border border-amber-400/20">
              <div className="text-[10px] font-black text-amber-300 uppercase">อัตรารถติด (Traffic Delay)</div>
              <div className="text-white font-bold mt-1">{dlt?.trafficDelayCondition || 'ความเร็ว < 6 กม./ชม. = 3.00 บาท/นาที'}</div>
            </div>
            <div className="p-3.5 rounded-2xl bg-emerald-500/5 border border-emerald-500/20">
              <div className="text-[10px] font-black text-emerald-400 uppercase">เกณฑ์การปัดเศษกฎหมาย</div>
              <div className="text-white font-bold mt-1">{dlt?.statutoryRoundingRule || 'เศษ ≤ 0.50 ปัดลง / > 0.50 ปัดขึ้นเป็นจำนวนเต็ม'}</div>
            </div>
          </div>
        </div>

        {/* Interactive Live Meter Simulator (2 cols) */}
        <div className="xl:col-span-2 admin-glass rounded-3xl p-6 space-y-4">
          <div>
            <h3 className="text-base font-black text-white flex items-center gap-2">
              <Calculator className="w-5 h-5 text-emerald-400" />
              เครื่องมือตรวจสอบการคำนวณสด (Live Audit)
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              ทดสอบคำนวณตรงจาก FareEstimationService บนเซิร์ฟเวอร์จริง
            </p>
          </div>

          <div className="grid grid-cols-2 gap-3 text-xs">
            <div>
              <label className="text-slate-400 font-bold block mb-1">ระยะทาง (กม.)</label>
              <input
                type="number"
                step="0.5"
                min={0.5}
                value={simDistance}
                onChange={(e) => setSimDistance(parseFloat(e.target.value) || 1)}
                className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white font-mono font-bold"
              />
            </div>
            <div>
              <label className="text-slate-400 font-bold block mb-1">เวลารวม (นาที)</label>
              <input
                type="number"
                min={1}
                value={simDuration}
                onChange={(e) => setSimDuration(parseInt(e.target.value, 10) || 5)}
                className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white font-mono font-bold"
              />
            </div>
          </div>

          <label className="flex items-center gap-2.5 p-3 rounded-xl bg-slate-950/70 border border-white/5 cursor-pointer text-xs">
            <input
              type="checkbox"
              checked={simLarge}
              onChange={(e) => setSimLarge(e.target.checked)}
              className="w-4 h-4 rounded text-emerald-500"
            />
            <span className="text-slate-300 font-bold">รถแท็กซี่ขนาดใหญ่ / 7 ที่นั่ง (เริ่มต้น 40 บาท)</span>
          </label>

          <button
            onClick={() => runSimulation(simDistance, simDuration, simLarge)}
            disabled={simLoading}
            className="w-full py-2.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-black text-xs flex items-center justify-center gap-2"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${simLoading ? 'animate-spin' : ''}`} />
            <span>คำนวณตรวจสอบจาก Engine จริง</span>
          </button>

          {dlt?.simulationResult && (
            <div className="p-4 rounded-2xl bg-slate-950 border border-emerald-500/25 space-y-3">
              <div className="flex items-end justify-between">
                <div>
                  <div className="text-[10px] font-bold text-slate-500 uppercase">ค่าโดยสารประมาณการกลาง</div>
                  <div className="text-3xl font-black text-emerald-400 font-mono">
                    ฿{dlt.simulationResult.estimatedFare}
                  </div>
                </div>
                <div className="text-right text-xs">
                  <div className="text-slate-500">ช่วงราคา (รถโล่ง – รถติด)</div>
                  <div className="font-mono font-black text-white">
                    ฿{dlt.simulationResult.minFare} – ฿{dlt.simulationResult.maxFare}
                  </div>
                </div>
              </div>

              <div className="pt-2.5 border-t border-white/10 space-y-1 text-[11px] font-mono text-slate-300">
                <div className="flex justify-between">
                  <span className="text-slate-500">เริ่มต้น (1 กม. แรก):</span>
                  <span>฿{dlt.simulationResult.breakdown.baseFare.toFixed(2)}</span>
                </div>
                {dlt.simulationResult.breakdown.tierBreakdown.map((tb) => (
                  <div key={tb.tier} className="flex justify-between">
                    <span className="text-slate-500">{tb.tier} ({tb.km.toFixed(1)} กม. × {tb.ratePerKm}):</span>
                    <span>฿{tb.subtotal.toFixed(2)}</span>
                  </div>
                ))}
                <div className="flex justify-between">
                  <span className="text-slate-500">รถติดโดยประมาณ ({dlt.simulationResult.breakdown.trafficDelayMins} นาที × 3฿):</span>
                  <span>฿{dlt.simulationResult.breakdown.trafficDelayFare.toFixed(2)}</span>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* SECTION 2: MOTO 0% GP Flat-Fee & Referral Points Policy */}
      <div className="admin-glass rounded-3xl p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-black text-white flex items-center gap-2">
              <SlidersHorizontal className="w-5 h-5 text-emerald-400" />
              นโยบายค่าบริการวินมอเตอร์ไซค์ (0% GP) และแต้มแนะนำเพื่อน
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              คนขับรับค่าโดยสาร 100% เต็ม ไม่มีหักเปอร์เซ็นต์ GP — ระบบหักเฉพาะค่าบำรุงเหมาจ่ายต่อเที่ยว
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-[11px] font-bold text-emerald-400">
            <ShieldCheck className="w-3.5 h-3.5" /> 0% Driver Commission Guarantee
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="p-4 rounded-2xl bg-slate-950/70 border border-white/5 space-y-2">
            <label className="text-xs font-bold text-slate-300 block">ค่าบริการระบบต่อเที่ยว (แต้ม/บาท)</label>
            <input
              type="number"
              min={0}
              max={20}
              value={baseFarePoints}
              onChange={(e) => setBaseFarePoints(Math.max(0, parseInt(e.target.value, 10) || 0))}
              className="w-full bg-slate-900 border border-white/10 rounded-xl px-4 py-2.5 text-xl font-black font-mono text-emerald-400"
            />
            <p className="text-[11px] text-slate-500">ค่ามาตรฐาน: 2 แต้ม (2 บาท) / เที่ยว</p>
          </div>

          <div className="p-4 rounded-2xl bg-slate-950/70 border border-white/5 space-y-2">
            <label className="text-xs font-bold text-slate-300 block">วงเงินติดลบฉุกเฉินสูงสุด (Overdraft)</label>
            <input
              type="number"
              min={0}
              max={50}
              value={overdraftLimit}
              onChange={(e) => setOverdraftLimit(Math.max(0, parseInt(e.target.value, 10) || 0))}
              className="w-full bg-slate-900 border border-white/10 rounded-xl px-4 py-2.5 text-xl font-black font-mono text-amber-400"
            />
            <p className="text-[11px] text-slate-500">อนุญาตให้ผู้โดยสารเรียกฉุกเฉินก่อนเติมแต้ม</p>
          </div>

          <div className="p-4 rounded-2xl bg-slate-950/70 border border-white/5 space-y-2">
            <label className="text-xs font-bold text-slate-300 flex items-center gap-1.5">
              <Users className="w-3.5 h-3.5 text-sky-400" /> แต้มชวนเพื่อน (Referral Reward)
            </label>
            <input
              type="number"
              min={0}
              max={500}
              value={referralPoints}
              onChange={(e) => setReferralPoints(Math.max(0, parseInt(e.target.value, 10) || 0))}
              className="w-full bg-slate-900 border border-white/10 rounded-xl px-4 py-2.5 text-xl font-black font-mono text-sky-400"
            />
            <p className="text-[11px] text-slate-500">โอนแต้มทันทีเมื่อเพื่อนสำเร็จเที่ยวแรก</p>
          </div>
        </div>

        <div className="flex justify-end">
          <button
            onClick={handleSavePolicies}
            disabled={savingPolicy}
            className="px-6 py-3 rounded-2xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-black text-xs shadow-lg shadow-emerald-500/20"
          >
            {savingPolicy ? 'กำลังบันทึก...' : 'บันทึกนโยบายราคาและแต้มทั้งหมด'}
          </button>
        </div>
      </div>
    </div>
  );
}
