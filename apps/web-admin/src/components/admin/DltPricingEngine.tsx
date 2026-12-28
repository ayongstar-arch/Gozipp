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
import { usePassCatalog } from '@/lib/passMode';
import PassOverviewPanel from './PassOverviewPanel';
import ServicePricingManager from './ServicePricingManager';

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

  // Dual-Mobility GP 0% Policy (Both MOTO and TAXI drivers receive 100% fare)
  const [motoFeePoints, setMotoFeePoints] = useState(2);
  const [taxiFeePoints, setTaxiFeePoints] = useState(5);
  const [overdraftLimit, setOverdraftLimit] = useState(5);
  const passOn = usePassCatalog().enabled;
  const [referralPoints, setReferralPoints] = useState(50);
  const [referralDays, setReferralDays] = useState<number | null>(null);
  const [motoBase2KmThb, setMotoBase2KmThb] = useState(25);
  const [motoKm2To5RateThb, setMotoKm2To5RateThb] = useState(5);
  const [motoOver5KmRateThb, setMotoOver5KmRateThb] = useState(10);
  const [surgeMultiplier, setSurgeMultiplier] = useState(1.0);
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
        adminFetch<any>('/api/v1/admin/config/pricing'),
        adminFetch<{ referralPoints: number; referralDays?: number }>('/api/v1/admin/config/referral'),
      ]);
      if (pricing?.motoFeePoints !== undefined) setMotoFeePoints(pricing.motoFeePoints);
      else if (pricing?.baseFarePoints !== undefined) setMotoFeePoints(pricing.baseFarePoints);
      if (pricing?.taxiFeePoints !== undefined) setTaxiFeePoints(pricing.taxiFeePoints);
      if (pricing?.emergencyOverdraftLimit !== undefined) setOverdraftLimit(pricing.emergencyOverdraftLimit);
      if (pricing?.motoBase2KmThb !== undefined) setMotoBase2KmThb(pricing.motoBase2KmThb);
      if (pricing?.motoKm2To5RateThb !== undefined) setMotoKm2To5RateThb(pricing.motoKm2To5RateThb);
      if (pricing?.motoOver5KmRateThb !== undefined) setMotoOver5KmRateThb(pricing.motoOver5KmRateThb);
      if (pricing?.surgeMultiplier !== undefined) setSurgeMultiplier(pricing.surgeMultiplier);
      if (referral?.referralPoints !== undefined) setReferralPoints(referral.referralPoints);
      if (referral?.referralDays !== undefined) setReferralDays(referral.referralDays);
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
          body: JSON.stringify({
            ...(passOn ? {} : { emergencyOverdraftLimit: overdraftLimit }),
            motoBase2KmThb,
            motoKm2To5RateThb,
            motoOver5KmRateThb,
            surgeMultiplier,
          }),
        }),
        ...(passOn && referralDays === null
          ? []
          : [
              adminFetch('/api/v1/admin/config/referral', {
                method: 'POST',
                body: JSON.stringify(passOn ? { days: referralDays } : { points: referralPoints }),
              }),
            ]),
      ]);
      setToast('บันทึกนโยบาย GP 0% (วิน + แท็กซี่รับเต็ม 100%) และเรทราคาลงฐานข้อมูลสำเร็จ');
      setTimeout(() => setToast(null), 4000);
    } catch (e: any) {
      setError(e?.message || 'บันทึกนโยบายไม่สำเร็จ');
    } finally {
      setSavingPolicy(false);
    }
  };

  return (
    <div className="p-4 sm:p-6 space-y-4 sm:space-y-6">
      {passOn ? <PassOverviewPanel /> : <ServicePricingManager />}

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

      {/* SECTION 2: Dual-Mobility GP 0% Policy (MOTO + TAXI 100% Driver Fare) & DLT Moto Rates */}
      <div className="admin-glass rounded-3xl p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-black text-white flex items-center gap-2">
              <SlidersHorizontal className="w-5 h-5 text-emerald-400" />
              นโยบาย GP 0% (วินมอเตอร์ไซค์ & แท็กซี่รับเต็ม 100%) และค่าธรรมเนียมแต้มระบบ
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              คนขับทั้งวินมอเตอร์ไซค์และรถแท็กซี่รับค่าโดยสารจากผู้โดยสารเต็ม 100% — ระบบหักเฉพาะแต้มค่าธรรมเนียมจากกระเป๋าผู้โดยสารตามที่ตั้งค่าด้านล่าง
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-[11px] font-bold text-emerald-400">
            <ShieldCheck className="w-3.5 h-3.5" /> GP 0% ทั้ง MOTO & TAXI (100% Driver Fare)
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
          <div className="p-4 rounded-2xl bg-slate-950/70 border border-emerald-500/20 space-y-2">
            <label className="text-xs font-bold text-emerald-300 block">🛵 ค่าบริการระบบ: วินมอเตอร์ไซค์ (Points ปัจจุบัน)</label>
            <input
              type="number"
              readOnly
              value={motoFeePoints}
              className="w-full bg-slate-900/60 border border-white/10 rounded-xl px-4 py-2.5 text-xl font-black font-mono text-emerald-400 cursor-not-allowed"
            />
            <p className="text-[11px] text-slate-500">ปรับแก้ได้ด้านบนผ่าน Pricing R1.0 + Maker–Checker เท่านั้น</p>
          </div>

          <div className="p-4 rounded-2xl bg-slate-950/70 border border-amber-400/20 space-y-2">
            <label className="text-xs font-bold text-amber-300 block">🚕 ค่าบริการระบบ: รถแท็กซี่ (Points ปัจจุบัน)</label>
            <input
              type="number"
              readOnly
              value={taxiFeePoints}
              className="w-full bg-slate-900/60 border border-white/10 rounded-xl px-4 py-2.5 text-xl font-black font-mono text-amber-300 cursor-not-allowed"
            />
            <p className="text-[11px] text-slate-500">ปรับแก้ได้ด้านบนผ่าน Pricing R1.0 + Maker–Checker เท่านั้น</p>
          </div>

          <div className="p-4 rounded-2xl bg-slate-950/70 border border-white/5 space-y-2">
            <label className="text-xs font-bold text-slate-300 block">วงเงินติดลบฉุกเฉินสูงสุด (Overdraft)</label>
            <input
              type="number"
              min={0}
              max={500}
              value={overdraftLimit}
              onChange={(e) => setOverdraftLimit(Math.max(0, parseInt(e.target.value, 10) || 0))}
              className="w-full bg-slate-900 border border-white/10 rounded-xl px-4 py-2.5 text-xl font-black font-mono text-amber-400"
            />
            <p className="text-[11px] text-slate-500">อนุญาตให้ผู้โดยสารเรียกฉุกเฉินก่อนเติมแต้ม</p>
          </div>

          <div className="p-4 rounded-2xl bg-slate-950/70 border border-white/5 space-y-2">
            <label className="text-xs font-bold text-slate-300 flex items-center gap-1.5">
              <Users className="w-3.5 h-3.5 text-sky-400" />
              {passOn ? 'รางวัลชวนเพื่อน (วันใช้งาน)' : 'แต้มชวนเพื่อน (Referral Reward)'}
            </label>
            <input
              type="number"
              min={0}
              max={passOn ? 90 : 500}
              value={passOn ? (referralDays ?? '') : referralPoints}
              onChange={(e) => {
                const value = Math.max(0, parseInt(e.target.value, 10) || 0);
                if (passOn) setReferralDays(Math.min(90, value));
                else setReferralPoints(value);
              }}
              className="w-full bg-slate-900 border border-white/10 rounded-xl px-4 py-2.5 text-xl font-black font-mono text-sky-400"
            />
            <p className="text-[11px] text-slate-400">
              {passOn ? 'ผู้แนะนำได้วันเพิ่มทันทีเมื่อเพื่อนสมัครสำเร็จ' : 'โอนแต้มทันทีเมื่อเพื่อนสำเร็จเที่ยวแรก'}
            </p>
          </div>
        </div>

        {/* DLT Motorcycle Statutory Guidance Rates */}
        <div className="pt-4 border-t border-white/10 space-y-3">
          <div className="text-xs font-black text-white">
            เกณฑ์ค่าโดยสารแนะนำสำหรับวินมอเตอร์ไซค์ตามประกาศ ขบ. (ใช้แสดงราคาประเมินให้ผู้โดยสารและคนขับ)
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <div className="p-3.5 rounded-2xl bg-slate-950/60 border border-white/5 space-y-1">
              <label className="text-slate-400 font-bold block">2 กม. แรกไม่เกิน (บาท)</label>
              <input
                type="number"
                min={10}
                max={100}
                value={motoBase2KmThb}
                onChange={(e) => setMotoBase2KmThb(parseInt(e.target.value, 10) || 25)}
                className="w-full bg-slate-900 border border-white/10 rounded-xl px-3 py-2 font-mono font-black text-white"
              />
            </div>
            <div className="p-3.5 rounded-2xl bg-slate-950/60 border border-white/5 space-y-1">
              <label className="text-slate-400 font-bold block">กม. ที่ 2.1 – 5.0 (บาท/กม.)</label>
              <input
                type="number"
                min={2}
                max={50}
                value={motoKm2To5RateThb}
                onChange={(e) => setMotoKm2To5RateThb(parseInt(e.target.value, 10) || 5)}
                className="w-full bg-slate-900 border border-white/10 rounded-xl px-3 py-2 font-mono font-black text-white"
              />
            </div>
            <div className="p-3.5 rounded-2xl bg-slate-950/60 border border-white/5 space-y-1">
              <label className="text-slate-400 font-bold block">เกิน 5 กม. ขึ้นไป (บาท/กม.)</label>
              <input
                type="number"
                min={5}
                max={100}
                value={motoOver5KmRateThb}
                onChange={(e) => setMotoOver5KmRateThb(parseInt(e.target.value, 10) || 10)}
                className="w-full bg-slate-900 border border-white/10 rounded-xl px-3 py-2 font-mono font-black text-white"
              />
            </div>
            <div className="p-3.5 rounded-2xl bg-slate-950/60 border border-white/5 space-y-1">
              <label className="text-slate-400 font-bold block">ตัวคูณช่วงฝนตก/เร่งด่วน (1.0–1.5x)</label>
              <input
                type="number"
                step="0.05"
                min={1.0}
                max={1.5}
                value={surgeMultiplier}
                onChange={(e) => setSurgeMultiplier(Math.max(1, Math.min(1.5, parseFloat(e.target.value) || 1)))}
                className="w-full bg-slate-900 border border-white/10 rounded-xl px-3 py-2 font-mono font-black text-amber-300"
              />
            </div>
          </div>
        </div>

        <div className="flex justify-end">
          <button
            onClick={handleSavePolicies}
            disabled={savingPolicy}
            className="px-6 py-3 rounded-2xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-black text-xs shadow-lg shadow-emerald-500/20"
          >
            {savingPolicy ? 'กำลังบันทึก...' : 'บันทึกนโยบาย GP 0% และเรทราคาทั้งหมด'}
          </button>
        </div>
      </div>
    </div>
  );
}
