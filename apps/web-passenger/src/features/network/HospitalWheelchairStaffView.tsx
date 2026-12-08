'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { io } from 'socket.io-client';
import {
  Accessibility,
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  Lock,
  Power,
  RefreshCw,
  ShieldAlert,
  UserCheck,
} from 'lucide-react';

async function staffFetch<T = any>(
  path: string,
  init: RequestInit = {},
  allowRefresh = true,
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-client-platform': 'web',
    ...((init.headers as Record<string, string>) || {}),
  };
  const res = await fetch(path, { ...init, headers, credentials: 'include' });
  if (res.status === 401 && allowRefresh && typeof window !== 'undefined') {
    const refRes = await fetch('/api/v1/network/provider/auth/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-client-platform': 'web' },
      body: '{}',
      credentials: 'include',
    });
    if (refRes.ok) {
      return staffFetch<T>(path, init, false);
    }
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.message || `HTTP ${res.status}`);
  }
  return data as T;
}

export default function HospitalWheelchairStaffView() {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [authMode, setAuthMode] = useState<'LOGIN' | 'SET_PIN'>('LOGIN');
  const [phone, setPhone] = useState('');
  const [pin, setPin] = useState('');
  const [setupToken, setSetupToken] = useState('');

  const [portal, setPortal] = useState<{
    profile: any;
    zones: any[];
    availableAssets: any[];
    pendingOffers: any[];
    activeRequest: any;
  } | null>(null);

  const [selectedZoneId, setSelectedZoneId] = useState('');
  const [selectedAssetId, setSelectedAssetId] = useState('');
  const [safetyReason, setSafetyReason] = useState('');
  const [showSafetyBox, setShowSafetyBox] = useState(false);

  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const loadPortal = useCallback(async () => {
    try {
      const data = await staffFetch('/api/v1/hospital-wheelchair/staff/portal');
      setPortal(data);
      setIsAuthenticated(true);
      if (!selectedZoneId && data?.profile?.current_zone_id) {
        setSelectedZoneId(data.profile.current_zone_id);
      } else if (!selectedZoneId && data?.zones?.[0]?.id) {
        setSelectedZoneId(data.zones[0].id);
      }
      if (!selectedAssetId && data?.profile?.bound_asset_id) {
        setSelectedAssetId(data.profile.bound_asset_id);
      }
    } catch (err: any) {
      if (isAuthenticated) {
        setErrorMsg(err?.message || 'ไม่สามารถโหลดข้อมูลงานได้');
      }
    }
  }, [isAuthenticated, selectedZoneId, selectedAssetId]);

  useEffect(() => {
    void loadPortal();
  }, [loadPortal]);

  useEffect(() => {
    if (!isAuthenticated) return;
    const wsBase = process.env.NEXT_PUBLIC_SOCKET_URL || process.env.NEXT_PUBLIC_API_URL || '';
    const socket = io(`${wsBase}/network`, {
      withCredentials: true,
      transports: ['websocket', 'polling'],
    });
    socket.on('hospital.offer.received', () => {
      setStatusMsg('มีคำขอบริการรถเข็นใหม่เข้ามา กรุณาตอบรับภายใน 20 วินาที');
      void loadPortal();
    });
    socket.on('hospital.offer.expired', () => {
      void loadPortal();
    });
    socket.on('hospital.request.updated', () => {
      void loadPortal();
    });
    socket.on('hospital.staff.revoked', (evt: any) => {
      setIsAuthenticated(false);
      setPortal(null);
      setErrorMsg(`บัญชีถูกระงับการใช้งานชั่วคราว (${evt?.status || 'REVOKED'})`);
    });
    return () => {
      socket.disconnect();
    };
  }, [isAuthenticated, loadPortal]);

  const handleAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      if (authMode === 'SET_PIN') {
        await staffFetch('/api/v1/network/provider/auth/set-pin', {
          method: 'POST',
          body: JSON.stringify({
            phone: phone.trim(),
            pin: pin.trim(),
            setupToken: setupToken.trim(),
          }),
        });
      } else {
        await staffFetch('/api/v1/network/provider/auth/login-pin', {
          method: 'POST',
          body: JSON.stringify({
            phone: phone.trim(),
            pin: pin.trim(),
          }),
        });
      }
      setIsAuthenticated(true);
      setPin('');
      setStatusMsg('เข้าสู่ระบบพนักงานโรงพยาบาลสำเร็จ');
      await loadPortal();
    } catch (err: any) {
      setErrorMsg(err?.message || 'เข้าสู่ระบบไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const togglePresence = async (nextOnline: boolean) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      await staffFetch('/api/v1/hospital-wheelchair/staff/presence', {
        method: 'POST',
        body: JSON.stringify({
          isOnline: nextOnline,
          currentZoneId: selectedZoneId || undefined,
          boundAssetId: selectedAssetId || undefined,
        }),
      });
      setStatusMsg(nextOnline ? 'เปิดสถานะ Online พร้อมรับงานแล้ว' : 'เปลี่ยนสถานะเป็น Offline แล้ว');
      await loadPortal();
    } catch (err: any) {
      setErrorMsg(err?.message || 'อัปเดตสถานะไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const respondOffer = async (offerId: string, decision: 'ACCEPT' | 'REJECT') => {
    setBusy(true);
    setErrorMsg(null);
    try {
      await staffFetch(`/api/v1/hospital-wheelchair/staff/offers/${offerId}/respond`, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });
      setStatusMsg(decision === 'ACCEPT' ? 'รับงานเคลื่อนย้ายผู้ป่วยสำเร็จ' : 'ปฏิเสธคำขอแล้ว');
      await loadPortal();
    } catch (err: any) {
      setErrorMsg(err?.message || 'ตอบรับข้อเสนองานไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const transitionRequest = async (
    requestId: string,
    toStatus:
      | 'STAFF_EN_ROUTE'
      | 'STAFF_ARRIVED'
      | 'PATIENT_CONFIRMED'
      | 'IN_SERVICE'
      | 'COMPLETED'
      | 'SAFETY_HOLD',
  ) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      await staffFetch(`/api/v1/hospital-wheelchair/staff/requests/${requestId}/transition`, {
        method: 'POST',
        body: JSON.stringify({
          toStatus,
          reason: toStatus === 'SAFETY_HOLD' ? safetyReason.trim() : undefined,
        }),
      });
      setShowSafetyBox(false);
      setSafetyReason('');
      setStatusMsg(`อัปเดตสถานะเป็น ${toStatus} เรียบร้อย`);
      await loadPortal();
    } catch (err: any) {
      setErrorMsg(err?.message || 'ไม่สามารถเปลี่ยนสถานะงานได้');
    } finally {
      setBusy(false);
    }
  };

  const profile = portal?.profile;
  const activeReq = portal?.activeRequest;

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <div className="max-w-xl mx-auto px-4 py-5 space-y-4">
        <header className="flex items-center justify-between">
          <div>
            <Link
              href="/provider"
              className="text-xs text-slate-400 hover:text-white inline-flex items-center gap-1"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> กลับหน้าหลัก Provider
            </Link>
            <h1 className="text-lg font-extrabold text-white flex items-center gap-2 mt-1">
              <Accessibility className="w-5 h-5 text-emerald-400" /> พนักงานเข็นรถเข็นโรงพยาบาล
            </h1>
            {profile && (
              <p className="text-xs text-emerald-400">
                {profile.hospital_name} • {profile.display_name} ({profile.employee_code})
              </p>
            )}
          </div>
          {isAuthenticated && (
            <button
              type="button"
              onClick={() => void loadPortal()}
              className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold inline-flex items-center gap-1"
            >
              <RefreshCw className="w-3.5 h-3.5" /> รีเฟรช
            </button>
          )}
        </header>

        {errorMsg && (
          <div className="rounded-xl bg-red-950/70 border border-red-500/50 text-red-200 p-3 text-sm font-semibold">
            {errorMsg}
          </div>
        )}
        {statusMsg && (
          <div className="rounded-xl bg-emerald-950/70 border border-emerald-500/50 text-emerald-200 p-3 text-sm font-semibold">
            {statusMsg}
          </div>
        )}

        {!isAuthenticated ? (
          <form
            onSubmit={handleAuth}
            className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4"
          >
            <div className="rounded-xl bg-slate-950 border border-slate-800 p-3 text-xs text-slate-300">
              บัญชีพนักงานต้องสร้างและอนุมัติโดย <strong>Hospital Admin</strong> เท่านั้น
              (ไม่มีการสมัครจากบุคคลภายนอก)
            </div>
            <div className="grid grid-cols-2 gap-2 bg-slate-950 p-1 rounded-xl border border-slate-800 text-xs font-bold">
              <button
                type="button"
                onClick={() => setAuthMode('LOGIN')}
                className={`py-2 rounded-lg ${authMode === 'LOGIN' ? 'bg-emerald-500 text-slate-950' : 'text-slate-400'}`}
              >
                เข้าสู่ระบบด้วย PIN
              </button>
              <button
                type="button"
                onClick={() => setAuthMode('SET_PIN')}
                className={`py-2 rounded-lg ${authMode === 'SET_PIN' ? 'bg-emerald-500 text-slate-950' : 'text-slate-400'}`}
              >
                ตั้งรหัส PIN ครั้งแรก
              </button>
            </div>
            <input
              type="tel"
              required
              placeholder="เบอร์โทรศัพท์ที่ Admin ลงทะเบียนไว้"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2.5 text-sm text-white"
            />
            {authMode === 'SET_PIN' && (
              <input
                type="text"
                required
                placeholder="Setup Token จากคำเชิญของ Hospital Admin"
                value={setupToken}
                onChange={(e) => setSetupToken(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2.5 text-sm text-white"
              />
            )}
            <div className="relative">
              <input
                type="password"
                inputMode="numeric"
                maxLength={6}
                required
                placeholder="รหัส PIN 6 หลัก"
                value={pin}
                onChange={(e) => setPin(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-9 pr-3 py-2.5 text-sm text-white"
              />
              <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
            </div>
            <button
              type="submit"
              disabled={busy}
              className="w-full py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-sm"
            >
              {authMode === 'SET_PIN' ? 'ตั้งรหัส PIN และเข้าสู่ระบบ' : 'เข้าสู่ระบบพนักงาน'}
            </button>
          </form>
        ) : (
          <div className="space-y-4">
            <section className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-sm font-bold text-white">สถานะปฏิบัติงานตาม Zone</span>
                <span
                  className={`px-2.5 py-1 rounded-full text-xs font-extrabold ${
                    profile?.is_online
                      ? 'bg-emerald-500/20 text-emerald-300'
                      : 'bg-slate-800 text-slate-400'
                  }`}
                >
                  {profile?.is_online ? 'ONLINE พร้อมรับงาน' : 'OFFLINE'}
                </span>
              </div>
              <select
                value={selectedZoneId}
                onChange={(e) => setSelectedZoneId(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2.5 text-sm"
              >
                <option value="">เลือก Service Zone ที่ประจำการ</option>
                {(portal?.zones || []).map((z) => (
                  <option key={z.id} value={z.id}>
                    {z.building_name} • {z.floor_label} • {z.name} ({z.zone_code})
                  </option>
                ))}
              </select>
              <select
                value={selectedAssetId}
                onChange={(e) => setSelectedAssetId(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2.5 text-sm"
              >
                <option value="">ผูกทะเบียนรถเข็นประจำตัว (ถ้ามี)</option>
                {(portal?.availableAssets || []).map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.asset_code} ({a.wheelchair_type})
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={busy}
                onClick={() => void togglePresence(!profile?.is_online)}
                className={`w-full py-2.5 rounded-xl font-extrabold text-sm inline-flex items-center justify-center gap-2 ${
                  profile?.is_online
                    ? 'bg-slate-800 hover:bg-red-950 text-slate-200'
                    : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'
                }`}
              >
                <Power className="w-4 h-4" />
                {profile?.is_online ? 'สลับเป็น Offline พักกะ' : 'เปิด Online รับงานในโซนนี้'}
              </button>
            </section>

            {(portal?.pendingOffers || []).map((offer) => (
              <section
                key={offer.id}
                className="bg-amber-950/30 border-2 border-amber-500 rounded-2xl p-4 space-y-3"
              >
                <div className="flex items-center justify-between text-amber-300 font-extrabold text-sm">
                  <span className="inline-flex items-center gap-1.5">
                    <Clock className="w-4 h-4" /> มีคำขอรับบริการใหม่ (รอบที่ {offer.round_number})
                  </span>
                  <span>{offer.priority}</span>
                </div>
                <div className="text-sm space-y-1 text-slate-200">
                  <div>
                    จุดรับ: <strong>{offer.pickup_building_name}</strong> • ชั้น {offer.pickup_floor_number} •{' '}
                    {offer.pickup_zone_name} ({offer.pickup_label})
                  </div>
                  <div>
                    ปลายทาง: {offer.destination_label || offer.dest_point_label || 'แจ้งหน้างาน'}
                  </div>
                  <div>
                    บริการ: {offer.service_mode} ({offer.requested_wheelchair_type}) • ผู้ป่วย:{' '}
                    {offer.patient_display_label}
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void respondOffer(offer.id, 'ACCEPT')}
                    className="py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-sm"
                  >
                    รับงาน
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void respondOffer(offer.id, 'REJECT')}
                    className="py-2.5 rounded-xl bg-slate-800 hover:bg-red-900 text-white font-bold text-sm"
                  >
                    ปฏิเสธ
                  </button>
                </div>
              </section>
            ))}

            {activeReq && (
              <section className="bg-slate-900 border-2 border-emerald-500/60 rounded-2xl p-4 space-y-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-extrabold px-2.5 py-1 rounded-full bg-emerald-500/20 text-emerald-300">
                    งานที่รับผิดชอบ • {activeReq.status}
                  </span>
                  {activeReq.asset_code && (
                    <span className="text-xs text-slate-300">รถเข็น: {activeReq.asset_code}</span>
                  )}
                </div>

                <div className="text-sm space-y-1">
                  <div className="font-bold text-white">
                    รับที่: {activeReq.pickup_building_name} • {activeReq.pickup_floor_label} •{' '}
                    {activeReq.pickup_label}
                  </div>
                  <div className="text-slate-300">
                    ส่งที่: {activeReq.destination_label || activeReq.dest_point_label || 'แจ้งหน้างาน'}
                  </div>
                  <div className="text-slate-300">ผู้รับบริการ: {activeReq.patient_display_label}</div>
                  {Array.isArray(activeReq.mobility_flags) && activeReq.mobility_flags.length > 0 && (
                    <div className="text-xs text-amber-300">
                      หมายเหตุ: {activeReq.mobility_flags.join(', ')}
                    </div>
                  )}
                </div>

                {activeReq.status === 'SAFETY_HOLD' ? (
                  <div className="rounded-xl bg-red-950/70 border border-red-500 p-3 text-sm text-red-200 flex items-start gap-2">
                    <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5" />
                    <div>
                      <strong>หยุดเพื่อความปลอดภัยแล้ว:</strong> {activeReq.safety_hold_reason}
                      <div className="text-xs mt-1">รอ Supervisor ตรวจสอบหรือจัดการต่อ</div>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {activeReq.status === 'ACCEPTED' && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void transitionRequest(activeReq.id, 'STAFF_EN_ROUTE')}
                        className="w-full py-3 rounded-xl bg-emerald-500 text-slate-950 font-extrabold text-sm"
                      >
                        กำลังเดินทางไปจุดรับ (STAFF_EN_ROUTE)
                      </button>
                    )}

                    {activeReq.status === 'STAFF_EN_ROUTE' && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void transitionRequest(activeReq.id, 'STAFF_ARRIVED')}
                        className="w-full py-3 rounded-xl bg-emerald-500 text-slate-950 font-extrabold text-sm"
                      >
                        ถึงจุดรับแล้ว (STAFF_ARRIVED)
                      </button>
                    )}

                    {activeReq.status === 'STAFF_ARRIVED' && (
                      <div className="space-y-2">
                        <div className="text-xs text-amber-300 font-semibold">
                          ต้องยืนยันตัวตนและความพร้อมของผู้ป่วยก่อน จึงจะเริ่มเคลื่อนย้ายได้
                        </div>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void transitionRequest(activeReq.id, 'PATIENT_CONFIRMED')}
                          className="w-full py-3 rounded-xl bg-sky-500 text-slate-950 font-extrabold text-sm inline-flex items-center justify-center gap-2"
                        >
                          <UserCheck className="w-4 h-4" /> ยืนยันผู้ป่วยและจุดรับพร้อมปลอดภัย (PATIENT_CONFIRMED)
                        </button>
                        <button
                          type="button"
                          disabled
                          className="w-full py-2.5 rounded-xl bg-slate-800 text-slate-500 font-bold text-xs cursor-not-allowed"
                        >
                          เริ่มเคลื่อนย้าย (ล็อกจนกว่าจะยืนยันผู้ป่วย)
                        </button>
                      </div>
                    )}

                    {activeReq.status === 'PATIENT_CONFIRMED' && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void transitionRequest(activeReq.id, 'IN_SERVICE')}
                        className="w-full py-3 rounded-xl bg-emerald-500 text-slate-950 font-extrabold text-sm"
                      >
                        เริ่มเคลื่อนย้ายผู้ป่วย (IN_SERVICE)
                      </button>
                    )}

                    {activeReq.status === 'IN_SERVICE' && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void transitionRequest(activeReq.id, 'COMPLETED')}
                        className="w-full py-3 rounded-xl bg-emerald-500 text-slate-950 font-extrabold text-sm inline-flex items-center justify-center gap-2"
                      >
                        <CheckCircle2 className="w-4 h-4" /> ส่งผู้ป่วยถึงจุดหมายเสร็จสิ้น (COMPLETED)
                      </button>
                    )}

                    <div className="pt-2 border-t border-slate-800">
                      {!showSafetyBox ? (
                        <button
                          type="button"
                          onClick={() => setShowSafetyBox(true)}
                          className="w-full py-2.5 rounded-xl bg-amber-950/60 border border-amber-500/50 text-amber-300 font-bold text-xs inline-flex items-center justify-center gap-1.5"
                        >
                          <AlertTriangle className="w-4 h-4" /> พบความเสี่ยง / อาการฉุกเฉิน: หยุดเพื่อความปลอดภัย (SAFETY_HOLD)
                        </button>
                      ) : (
                        <div className="space-y-2">
                          <input
                            type="text"
                            placeholder="ระบุเหตุผลความปลอดภัย เช่น ผู้ป่วยเวียนศีรษะ ต้องตามพยาบาล"
                            value={safetyReason}
                            onChange={(e) => setSafetyReason(e.target.value)}
                            className="w-full bg-slate-950 border border-amber-500 rounded-xl px-3 py-2 text-xs text-white"
                          />
                          <div className="grid grid-cols-2 gap-2">
                            <button
                              type="button"
                              disabled={busy || safetyReason.trim().length < 3}
                              onClick={() => void transitionRequest(activeReq.id, 'SAFETY_HOLD')}
                              className="py-2 rounded-xl bg-red-600 text-white font-bold text-xs disabled:opacity-40"
                            >
                              ยืนยัน SAFETY_HOLD
                            </button>
                            <button
                              type="button"
                              onClick={() => setShowSafetyBox(false)}
                              className="py-2 rounded-xl bg-slate-800 text-slate-300 font-bold text-xs"
                            >
                              ยกเลิก
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
