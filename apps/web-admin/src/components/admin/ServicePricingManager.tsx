'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  Bike,
  Car,
  Building2,
  ShieldCheck,
  Clock,
  CheckCircle2,
  XCircle,
  AlertCircle,
  CalendarRange,
  History,
  Play,
  Lock,
} from 'lucide-react';
import { adminFetch } from '@/lib/adminApi';
import { useAdminStore } from '@/stores/adminStore';

type EditableScope = 'MOTO_PRICING' | 'TAXI_PRICING';

interface PricingPolicyVersion {
  id: string;
  policy_scope: string;
  version_no: number;
  fee_points_per_trip: number;
  point_unit_label: string;
  charge_trigger: string;
  status: string;
  fee_collection_enabled?: boolean;
  driver_commission_pct?: number;
}

interface PricingScheduleItem {
  id?: string;
  phase_order?: number;
  phase_name?: string;
  fee_points_per_trip: number;
  driver_commission_pct?: number;
  starts_at?: string;
  ends_at?: string | null;
  status?: string;
}

interface PricingVersionBundle {
  policies: PricingPolicyVersion[];
  schedules: PricingScheduleItem[];
}

interface PricingApprovalSnapshot {
  fee_points_per_trip?: number;
  charge_trigger?: string;
  schedules?: PricingScheduleItem[];
}

interface PricingApprovalItem {
  id: string;
  policy_scope: string;
  change_type: string;
  decision: 'PENDING' | 'APPROVED' | 'REJECTED';
  request_reason: string;
  requested_by: string;
  requested_role?: string;
  before_snapshot?: PricingApprovalSnapshot | null;
  after_snapshot?: PricingApprovalSnapshot | null;
}

interface PricingSimulationResult {
  policyScope: string;
  versionNo: number;
  netFeePoints: number;
  chargeTrigger: string;
  appliedReason: string;
}

interface ZoneOption {
  id: string;
  name: string;
}

const PRICING_API = {
  overview: '/api/v1/admin/pricing/overview',
  approvals: '/api/v1/admin/pricing/approvals',
  simulate: '/api/v1/admin/pricing/simulate',
  zones: '/api/v1/admin/zones',
  versions: (scope: EditableScope) => `/api/v1/admin/pricing/${scope}/versions`,
  drafts: (scope: EditableScope) => `/api/v1/admin/pricing/${scope}/drafts`,
  submitDraft: (draftId: string) => `/api/v1/admin/pricing/drafts/${draftId}/submit`,
  schedules: (scope: EditableScope) => `/api/v1/admin/pricing/${scope}/schedules`,
  decideApproval: (approvalId: string) => `/api/v1/admin/pricing/approvals/${approvalId}/decide`,
} as const;

const toLocalDateTimeInput = (d: Date): string =>
  new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

interface EffectivePricing {
  policyId: string | null;
  policyScope: string;
  versionNo: number;
  serviceZoneId: string | null;
  readOnly: boolean;
  feeCollectionEnabled: boolean;
  baseFeePoints: number;
  effectiveFeePoints: number;
  pointUnitLabel: string;
  driverCommissionPct: number;
  promoFreeApplied: boolean;
  chargeTrigger: string;
  cancelRefundRule: string;
  appliedSchedulePhase: string | null;
  appliedReason: string;
  fundingModel?: string;
  summary?: string;
}

interface PricingOverview {
  moto: EffectivePricing;
  taxi: EffectivePricing;
  public: EffectivePricing;
  activePolicies: { moto: PricingPolicyVersion | null; taxi: PricingPolicyVersion | null };
  pendingApprovalsCount: number;
  upcomingSchedules: PricingScheduleItem[];
}

interface DraftFormState {
  serviceZoneId: string;
  feeCollectionEnabled: boolean;
  feePointsPerTrip: number;
  pointUnitLabel: string;
  driverCommissionPct: number;
  promoFreeEnabled: boolean;
  promoStartsAt: string;
  promoEndsAt: string;
  chargeTrigger: 'ON_DRIVER_ACCEPT' | 'ON_TRIP_COMPLETED' | 'HOLD_ON_ACCEPT_SETTLE_ON_COMPLETE';
  cancelRefundRule: 'NO_DEDUCTION' | 'REFUND_BEFORE_ARRIVAL' | 'ALWAYS_REFUND';
  effectiveFrom: string;
  changeSummary: string;
  requestReason: string;
}

const DEFAULT_FORM = (scope: EditableScope): DraftFormState => ({
  serviceZoneId: '',
  feeCollectionEnabled: true,
  feePointsPerTrip: scope === 'MOTO_PRICING' ? 2 : 5,
  pointUnitLabel: 'Points',
  driverCommissionPct: 0,
  promoFreeEnabled: false,
  promoStartsAt: '',
  promoEndsAt: '',
  chargeTrigger: 'ON_DRIVER_ACCEPT',
  cancelRefundRule: 'REFUND_BEFORE_ARRIVAL',
  effectiveFrom: '',
  changeSummary: '',
  requestReason: '',
});

export default function ServicePricingManager() {
  const adminUser = useAdminStore((s) => s.adminUser);
  const currentRole = useAdminStore((s) => s.currentRole);
  const [subTab, setSubTab] = useState<'MOTO' | 'TAXI' | 'ROADMAP' | 'APPROVALS'>('MOTO');
  const [overview, setOverview] = useState<PricingOverview | null>(null);
  const [zones, setZones] = useState<ZoneOption[]>([]);
  const [motoVersions, setMotoVersions] = useState<PricingVersionBundle>({ policies: [], schedules: [] });
  const [taxiVersions, setTaxiVersions] = useState<PricingVersionBundle>({ policies: [], schedules: [] });
  const [approvals, setApprovals] = useState<PricingApprovalItem[]>([]);

  const [motoForm, setMotoForm] = useState<DraftFormState>(() => DEFAULT_FORM('MOTO_PRICING'));
  const [taxiForm, setTaxiForm] = useState<DraftFormState>(() => DEFAULT_FORM('TAXI_PRICING'));

  // Phased roadmap builder
  const [roadmapScope, setRoadmapScope] = useState<EditableScope>('TAXI_PRICING');
  const [roadmapZoneId, setRoadmapZoneId] = useState('');
  const [roadmapReason, setRoadmapReason] = useState('แผนกำหนดค่าบริการ TAXI แบบขั้นบันได (Month 1-3 Free -> 3 -> 5 Points)');
  const [phases, setPhases] = useState<Array<{ phaseOrder: number; phaseName: string; feePointsPerTrip: number; driverCommissionPct: number; startsAt: string; endsAt: string }>>(() => {
    const now = new Date();
    const d0 = toLocalDateTimeInput(now);
    const d3 = toLocalDateTimeInput(new Date(now.getTime() + 90 * 86400_000));
    const d6 = toLocalDateTimeInput(new Date(now.getTime() + 180 * 86400_000));
    return [
      { phaseOrder: 1, phaseName: 'เดือน 1–3: ช่วงโปรโมชั่นเปิดตัวฟรี', feePointsPerTrip: 0, driverCommissionPct: 0, startsAt: d0, endsAt: d3 },
      { phaseOrder: 2, phaseName: 'เดือน 4–6: อัตราเริ่มต้น', feePointsPerTrip: 3, driverCommissionPct: 0, startsAt: d3, endsAt: d6 },
      { phaseOrder: 3, phaseName: 'เดือน 7 เป็นต้นไป: อัตราปกติ', feePointsPerTrip: 5, driverCommissionPct: 0, startsAt: d6, endsAt: '' },
    ];
  });

  // Approval notes & future date simulator
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});
  const [simService, setSimService] = useState<'MOTO' | 'TAXI' | 'PUBLIC'>('TAXI');
  const [simAt, setSimAt] = useState('');
  const [simZoneId, setSimZoneId] = useState('');
  const [simOutput, setSimOutput] = useState<PricingSimulationResult | null>(null);

  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [ov, mv, tv, ap, zList] = await Promise.all([
        adminFetch<PricingOverview>(PRICING_API.overview),
        adminFetch<PricingVersionBundle>(PRICING_API.versions('MOTO_PRICING')),
        adminFetch<PricingVersionBundle>(PRICING_API.versions('TAXI_PRICING')),
        adminFetch<PricingApprovalItem[]>(PRICING_API.approvals),
        adminFetch<{ zones?: ZoneOption[] } | ZoneOption[]>(PRICING_API.zones).catch(() => ({ zones: [] })),
      ]);
      setError(null);
      setOverview(ov);
      setMotoVersions(mv);
      setTaxiVersions(tv);
      setApprovals(Array.isArray(ap) ? ap : []);
      setZones(Array.isArray(zList) ? zList : Array.isArray(zList?.zones) ? zList.zones : []);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'ไม่สามารถโหลดข้อมูล Pricing & Revenue Management ได้');
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const submitPolicyDraft = async (scope: EditableScope, form: DraftFormState) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const draft = await adminFetch<{ id: string; version_no: number }>(
        PRICING_API.drafts(scope),
        {
          method: 'POST',
          body: JSON.stringify({
            serviceZoneId: form.serviceZoneId || undefined,
            feeCollectionEnabled: form.feeCollectionEnabled,
            feePointsPerTrip: Number(form.feePointsPerTrip),
            pointUnitLabel: form.pointUnitLabel || 'Points',
            driverCommissionPct: Number(form.driverCommissionPct || 0),
            promoFreeEnabled: form.promoFreeEnabled,
            ...(form.promoFreeEnabled && form.promoStartsAt ? { promoStartsAt: new Date(form.promoStartsAt).toISOString() } : {}),
            ...(form.promoFreeEnabled && form.promoEndsAt ? { promoEndsAt: new Date(form.promoEndsAt).toISOString() } : {}),
            chargeTrigger: form.chargeTrigger,
            cancelRefundRule: form.cancelRefundRule,
            ...(form.effectiveFrom ? { effectiveFrom: new Date(form.effectiveFrom).toISOString() } : {}),
            changeSummary: form.changeSummary || `${scope} update`,
          }),
        },
      );
      await adminFetch(PRICING_API.submitDraft(draft.id), {
        method: 'POST',
        body: JSON.stringify({
          requestReason: form.requestReason.trim() || `ขอปรับนโยบายราคา ${scope} เวอร์ชัน ${draft.version_no}`,
        }),
      });
      setNotice(`ส่งคำขอเปลี่ยนนโยบาย ${scope} เวอร์ชัน v${draft.version_no} เข้าคิวรออนุมัติแล้ว`);
      await loadAll();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'ส่งคำขอเปลี่ยนนโยบายราคาไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const submitRoadmap = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await adminFetch(PRICING_API.schedules(roadmapScope), {
        method: 'POST',
        body: JSON.stringify({
          serviceZoneId: roadmapZoneId || undefined,
          requestReason: roadmapReason.trim() || `แผนราคาขั้นบันไดสำหรับ ${roadmapScope}`,
          phases: phases.map((ph) => ({
            phaseOrder: Number(ph.phaseOrder),
            phaseName: ph.phaseName,
            feePointsPerTrip: Number(ph.feePointsPerTrip),
            driverCommissionPct: Number(ph.driverCommissionPct || 0),
            startsAt: new Date(ph.startsAt).toISOString(),
            ...(ph.endsAt ? { endsAt: new Date(ph.endsAt).toISOString() } : {}),
          })),
        }),
      });
      setNotice(`ส่งแผนราคาขั้นบันได (${roadmapScope}) เข้าคิวรออนุมัติเรียบร้อยแล้ว`);
      await loadAll();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'สร้างแผนราคาขั้นบันไดไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const handleDecide = async (approvalId: string, decision: 'APPROVED' | 'REJECTED') => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const note = (reviewNotes[approvalId] || '').trim() || `${decision} via Pricing R1.0 Control Center`;
      await adminFetch(PRICING_API.decideApproval(approvalId), {
        method: 'POST',
        body: JSON.stringify({ decision, reviewNote: note }),
      });
      setNotice(`ดำเนินการ ${decision} คำขออนุมัติราคาแล้ว`);
      await loadAll();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'อนุมัติ/ปฏิเสธคำขอไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const runFutureSimulate = async () => {
    setError(null);
    try {
      const res = await adminFetch<PricingSimulationResult>(PRICING_API.simulate, {
        method: 'POST',
        body: JSON.stringify({
          serviceType: simService,
          ...(simZoneId ? { serviceZoneId: simZoneId } : {}),
          ...(simAt ? { at: new Date(simAt).toISOString() } : {}),
        }),
      });
      setSimOutput(res);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'จำลองคำนวณไม่สำเร็จ');
    }
  };

  const renderPolicyEditor = (
    scope: EditableScope,
    title: string,
    form: DraftFormState,
    setForm: React.Dispatch<React.SetStateAction<DraftFormState>>,
  ) => (
    <div className="admin-glass rounded-3xl p-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-base font-black text-white">{title}</h3>
          <p className="text-xs text-slate-400">
            การแก้ไขจะสร้างเวอร์ชันใหม่และเข้าสู่ Approval Workflow โดยไม่กระทบอีกบริการหรือทริปที่กำลังเดินทาง
          </p>
        </div>
        <span className="px-3 py-1 rounded-full bg-white/5 border border-white/10 text-[11px] font-bold text-slate-300">
          Scope: {scope}
        </span>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
        <div className="p-3.5 rounded-2xl bg-slate-950/70 border border-white/10 space-y-1.5">
          <label className="text-slate-400 font-bold block">สถานะเก็บค่าบริการ</label>
          <label className="flex items-center gap-2 text-white font-bold cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={form.feeCollectionEnabled}
              onChange={(e) => setForm({ ...form, feeCollectionEnabled: e.target.checked })}
              className="w-4 h-4 rounded"
            />
            {form.feeCollectionEnabled ? 'เปิดเก็บค่าบริการจริง' : 'ปิดเก็บค่าบริการ (0 Points)'}
          </label>
        </div>

        <div className="p-3.5 rounded-2xl bg-slate-950/70 border border-white/10 space-y-1.5">
          <label className="text-slate-400 font-bold block">ค่าบริการต่อเที่ยว ({form.pointUnitLabel})</label>
          <input
            type="number"
            min={0}
            max={500}
            value={form.feePointsPerTrip}
            onChange={(e) => setForm({ ...form, feePointsPerTrip: Math.max(0, Number(e.target.value) || 0) })}
            className="w-full bg-slate-900 border border-white/10 rounded-xl px-3 py-2 text-base font-black font-mono text-emerald-400"
          />
        </div>

        <div className="p-3.5 rounded-2xl bg-slate-950/70 border border-white/10 space-y-1.5">
          <label className="text-slate-400 font-bold block">ค่าคอมมิชชันคนขับ GP (%)</label>
          <input
            type="number"
            min={0}
            max={30}
            step="0.5"
            value={form.driverCommissionPct}
            onChange={(e) => setForm({ ...form, driverCommissionPct: Math.max(0, Math.min(30, Number(e.target.value) || 0)) })}
            className="w-full bg-slate-900 border border-white/10 rounded-xl px-3 py-2 text-base font-black font-mono text-amber-300"
          />
        </div>

        <div className="p-3.5 rounded-2xl bg-slate-950/70 border border-white/10 space-y-1.5">
          <label className="text-slate-400 font-bold block">เงื่อนไขจังหวะการหักแต้ม</label>
          <select
            value={form.chargeTrigger}
            onChange={(e) => setForm({ ...form, chargeTrigger: e.target.value as DraftFormState['chargeTrigger'] })}
            className="w-full bg-slate-900 border border-white/10 rounded-xl px-3 py-2 text-white font-bold"
          >
            <option value="ON_DRIVER_ACCEPT">หักทันทีเมื่อคนขับรับงาน (ON_DRIVER_ACCEPT)</option>
            <option value="ON_TRIP_COMPLETED">หักเมื่อส่งถึงที่หมายสำเร็จ (ON_TRIP_COMPLETED)</option>
            <option value="HOLD_ON_ACCEPT_SETTLE_ON_COMPLETE">กันแต้มตอนรับงาน ตัดจริงตอนจบงาน</option>
          </select>
        </div>

        <div className="p-3.5 rounded-2xl bg-slate-950/70 border border-white/10 space-y-1.5">
          <label className="text-slate-400 font-bold block">การคืนแต้มเมื่อยกเลิก</label>
          <select
            value={form.cancelRefundRule}
            onChange={(e) => setForm({ ...form, cancelRefundRule: e.target.value as DraftFormState['cancelRefundRule'] })}
            className="w-full bg-slate-900 border border-white/10 rounded-xl px-3 py-2 text-white font-bold"
          >
            <option value="REFUND_BEFORE_ARRIVAL">คืนแต้มหากยกเลิกก่อนคนขับถึงจุดรับ</option>
            <option value="NO_DEDUCTION">ไม่หักแต้มหากยกเลิก (NO_DEDUCTION)</option>
            <option value="ALWAYS_REFUND">คืนแต้มเสมอเมื่อมีการยกเลิก</option>
          </select>
        </div>

        <div className="p-3.5 rounded-2xl bg-slate-950/70 border border-white/10 space-y-1.5">
          <label className="text-slate-400 font-bold block">พื้นที่ให้บริการ (Zone Override)</label>
          <select
            value={form.serviceZoneId}
            onChange={(e) => setForm({ ...form, serviceZoneId: e.target.value })}
            className="w-full bg-slate-900 border border-white/10 rounded-xl px-3 py-2 text-white font-bold"
          >
            <option value="">ทุกพื้นที่ (Global Default)</option>
            {zones.map((z) => (
              <option key={z.id} value={z.id}>
                {z.name} ({z.id})
              </option>
            ))}
          </select>
        </div>

        <div className="p-3.5 rounded-2xl bg-slate-950/70 border border-white/10 space-y-1.5">
          <label className="flex items-center gap-2 text-slate-300 font-bold cursor-pointer">
            <input
              type="checkbox"
              checked={form.promoFreeEnabled}
              onChange={(e) => setForm({ ...form, promoFreeEnabled: e.target.checked })}
            />
            เปิดโปรโมชั่นใช้ฟรี 0 Points ตามช่วงเวลา
          </label>
          <div className="grid grid-cols-2 gap-1.5 pt-1">
            <input
              type="datetime-local"
              value={form.promoStartsAt}
              disabled={!form.promoFreeEnabled}
              onChange={(e) => setForm({ ...form, promoStartsAt: e.target.value })}
              className="bg-slate-900 border border-white/10 rounded-lg px-2 py-1.5 text-[11px] text-white disabled:opacity-40"
            />
            <input
              type="datetime-local"
              value={form.promoEndsAt}
              disabled={!form.promoFreeEnabled}
              onChange={(e) => setForm({ ...form, promoEndsAt: e.target.value })}
              className="bg-slate-900 border border-white/10 rounded-lg px-2 py-1.5 text-[11px] text-white disabled:opacity-40"
            />
          </div>
        </div>

        <div className="p-3.5 rounded-2xl bg-slate-950/70 border border-white/10 space-y-1.5">
          <label className="text-slate-400 font-bold block">วันเวลาที่มีผลบังคับใช้ล่วงหน้า (Effective Date)</label>
          <input
            type="datetime-local"
            value={form.effectiveFrom}
            onChange={(e) => setForm({ ...form, effectiveFrom: e.target.value })}
            className="w-full bg-slate-900 border border-white/10 rounded-xl px-3 py-2 text-white"
          />
        </div>

        <div className="p-3.5 rounded-2xl bg-slate-950/70 border border-white/10 space-y-1.5">
          <label className="text-slate-400 font-bold block">เหตุผลขออนุมัติเปลี่ยนราคา</label>
          <input
            placeholder="ระบุเหตุผลประกอบการอนุมัติ"
            value={form.requestReason}
            onChange={(e) => setForm({ ...form, requestReason: e.target.value })}
            className="w-full bg-slate-900 border border-white/10 rounded-xl px-3 py-2 text-white"
          />
        </div>
      </div>

      <div className="flex justify-end">
        <button
          type="button"
          disabled={busy}
          onClick={() => void submitPolicyDraft(scope, form)}
          className="px-5 py-2.5 rounded-2xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-black text-xs"
        >
          ส่งร่างนโยบาย {scope === 'MOTO_PRICING' ? 'MOTO' : 'TAXI'} เข้า Approval Workflow
        </button>
      </div>
    </div>
  );

  return (
    <div className="space-y-6">
      {error && (
        <div className="p-3.5 rounded-2xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs font-bold flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div className="p-3.5 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-bold flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* PRICING OVERVIEW: MOTO | TAXI | GOZIPP PUBLIC READ-ONLY IN ONE SCREEN */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* MOTO Card */}
        <div className="admin-glass rounded-3xl p-5 border border-emerald-500/25 space-y-3">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-2 text-sm font-black text-white">
              <Bike className="w-5 h-5 text-emerald-400" /> MOTO Pricing
            </span>
            <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 text-[10px] font-black">
              v{overview?.moto.versionNo ?? 1} • {overview?.moto.feeCollectionEnabled ? 'ACTIVE' : 'OFF'}
            </span>
          </div>
          <div className="text-3xl font-black font-mono text-emerald-400">
            {overview?.moto.effectiveFeePoints ?? 2} <span className="text-xs text-slate-400 font-sans">Points / Trip</span>
          </div>
          <div className="text-[11px] text-slate-400 space-y-1">
            <div>GP: {overview?.moto.driverCommissionPct ?? 0}% • หักเมื่อ: {overview?.moto.chargeTrigger || 'ON_DRIVER_ACCEPT'}</div>
            <div>ยกเลิก: {overview?.moto.cancelRefundRule || 'REFUND_BEFORE_ARRIVAL'}</div>
          </div>
          <button
            type="button"
            onClick={() => setSubTab('MOTO')}
            className="w-full py-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 text-xs font-black"
          >
            ตั้งค่านโยบาย MOTO แยกอิสระ
          </button>
        </div>

        {/* TAXI Card */}
        <div className="admin-glass rounded-3xl p-5 border border-amber-400/25 space-y-3">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-2 text-sm font-black text-white">
              <Car className="w-5 h-5 text-amber-300" /> TAXI Pricing
            </span>
            <span className="px-2.5 py-0.5 rounded-full bg-amber-400/15 text-amber-300 text-[10px] font-black">
              v{overview?.taxi.versionNo ?? 1} • {overview?.taxi.appliedSchedulePhase || (overview?.taxi.feeCollectionEnabled ? 'ACTIVE' : 'OFF')}
            </span>
          </div>
          <div className="text-3xl font-black font-mono text-amber-300">
            {overview?.taxi.effectiveFeePoints ?? 5} <span className="text-xs text-slate-400 font-sans">Points / Trip</span>
          </div>
          <div className="text-[11px] text-slate-400 space-y-1">
            <div>GP: {overview?.taxi.driverCommissionPct ?? 0}% • หักเมื่อ: {overview?.taxi.chargeTrigger || 'ON_DRIVER_ACCEPT'}</div>
            <div>ยกเลิก: {overview?.taxi.cancelRefundRule || 'REFUND_BEFORE_ARRIVAL'}</div>
          </div>
          <button
            type="button"
            onClick={() => setSubTab('TAXI')}
            className="w-full py-2 rounded-xl bg-amber-400/15 hover:bg-amber-400/25 text-amber-300 text-xs font-black"
          >
            ตั้งค่านโยบาย TAXI แยกอิสระ
          </button>
        </div>

        {/* GOZIPP Public Read-Only Card */}
        <div className="admin-glass rounded-3xl p-5 border border-sky-400/25 space-y-3">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-2 text-sm font-black text-white">
              <Building2 className="w-5 h-5 text-sky-400" /> GOZIPP Public
            </span>
            <span className="px-2.5 py-0.5 rounded-full bg-sky-400/15 text-sky-300 text-[10px] font-black flex items-center gap-1">
              <Lock className="w-3 h-3" /> Read-Only
            </span>
          </div>
          <div className="text-3xl font-black font-mono text-sky-300">
            0 <span className="text-xs text-slate-400 font-sans">Points / 0 THB (Citizen Free)</span>
          </div>
          <div className="text-[11px] text-slate-400 space-y-1">
            <div>สนับสนุนโดยองค์กร / อปท. (ADR-002)</div>
            <div>ล็อกการเก็บแต้มแบบ MOTO/TAXI อย่างถาวร</div>
          </div>
          <Link
            href="/admin/network"
            className="block text-center w-full py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-sky-300 text-xs font-black"
          >
            เปิดหน้าจัดการองค์กร Public →
          </Link>
        </div>
      </div>

      {/* Sub-navigation */}
      <div className="flex flex-wrap gap-2 bg-slate-900 p-1.5 rounded-2xl border border-white/10 text-xs font-bold">
        {([
          ['MOTO', '🛵 MOTO Config'],
          ['TAXI', '🚕 TAXI Config'],
          ['ROADMAP', '📅 Phased Roadmap (ขั้นบันได)'],
          ['APPROVALS', `🛡️ Approval & Versions (${overview?.pendingApprovalsCount ?? 0} Pending)`],
        ] as const).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setSubTab(key)}
            className={`px-4 py-2 rounded-xl transition-all ${
              subTab === key ? 'bg-emerald-500 text-slate-950' : 'text-slate-300 hover:bg-slate-800'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {subTab === 'MOTO' && renderPolicyEditor('MOTO_PRICING', '🛵 แก้ไขนโยบายค่าบริการ MOTO (อิสระจาก TAXI 100%)', motoForm, setMotoForm)}
      {subTab === 'TAXI' && renderPolicyEditor('TAXI_PRICING', '🚕 แก้ไขนโยบายค่าบริการ TAXI (อิสระจาก MOTO 100%)', taxiForm, setTaxiForm)}

      {subTab === 'ROADMAP' && (
        <div className="admin-glass rounded-3xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-black text-white flex items-center gap-2">
                <CalendarRange className="w-5 h-5 text-amber-300" /> ตั้งแผนราคาขั้นบันไดล่วงหน้า (Phased Pricing Schedule)
              </h3>
              <p className="text-xs text-slate-400">
                ตัวอย่าง: TAXI เดือน 1–3 ฟรี (0 Points) → เดือน 4–6 (3 Points) → เดือน 7 เป็นต้นไป (5 Points)
              </p>
            </div>
            <select
              value={roadmapScope}
              onChange={(e) => setRoadmapScope(e.target.value as EditableScope)}
              className="bg-slate-900 border border-white/10 rounded-xl px-3 py-2 text-xs font-bold text-white"
            >
              <option value="TAXI_PRICING">TAXI_PRICING</option>
              <option value="MOTO_PRICING">MOTO_PRICING</option>
            </select>
          </div>

          <div className="space-y-3">
            {phases.map((ph, idx) => (
              <div key={idx} className="grid grid-cols-1 md:grid-cols-5 gap-2 p-3 rounded-2xl bg-slate-950/70 border border-white/10 text-xs">
                <input
                  value={ph.phaseName}
                  onChange={(e) => {
                    const next = [...phases];
                    next[idx] = { ...ph, phaseName: e.target.value };
                    setPhases(next);
                  }}
                  placeholder="ชื่อเฟส"
                  className="md:col-span-2 bg-slate-900 border border-white/10 rounded-xl px-3 py-2 text-white font-bold"
                />
                <input
                  type="number"
                  min={0}
                  max={500}
                  value={ph.feePointsPerTrip}
                  onChange={(e) => {
                    const next = [...phases];
                    next[idx] = { ...ph, feePointsPerTrip: Math.max(0, Number(e.target.value) || 0) };
                    setPhases(next);
                  }}
                  className="bg-slate-900 border border-white/10 rounded-xl px-3 py-2 font-mono font-black text-amber-300"
                />
                <input
                  type="datetime-local"
                  value={ph.startsAt}
                  onChange={(e) => {
                    const next = [...phases];
                    next[idx] = { ...ph, startsAt: e.target.value };
                    setPhases(next);
                  }}
                  className="bg-slate-900 border border-white/10 rounded-xl px-2 py-2 text-white"
                />
                <input
                  type="datetime-local"
                  value={ph.endsAt}
                  onChange={(e) => {
                    const next = [...phases];
                    next[idx] = { ...ph, endsAt: e.target.value };
                    setPhases(next);
                  }}
                  placeholder="ถึงวัน (ว่าง = ถาวร)"
                  className="bg-slate-900 border border-white/10 rounded-xl px-2 py-2 text-white"
                />
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            <select
              value={roadmapZoneId}
              onChange={(e) => setRoadmapZoneId(e.target.value)}
              className="bg-slate-900 border border-white/10 rounded-xl px-3 py-2 text-white font-bold"
            >
              <option value="">ทุกพื้นที่ (Global Default)</option>
              {zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
            </select>
            <input
              value={roadmapReason}
              onChange={(e) => setRoadmapReason(e.target.value)}
              placeholder="เหตุผลประกอบการขออนุมัติแผนราคา"
              className="md:col-span-2 bg-slate-900 border border-white/10 rounded-xl px-3 py-2 text-white"
            />
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              disabled={busy}
              onClick={() => void submitRoadmap()}
              className="px-5 py-2.5 rounded-2xl bg-amber-400 hover:bg-amber-300 disabled:opacity-50 text-slate-950 font-black text-xs"
            >
              ส่งแผนขั้นบันไดเข้า Approval Workflow
            </button>
          </div>
        </div>
      )}

      {subTab === 'APPROVALS' && (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
          {/* Approval Queue */}
          <div className="admin-glass rounded-3xl p-6 space-y-4">
            <h3 className="text-base font-black text-white flex items-center gap-2">
              <ShieldCheck className="w-5 h-5 text-emerald-400" />
              คิวอนุมัติการเปลี่ยนราคา ({approvals.filter((a) => a.decision === 'PENDING').length} รออนุมัติ)
            </h3>
            <p className="text-[11px] text-slate-400">
              ผู้ใช้งานปัจจุบัน: {adminUser?.username || adminUser?.id || 'ADMIN'} ({adminUser?.role || currentRole}) — ระบบแยก Maker–Checker และบันทึก Diff Audit
            </p>
            <div className="space-y-3 max-h-96 overflow-y-auto">
              {approvals.map((ap) => (
                <div key={ap.id} className="p-4 rounded-2xl bg-slate-950/70 border border-white/10 space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-black text-white">{ap.policy_scope} • {ap.change_type}</span>
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                      ap.decision === 'APPROVED' ? 'bg-emerald-500/20 text-emerald-300' :
                      ap.decision === 'REJECTED' ? 'bg-red-500/20 text-red-300' :
                      'bg-amber-400/20 text-amber-300'
                    }`}>
                      {ap.decision}
                    </span>
                  </div>
                  <div className="text-slate-400">
                    เหตุผล: {ap.request_reason} • โดย {ap.requested_by} ({ap.requested_role || 'STAFF'})
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-[11px] font-mono">
                    <div className="p-2 rounded-xl bg-slate-900 border border-white/5 text-slate-400 overflow-x-auto">
                      <div className="text-[10px] text-slate-500">BEFORE</div>
                      {ap.before_snapshot
                        ? `${ap.before_snapshot.fee_points_per_trip ?? 'Sched'} pts | ${ap.before_snapshot.charge_trigger || '-'}`
                        : 'Initial / Schedule'}
                    </div>
                    <div className="p-2 rounded-xl bg-slate-900 border border-emerald-500/20 text-emerald-300 overflow-x-auto">
                      <div className="text-[10px] text-emerald-400">AFTER</div>
                      {ap.after_snapshot?.fee_points_per_trip !== undefined
                        ? `${ap.after_snapshot.fee_points_per_trip} pts | ${ap.after_snapshot.charge_trigger}`
                        : `${(ap.after_snapshot?.schedules || []).length} Phases`}
                    </div>
                  </div>
                  {ap.decision === 'PENDING' && (
                    <div className="flex flex-wrap gap-2 pt-1">
                      <input
                        placeholder="หมายเหตุการอนุมัติ/ปฏิเสธ"
                        value={reviewNotes[ap.id] || ''}
                        onChange={(e) => setReviewNotes((prev) => ({ ...prev, [ap.id]: e.target.value }))}
                        className="flex-1 bg-slate-900 border border-white/10 rounded-xl px-3 py-1.5 text-white"
                      />
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleDecide(ap.id, 'APPROVED')}
                        className="px-3 py-1.5 rounded-xl bg-emerald-500 text-slate-950 font-black flex items-center gap-1"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" /> อนุมัติ
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleDecide(ap.id, 'REJECTED')}
                        className="px-3 py-1.5 rounded-xl bg-red-500/20 text-red-300 font-black flex items-center gap-1"
                      >
                        <XCircle className="w-3.5 h-3.5" /> ปฏิเสธ
                      </button>
                    </div>
                  )}
                </div>
              ))}
              {approvals.length === 0 && <p className="text-xs text-slate-500">ยังไม่มีรายการขออนุมัติ</p>}
            </div>
          </div>

          {/* Version History + Simulator */}
          <div className="space-y-6">
            <div className="admin-glass rounded-3xl p-6 space-y-3">
              <h3 className="text-base font-black text-white flex items-center gap-2">
                <History className="w-5 h-5 text-sky-400" /> ประวัติเวอร์ชันราคา (Immutable Version Control)
              </h3>
              <div className="space-y-2 max-h-56 overflow-y-auto text-xs">
                {[...(motoVersions.policies || []), ...(taxiVersions.policies || [])].map((v) => (
                  <div key={v.id} className="p-2.5 rounded-xl bg-slate-950/70 border border-white/10 flex items-center justify-between gap-2">
                    <div>
                      <span className="font-black text-white">{v.policy_scope} v{v.version_no}</span>
                      <span className="text-slate-400"> • {v.fee_points_per_trip} {v.point_unit_label} • {v.charge_trigger}</span>
                    </div>
                    <span className="px-2 py-0.5 rounded-full bg-white/10 text-[10px] font-bold text-slate-200">{v.status}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="admin-glass rounded-3xl p-6 space-y-3 text-xs">
              <h3 className="text-sm font-black text-white flex items-center gap-2">
                <Clock className="w-4 h-4 text-emerald-400" /> จำลองอัตราค่าบริการตามวันเวลาล่วงหน้า (Simulator)
              </h3>
              <div className="grid grid-cols-3 gap-2">
                <select value={simService} onChange={(e) => setSimService(e.target.value as 'MOTO' | 'TAXI' | 'PUBLIC')} className="bg-slate-900 border border-white/10 rounded-xl px-2.5 py-2 text-white font-bold">
                  <option value="MOTO">MOTO</option>
                  <option value="TAXI">TAXI</option>
                  <option value="PUBLIC">PUBLIC (Read-Only)</option>
                </select>
                <select value={simZoneId} onChange={(e) => setSimZoneId(e.target.value)} className="bg-slate-900 border border-white/10 rounded-xl px-2.5 py-2 text-white">
                  <option value="">Global</option>
                  {zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
                </select>
                <input type="datetime-local" value={simAt} onChange={(e) => setSimAt(e.target.value)} className="bg-slate-900 border border-white/10 rounded-xl px-2.5 py-2 text-white" />
              </div>
              <button type="button" onClick={() => void runFutureSimulate()} className="px-4 py-2 rounded-xl bg-sky-500 text-slate-950 font-black flex items-center gap-1.5">
                <Play className="w-3.5 h-3.5" /> ทดสอบคำนวณ
              </button>
              {simOutput && (
                <div className="p-3 rounded-xl bg-slate-950 border border-emerald-500/20 font-mono text-[11px] text-emerald-300">
                  Scope: {simOutput.policyScope} v{simOutput.versionNo} | Points: {simOutput.netFeePoints} | Trigger: {simOutput.chargeTrigger} | Reason: {simOutput.appliedReason}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
