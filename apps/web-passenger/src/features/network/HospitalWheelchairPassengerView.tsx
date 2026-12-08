'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  Accessibility,
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  MapPin,
  PhoneCall,
  QrCode,
  RefreshCw,
  ShieldAlert,
  UserCheck,
  XCircle,
} from 'lucide-react';

interface ResolvedQrData {
  organizationId: string;
  hospitalName: string;
  pickupPoint: {
    id: string;
    pointCode: string;
    label: string;
    zoneId: string;
    zoneCode: string;
    zoneName: string;
    floorNumber: number;
    floorLabel: string;
    buildingName: string;
  };
  destinations: Array<{
    id: string;
    point_code: string;
    label: string;
    zone_name: string;
    floor_label: string;
    building_name: string;
  }>;
  pricingPoints: number;
  emergencyNotice: {
    emergencyCallNumber: string;
    messageTh: string;
    messageEn: string;
  };
}

const SERVICE_MODE_OPTIONS = [
  {
    value: 'WHEELCHAIR_AND_STAFF',
    title: 'ขอรถเข็นพร้อมพนักงาน',
    subtitle: 'ส่งพนักงานพร้อมรถเข็นของโรงพยาบาลมารับที่จุดนี้',
  },
  {
    value: 'STAFF_ONLY',
    title: 'เรียกพนักงานเข็นรถเข็น',
    subtitle: 'มีรถเข็นของโรงพยาบาลอยู่แล้ว ต้องการพนักงานช่วยเข็น',
  },
  {
    value: 'PERSONAL_CHAIR_ASSIST',
    title: 'ช่วยเข็นรถเข็นส่วนตัว',
    subtitle: 'ผู้ป่วยมีรถเข็นส่วนตัว ต้องการพนักงานช่วยดูแลตลอดทาง',
  },
] as const;

const WHEELCHAIR_TYPE_OPTIONS = [
  { value: 'STANDARD', label: 'รถเข็นมาตรฐาน (Standard)' },
  { value: 'BARIATRIC', label: 'รถเข็นขนาดใหญ่ (Bariatric)' },
  { value: 'RECLINING', label: 'รถเข็นปรับเอนนอน (Reclining)' },
  { value: 'OXYGEN_EQUIPPED', label: 'รองรับถังออกซิเจน (Oxygen)' },
] as const;

const MOBILITY_FLAG_OPTIONS = [
  'ผู้สูงอายุ / เคลื่อนไหวช้า',
  'หลังผ่าตัด / ต้องพยุงขึ้นรถเข็น',
  'มีญาติร่วมเดินทาง',
  'พกพาเสาน้ำเกลือ / ออกซิเจน',
];

const STATUS_STEP_LABELS: Array<{ status: string; label: string }> = [
  { status: 'REQUESTED', label: 'รับคำขอแล้ว' },
  { status: 'OFFERED', label: 'กำลังจัดสรรพนักงาน' },
  { status: 'ACCEPTED', label: 'พนักงานรับงานแล้ว' },
  { status: 'STAFF_EN_ROUTE', label: 'พนักงานกำลังเดินทางมาจุดรับ' },
  { status: 'STAFF_ARRIVED', label: 'พนักงานถึงจุดรับแล้ว' },
  { status: 'PATIENT_CONFIRMED', label: 'ยืนยันตัวตนผู้ป่วยเรียบร้อย' },
  { status: 'IN_SERVICE', label: 'กำลังเคลื่อนย้ายไปยังจุดหมาย' },
  { status: 'COMPLETED', label: 'ส่งถึงจุดหมายเรียบร้อย' },
];

async function publicHospitalFetch<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...((init.headers as Record<string, string>) || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.message || `HTTP ${res.status}`);
  }
  return data as T;
}

export default function HospitalWheelchairPassengerView() {
  const [qrTokenInput, setQrTokenInput] = useState('');
  const [resolved, setResolved] = useState<ResolvedQrData | null>(null);
  const [trackingToken, setTrackingToken] = useState('');
  const [trackingData, setTrackingData] = useState<any>(null);

  const [serviceMode, setServiceMode] = useState<
    'STAFF_ONLY' | 'WHEELCHAIR_AND_STAFF' | 'PERSONAL_CHAIR_ASSIST'
  >('WHEELCHAIR_AND_STAFF');
  const [destinationPointId, setDestinationPointId] = useState('');
  const [destinationLabel, setDestinationLabel] = useState('');
  const [wheelchairType, setWheelchairType] = useState<
    'STANDARD' | 'BARIATRIC' | 'RECLINING' | 'OXYGEN_EQUIPPED'
  >('STANDARD');
  const [patientDisplayLabel, setPatientDisplayLabel] = useState('');
  const [patientPhone, setPatientPhone] = useState('');
  const [mobilityFlags, setMobilityFlags] = useState<string[]>([]);
  const [cancelReason, setCancelReason] = useState('');

  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const resolveQr = useCallback(async (token: string) => {
    const clean = token.trim();
    if (!clean) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const data = await publicHospitalFetch<ResolvedQrData>(
        `/api/v1/hospital-wheelchair/public/resolve-qr/${encodeURIComponent(clean)}`,
      );
      setResolved(data);
      setQrTokenInput(clean);
      if (data.destinations?.[0]?.id) {
        setDestinationPointId(data.destinations[0].id);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'ไม่สามารถอ่าน QR จุดรับได้');
    } finally {
      setBusy(false);
    }
  }, []);

  const fetchTracking = useCallback(async (token: string) => {
    const clean = token.trim();
    if (!clean) return;
    try {
      const data = await publicHospitalFetch<any>(
        `/api/v1/hospital-wheelchair/public/requests/${encodeURIComponent(clean)}`,
      );
      setTrackingData(data);
    } catch (err: any) {
      setErrorMsg(err?.message || 'ไม่พบสถานะคำขอนี้');
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const qr = params.get('qr');
    const trk = params.get('tracking');
    if (trk) {
      setTrackingToken(trk);
      void fetchTracking(trk);
    } else if (qr) {
      setQrTokenInput(qr);
      void resolveQr(qr);
    }
  }, [fetchTracking, resolveQr]);

  useEffect(() => {
    if (!trackingToken) return;
    const status = trackingData?.request?.status;
    if (status === 'COMPLETED' || status === 'CANCELLED') return;
    const id = setInterval(() => {
      void fetchTracking(trackingToken);
    }, 4000);
    return () => clearInterval(id);
  }, [trackingToken, trackingData?.request?.status, fetchTracking]);

  const toggleFlag = (flag: string) => {
    setMobilityFlags((prev) =>
      prev.includes(flag) ? prev.filter((item) => item !== flag) : [...prev, flag],
    );
  };

  const handleSubmitRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resolved) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const isLineMini =
        typeof window !== 'undefined' && /Line/i.test(window.navigator.userAgent || '');
      const res = await publicHospitalFetch<any>('/api/v1/hospital-wheelchair/public/requests', {
        method: 'POST',
        body: JSON.stringify({
          qrToken: qrTokenInput.trim(),
          serviceMode,
          destinationPointId: destinationPointId || undefined,
          destinationLabel: destinationLabel.trim() || undefined,
          requestedWheelchairType: wheelchairType,
          patientDisplayLabel: patientDisplayLabel.trim(),
          patientPhone: patientPhone.trim() || undefined,
          mobilityFlags,
          requesterChannel: isLineMini ? 'LINE_MINI' : 'QR_WEB',
        }),
      });
      setTrackingToken(res.trackingToken);
      if (typeof window !== 'undefined') {
        const nextUrl = new URL(window.location.href);
        nextUrl.searchParams.set('tracking', res.trackingToken);
        window.history.replaceState({}, '', nextUrl.toString());
      }
      await fetchTracking(res.trackingToken);
    } catch (err: any) {
      setErrorMsg(err?.message || 'ส่งคำขอเรียกพนักงานไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const handleCancelRequest = async () => {
    if (!trackingToken) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await publicHospitalFetch(
        `/api/v1/hospital-wheelchair/public/requests/${encodeURIComponent(trackingToken)}/cancel`,
        {
          method: 'POST',
          body: JSON.stringify({ reason: cancelReason.trim() || 'ผู้รับบริการยกเลิกคำขอ' }),
        },
      );
      await fetchTracking(trackingToken);
    } catch (err: any) {
      setErrorMsg(err?.message || 'ไม่สามารถยกเลิกคำขอได้');
    } finally {
      setBusy(false);
    }
  };

  const req = trackingData?.request;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <div className="max-w-xl mx-auto px-4 py-5 space-y-4">
        <header className="flex items-center justify-between gap-3">
          <Link
            href="/network"
            className="inline-flex items-center gap-1.5 text-sm font-bold text-slate-600 hover:text-slate-900"
          >
            <ArrowLeft className="w-4 h-4" /> หน้าหลักบริการ
          </Link>
          <span className="px-3 py-1 rounded-full bg-emerald-100 text-emerald-800 text-xs font-extrabold">
            บริการโรงพยาบาลฟรี (0 พอยต์)
          </span>
        </header>

        {/* Permanent Section 3.2 Emergency Guardrail */}
        <section
          role="alert"
          className="rounded-2xl border-2 border-red-600 bg-red-50 p-4 flex flex-col gap-2 shadow-sm"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-6 h-6 text-red-700 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <div className="font-extrabold text-red-900 text-base">
                ไม่รองรับเหตุฉุกเฉินทางการแพทย์
              </div>
              <p className="text-sm text-red-800 leading-relaxed">
                หากผู้ป่วยมีอาการหมดสติ หายใจลำบาก เจ็บหน้าอก หรือเหตุฉุกเฉิน
                กรุณาแจ้งพยาบาล/เจ้าหน้าที่ใกล้ตัวทันที หรือโทร 1669
              </p>
            </div>
          </div>
          <a
            href="tel:1669"
            className="inline-flex items-center justify-center gap-2 min-h-[48px] rounded-xl bg-red-700 hover:bg-red-800 text-white font-extrabold text-base px-4"
          >
            <PhoneCall className="w-5 h-5" /> โทรฉุกเฉิน 1669 ทันที
          </a>
        </section>

        {errorMsg && (
          <div className="rounded-2xl border border-red-300 bg-red-100 text-red-900 p-4 text-base font-semibold">
            {errorMsg}
          </div>
        )}

        {req ? (
          <section className="rounded-2xl bg-white border border-slate-200 p-5 shadow-sm space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="text-sm font-bold text-emerald-700">{req.hospital_name}</div>
                <h1 className="text-2xl font-extrabold text-slate-900">สถานะบริการรถเข็น</h1>
              </div>
              <button
                type="button"
                onClick={() => void fetchTracking(trackingToken)}
                className="min-h-[44px] px-3 rounded-xl bg-slate-100 hover:bg-slate-200 font-bold text-sm inline-flex items-center gap-1.5"
              >
                <RefreshCw className="w-4 h-4" /> อัปเดต
              </button>
            </div>

            {req.status === 'SAFETY_HOLD' && (
              <div className="rounded-2xl border-2 border-amber-500 bg-amber-50 p-4 space-y-1">
                <div className="font-extrabold text-amber-900 flex items-center gap-2 text-base">
                  <ShieldAlert className="w-5 h-5" /> หยุดเพื่อความปลอดภัย (Supervisor กำลังประสานงาน)
                </div>
                <p className="text-sm text-amber-800">
                  เหตุผล: {req.safety_hold_reason || 'รอการประเมินเพิ่มเติมจากผู้ควบคุมงานโรงพยาบาล'}
                </p>
              </div>
            )}

            {(req.status === 'NO_STAFF_AVAILABLE' || req.status === 'NEEDS_SUPERVISOR') && (
              <div className="rounded-2xl border border-amber-400 bg-amber-50 p-4 text-sm font-semibold text-amber-900">
                ระบบได้แจ้งผู้ควบคุมงาน (Hospital Supervisor) เพื่อจัดสรรพนักงานให้คุณโดยเร็วที่สุด
              </div>
            )}

            <div className="rounded-2xl bg-slate-50 border border-slate-200 p-4 space-y-2 text-base">
              <div className="flex items-center gap-2 font-bold text-slate-800">
                <MapPin className="w-5 h-5 text-emerald-600 shrink-0" />
                <span>
                  จุดรับ: {req.pickup_building_name} • {req.pickup_floor_label} • {req.pickup_label}
                </span>
              </div>
              <div className="text-slate-700 pl-7">
                ปลายทาง: {req.destination_label || req.destination_point_label || 'แจ้งพนักงานหน้างาน'}
              </div>
              {req.staff_display_name && (
                <div className="flex items-center gap-2 font-bold text-emerald-800 pt-1">
                  <UserCheck className="w-5 h-5 shrink-0" />
                  <span>
                    พนักงานผู้ให้บริการ: {req.staff_display_name} ({req.staff_employee_code})
                  </span>
                </div>
              )}
              {req.wheelchair_asset_code && (
                <div className="flex items-center gap-2 text-slate-800 pl-7">
                  <Accessibility className="w-5 h-5 shrink-0" />
                  <span>
                    รถเข็นรหัส: {req.wheelchair_asset_code} ({req.wheelchair_asset_type})
                  </span>
                </div>
              )}
            </div>

            <div className="space-y-2">
              {STATUS_STEP_LABELS.map((step) => {
                const isCurrent = req.status === step.status;
                const passed = (trackingData?.events || []).some(
                  (e: any) => e.to_status === step.status,
                );
                return (
                  <div
                    key={step.status}
                    className={`flex items-center gap-3 rounded-xl p-3 border text-base ${
                      isCurrent
                        ? 'bg-emerald-50 border-emerald-500 font-extrabold text-emerald-950'
                        : passed
                          ? 'bg-slate-50 border-slate-200 text-slate-700'
                          : 'bg-white border-slate-100 text-slate-400'
                    }`}
                  >
                    {passed || isCurrent ? (
                      <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                    ) : (
                      <Clock className="w-5 h-5 text-slate-300 shrink-0" />
                    )}
                    <span>{step.label}</span>
                  </div>
                );
              })}
            </div>

            {!['IN_SERVICE', 'COMPLETED', 'CANCELLED'].includes(req.status) && (
              <div className="pt-2 border-t border-slate-200 space-y-2">
                <input
                  type="text"
                  placeholder="ระบุเหตุผลหากต้องการยกเลิก (ไม่บังคับ)"
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  className="w-full min-h-[48px] rounded-xl border border-slate-300 px-3 text-base"
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleCancelRequest()}
                  className="w-full min-h-[52px] rounded-xl bg-slate-200 hover:bg-red-100 text-slate-800 hover:text-red-900 font-extrabold text-base inline-flex items-center justify-center gap-2"
                >
                  <XCircle className="w-5 h-5" /> ยกเลิกคำขอ
                </button>
              </div>
            )}

            {(req.status === 'COMPLETED' || req.status === 'CANCELLED') && (
              <button
                type="button"
                onClick={() => {
                  setTrackingToken('');
                  setTrackingData(null);
                  if (typeof window !== 'undefined') {
                    const nextUrl = new URL(window.location.href);
                    nextUrl.searchParams.delete('tracking');
                    window.history.replaceState({}, '', nextUrl.toString());
                  }
                }}
                className="w-full min-h-[52px] rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-base"
              >
                เรียกบริการรถเข็นครั้งใหม่
              </button>
            )}
          </section>
        ) : !resolved ? (
          <section className="rounded-2xl bg-white border border-slate-200 p-5 shadow-sm space-y-4">
            <div className="flex items-center gap-2.5">
              <QrCode className="w-6 h-6 text-emerald-700" />
              <h1 className="text-xl font-extrabold text-slate-900">
                สแกน QR จุดรับรถเข็นโรงพยาบาล
              </h1>
            </div>
            <p className="text-base text-slate-600 leading-relaxed">
              กรุณาสแกนป้าย QR ประจำจุดรับภายในโรงพยาบาล หรือกรอกรหัสจุดรับ (`qrToken`)
              เพื่อเรียกพนักงานเข็นรถเข็นโดยไม่ต้องติดตั้งแอป
            </p>
            <div className="space-y-3">
              <input
                type="text"
                placeholder="เช่น hpq_..."
                value={qrTokenInput}
                onChange={(e) => setQrTokenInput(e.target.value)}
                className="w-full min-h-[52px] rounded-xl border-2 border-slate-300 px-4 text-base"
              />
              <button
                type="button"
                disabled={busy || !qrTokenInput.trim()}
                onClick={() => void resolveQr(qrTokenInput)}
                className="w-full min-h-[52px] rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-extrabold text-lg"
              >
                ตรวจสอบจุดรับรถเข็น
              </button>
            </div>
          </section>
        ) : (
          <form
            onSubmit={handleSubmitRequest}
            className="rounded-2xl bg-white border border-slate-200 p-5 shadow-sm space-y-5"
          >
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-4 space-y-1">
              <div className="text-sm font-bold text-emerald-800">{resolved.hospitalName}</div>
              <div className="text-lg font-extrabold text-slate-900">
                จุดรับ: {resolved.pickupPoint.label} ({resolved.pickupPoint.pointCode})
              </div>
              <div className="text-sm text-slate-700">
                {resolved.pickupPoint.buildingName} • {resolved.pickupPoint.floorLabel} • โซน{' '}
                {resolved.pickupPoint.zoneName}
              </div>
            </div>

            <div className="space-y-2.5">
              <label className="block text-base font-extrabold text-slate-900">
                1. เลือกประเภทบริการรถเข็น
              </label>
              <div className="space-y-2">
                {SERVICE_MODE_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setServiceMode(opt.value)}
                    className={`w-full text-left rounded-2xl border-2 p-4 transition-all ${
                      serviceMode === opt.value
                        ? 'border-emerald-600 bg-emerald-50'
                        : 'border-slate-200 bg-white hover:border-slate-300'
                    }`}
                  >
                    <div className="font-extrabold text-base text-slate-900">{opt.title}</div>
                    <div className="text-sm text-slate-600 mt-0.5">{opt.subtitle}</div>
                  </button>
                ))}
              </div>
            </div>

            {serviceMode === 'WHEELCHAIR_AND_STAFF' && (
              <div className="space-y-2">
                <label className="block text-base font-extrabold text-slate-900">
                  ประเภทรถเข็นที่ต้องการ
                </label>
                <select
                  value={wheelchairType}
                  onChange={(e) => setWheelchairType(e.target.value as any)}
                  className="w-full min-h-[52px] rounded-xl border-2 border-slate-300 px-3 text-base bg-white"
                >
                  {WHEELCHAIR_TYPE_OPTIONS.map((w) => (
                    <option key={w.value} value={w.value}>
                      {w.label}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="space-y-2">
              <label className="block text-base font-extrabold text-slate-900">
                2. เลือกจุดส่งปลายทางภายในโรงพยาบาล
              </label>
              <select
                value={destinationPointId}
                onChange={(e) => setDestinationPointId(e.target.value)}
                className="w-full min-h-[52px] rounded-xl border-2 border-slate-300 px-3 text-base bg-white"
              >
                <option value="">ระบุจุดส่งเองด้านล่าง / แจ้งพนักงานหน้างาน</option>
                {resolved.destinations.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.building_name} • {d.floor_label} • {d.label} ({d.point_code})
                  </option>
                ))}
              </select>
              <input
                type="text"
                placeholder="หรือพิมพ์ชื่อแผนก/คลินิกปลายทาง (ถ้ามี)"
                value={destinationLabel}
                onChange={(e) => setDestinationLabel(e.target.value)}
                className="w-full min-h-[48px] rounded-xl border border-slate-300 px-3 text-base"
              />
            </div>

            <div className="space-y-2">
              <label className="block text-base font-extrabold text-slate-900">
                3. ข้อมูลเบื้องต้นสำหรับพนักงานไปรับ (ไม่เก็บข้อมูลเวชระเบียน/โรคประจำตัว)
              </label>
              <input
                type="text"
                required
                placeholder="ชื่อเรียกผู้ป่วยหรือญาติ เช่น คุณสมชาย (เสื้อฟ้า)"
                value={patientDisplayLabel}
                onChange={(e) => setPatientDisplayLabel(e.target.value)}
                className="w-full min-h-[52px] rounded-xl border-2 border-slate-300 px-3 text-base"
              />
              <input
                type="tel"
                placeholder="เบอร์โทรติดต่อกลับ (ถ้ามี)"
                value={patientPhone}
                onChange={(e) => setPatientPhone(e.target.value)}
                className="w-full min-h-[48px] rounded-xl border border-slate-300 px-3 text-base"
              />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                {MOBILITY_FLAG_OPTIONS.map((flag) => {
                  const active = mobilityFlags.includes(flag);
                  return (
                    <button
                      key={flag}
                      type="button"
                      onClick={() => toggleFlag(flag)}
                      className={`min-h-[44px] rounded-xl border px-3 py-2 text-sm font-bold text-left ${
                        active
                          ? 'border-emerald-600 bg-emerald-50 text-emerald-900'
                          : 'border-slate-200 bg-slate-50 text-slate-700'
                      }`}
                    >
                      {active ? '✓ ' : ''}
                      {flag}
                    </button>
                  );
                })}
              </div>
            </div>

            <button
              type="submit"
              disabled={busy || !patientDisplayLabel.trim()}
              className="w-full min-h-[56px] rounded-2xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-extrabold text-lg shadow-sm"
            >
              {busy ? 'กำลังส่งคำขอ...' : 'ยืนยันเรียกพนักงานเข็นรถเข็น'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
