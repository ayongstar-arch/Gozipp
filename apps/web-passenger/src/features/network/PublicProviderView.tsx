'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { io } from 'socket.io-client';
import { MapPin, Lock, RefreshCw, Check, X, Navigation, Plus } from 'lucide-react';

async function providerFetch<T = any>(path: string, init: RequestInit = {}, allowRefresh = true): Promise<T> {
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
      body: JSON.stringify({}),
      credentials: 'include',
    });
    if (refRes.ok) {
      return providerFetch<T>(path, init, false);
    }
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.message || `HTTP ${res.status}`);
  return data as T;
}

export default function PublicProviderView() {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [authMode, setAuthMode] = useState<'LOGIN' | 'SET_PIN' | 'OTP'>('LOGIN');
  const [phone, setPhone] = useState('');
  const [pin, setPin] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [providerInfo, setProviderInfo] = useState<any>(null);

  const [shiftMode, setShiftMode] = useState<'FIXED_ROUTE_RUN' | 'ON_DEMAND_POOL'>('FIXED_ROUTE_RUN');
  const [routeId, setRouteId] = useState('');
  const [vehicleId, setVehicleId] = useState('');
  const [activeShift, setActiveShift] = useState<any>(null);

  const [lat, setLat] = useState('13.6152');
  const [lng, setLng] = useState('100.7150');
  const [stopId, setStopId] = useState('');
  const [offerId, setOfferId] = useState('');

  const [catalog, setCatalog] = useState<{ routes: any[]; stops: any[]; vehicles: any[] }>({
    routes: [],
    stops: [],
    vehicles: [],
  });
  const [pendingOffers, setPendingOffers] = useState<any[]>([]);
  const [activeRequest, setActiveRequest] = useState<any>(null);

  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadProviderDashboard = useCallback(async () => {
    try {
      const [cat, offers, activeReq] = await Promise.all([
        providerFetch<{ routes: any[]; stops: any[]; vehicles?: any[] }>('/api/v1/network/provider/catalog'),
        providerFetch<any[]>('/api/v1/network/provider/offers/pending'),
        providerFetch<any>('/api/v1/network/provider/requests/active'),
      ]);
      const catRoutes = Array.isArray(cat?.routes) ? cat.routes : [];
      const catStops = Array.isArray(cat?.stops) ? cat.stops : [];
      const catVehicles = Array.isArray(cat?.vehicles) ? cat.vehicles : [];
      setCatalog({ routes: catRoutes, stops: catStops, vehicles: catVehicles });
      setPendingOffers(Array.isArray(offers) ? offers : []);
      setActiveRequest(activeReq || null);
      setIsAuthenticated(true);
      if (catRoutes[0] && !routeId) setRouteId(catRoutes[0].id);
      if (catStops[0] && !stopId) setStopId(catStops[0].id);
      if (catVehicles[0] && !vehicleId) setVehicleId(catVehicles[0].id);
    } catch {
      // Ignore transient load error until user signs in cleanly
    }
  }, [routeId, stopId, vehicleId]);

  useEffect(() => {
    if (!isAuthenticated) return;
    const wsBase = process.env.NEXT_PUBLIC_SOCKET_URL || process.env.NEXT_PUBLIC_API_URL || '';
    const socket = io(`${wsBase}/network`, {
      withCredentials: true,
      transports: ['websocket', 'polling'],
    });
    socket.on('NETWORK_OFFER_NEW', () => {
      setStatusMsg('มีงาน On-Demand ใหม่เข้ามา กรุณาตอบรับภายใน 20 วินาที');
      void loadProviderDashboard();
    });
    socket.on('NETWORK_OFFER_EXPIRED', () => {
      void loadProviderDashboard();
    });
    socket.on('NETWORK_REQUEST_CANCELLED', (evt: any) => {
      setActiveRequest(null);
      setStatusMsg(`งานถูกยกเลิก (${evt?.status || 'CANCELLED'})`);
      void loadProviderDashboard();
    });
    return () => {
      socket.disconnect();
    };
  }, [isAuthenticated, loadProviderDashboard]);

  useEffect(() => {
    void loadProviderDashboard();
  }, [loadProviderDashboard]);

  const refreshGps = useCallback(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLat(pos.coords.latitude.toFixed(6));
        setLng(pos.coords.longitude.toFixed(6));
      },
      () => {},
      { enableHighAccuracy: true, timeout: 5000 },
    );
  }, []);

  const handleRequestOtp = async () => {
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await providerFetch('/api/v1/network/provider/auth/request-otp', {
        method: 'POST',
        body: JSON.stringify({ phone: phone.trim() }),
      }, false);
      setOtpSent(true);
      setStatusMsg(res?.devOtp ? `ส่ง OTP แล้ว (Dev: ${res.devOtp})` : 'ส่งรหัส OTP 6 หลักแล้ว');
    } catch (err: any) {
      setErrorMsg(err?.message || 'ขอ OTP ไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const handleAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      let endpoint = '/api/v1/network/provider/auth/login-pin';
      let payload: Record<string, any> = { phone: phone.trim(), pin: pin.trim() };
      if (authMode === 'SET_PIN') {
        endpoint = '/api/v1/network/provider/auth/set-pin';
        const proof = otpCode.trim();
        payload = {
          phone: phone.trim(),
          pin: pin.trim(),
          ...(/^\d{6}$/.test(proof) ? { otp: proof } : { setupToken: proof }),
        };
      } else if (authMode === 'OTP') {
        endpoint = '/api/v1/network/provider/auth/verify-otp';
        payload = {
          phone: phone.trim(),
          otp: otpCode.trim(),
          ...(pin.trim() ? { newPin: pin.trim() } : {}),
        };
      }
      const data = await providerFetch(endpoint, {
        method: 'POST',
        body: JSON.stringify(payload),
      }, false);
      if (data?.provider || data?.success !== false) {
        setIsAuthenticated(true);
        setProviderInfo(data.provider || null);
        refreshGps();
        void loadProviderDashboard();
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'เข้าสู่ระบบไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const signOut = () => {
    void providerFetch('/api/v1/network/provider/auth/logout', { method: 'POST' }, false).catch(() => {});
    setIsAuthenticated(false);
    setActiveShift(null);
    setProviderInfo(null);
  };

  const startShift = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const data = await providerFetch('/api/v1/network/provider/shifts/start', {
        method: 'POST',
        body: JSON.stringify({
          shiftMode,
          routeId: shiftMode === 'FIXED_ROUTE_RUN' ? routeId.trim() : undefined,
          vehicleId: vehicleId.trim() || undefined,
        }),
      });
      setActiveShift(data);
      setStatusMsg(`เปิดกะวิ่ง ${data.shift_mode} สำเร็จ`);
    } catch (err: any) {
      setErrorMsg(err?.message || 'เปิดกะไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const endShift = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      await providerFetch('/api/v1/network/provider/shifts/end', { method: 'POST', body: '{}' });
      setActiveShift(null);
      setStatusMsg('ปิดกะวิ่งเรียบร้อยแล้ว');
    } catch (err: any) {
      setErrorMsg(err?.message || 'ปิดกะไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const sendLocation = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      await providerFetch('/api/v1/network/provider/location', {
        method: 'POST',
        body: JSON.stringify({
          lat: parseFloat(lat),
          lng: parseFloat(lng),
          routeId: routeId.trim() || undefined,
        }),
      });
      setStatusMsg(`อัปเดตพิกัดรถล่าสุด (${lat}, ${lng})`);
    } catch (err: any) {
      setErrorMsg(err?.message || 'ส่งพิกัดไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const arriveStop = async () => {
    if (!activeShift?.id || !stopId.trim()) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await providerFetch(`/api/v1/network/provider/runs/${activeShift.id}/stops/${stopId.trim()}/arrive`, {
        method: 'POST',
        body: JSON.stringify({ lat: parseFloat(lat), lng: parseFloat(lng) }),
      });
      setActiveShift(res.shift);
      setStatusMsg(`ยืนยันถึงป้ายสำเร็จ (ห่าง ${res.distanceM} ม.)`);
    } catch (err: any) {
      setErrorMsg(err?.message || 'ยังไม่ถึงรัศมีป้าย');
    } finally {
      setBusy(false);
    }
  };

  const addBoardings = async (deltaCount: number) => {
    if (!activeShift?.id) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const updated = await providerFetch(`/api/v1/network/provider/runs/${activeShift.id}/boardings`, {
        method: 'POST',
        body: JSON.stringify({ deltaCount }),
      });
      setActiveShift(updated);
      setStatusMsg(`บันทึกผู้โดยสารขึ้นรถ +${deltaCount} (รวม ${updated.boardings_count})`);
    } catch (err: any) {
      setErrorMsg(err?.message || 'บันทึกจำนวนผู้โดยสารไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const respondOffer = async (targetOfferId: string, action: 'accept' | 'reject') => {
    if (!targetOfferId.trim()) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await providerFetch(`/api/v1/network/provider/offers/${targetOfferId.trim()}/${action}`, {
        method: 'POST',
        body: '{}',
      });
      setStatusMsg(action === 'accept' ? 'รับงาน On-Demand สำเร็จ' : 'ปฏิเสธคำขอแล้ว');
      await loadProviderDashboard();
    } catch (err: any) {
      setErrorMsg(err?.message || 'ตอบรับคำขอไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const progressActiveRequest = async (step: 'arrive' | 'board' | 'complete' | 'no-show') => {
    if (!activeRequest?.id) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const body =
        step === 'arrive'
          ? JSON.stringify({ lat: parseFloat(lat), lng: parseFloat(lng) })
          : '{}';
      const updated = await providerFetch(`/api/v1/network/provider/requests/${activeRequest.id}/${step}`, {
        method: 'POST',
        body,
      });
      setActiveRequest(step === 'complete' || step === 'no-show' ? null : updated);
      setStatusMsg(
        step === 'arrive'
          ? 'ยืนยันถึงจุดรับผู้โดยสารแล้ว'
          : step === 'board'
          ? 'บันทึกผู้โดยสารขึ้นรถแล้ว'
          : step === 'no-show'
          ? 'บันทึกไม่พบผู้โดยสาร (No-Show) และคืนสถานะว่างแล้ว'
          : 'ส่งถึงที่หมายเรียบร้อย ปิดงานสำเร็จ',
      );
      await loadProviderDashboard();
    } catch (err: any) {
      setErrorMsg(err?.message || 'อัปเดตสถานะงานไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 p-4">
      <div className="max-w-md mx-auto space-y-4">
        <header className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex items-center justify-between gap-2">
          <div>
            <h1 className="font-bold text-base text-white">GOZIPP Public Provider</h1>
            <p className="text-xs text-emerald-400">
              {providerInfo?.displayName || 'พนักงานขับรถรับส่งชุมชน / โครงการ'}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <a
              href="/hospital-staff"
              className="px-2.5 py-1.5 rounded-xl bg-sky-500/20 border border-sky-500/40 text-sky-300 hover:bg-sky-500/30 text-[11px] font-bold"
            >
              งานรถเข็น รพ.
            </a>
            {isAuthenticated && (
              <button
                type="button"
                onClick={signOut}
                className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold text-slate-300"
              >
                ออกจากระบบ
              </button>
            )}
          </div>
        </header>

        {errorMsg && (
          <div className="bg-red-950/60 border border-red-500/40 text-red-200 rounded-xl p-3 text-xs flex justify-between">
            <span>{errorMsg}</span>
            <button type="button" onClick={() => setErrorMsg(null)}><X className="w-4 h-4" /></button>
          </div>
        )}

        {statusMsg && (
          <div className="bg-emerald-950/60 border border-emerald-500/40 text-emerald-200 rounded-xl p-3 text-xs flex items-center gap-2">
            <Check className="w-4 h-4 text-emerald-400" />
            <span>{statusMsg}</span>
          </div>
        )}

        {!isAuthenticated ? (
          <form onSubmit={handleAuth} className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4">
            <div className="grid grid-cols-3 gap-1.5 bg-slate-950 p-1 rounded-xl border border-slate-800 text-[11px] font-bold">
              <button
                type="button"
                onClick={() => setAuthMode('LOGIN')}
                className={`py-2 rounded-lg ${authMode === 'LOGIN' ? 'bg-emerald-500 text-slate-950' : 'text-slate-400'}`}
              >
                PIN เดิม
              </button>
              <button
                type="button"
                onClick={() => setAuthMode('SET_PIN')}
                className={`py-2 rounded-lg ${authMode === 'SET_PIN' ? 'bg-emerald-500 text-slate-950' : 'text-slate-400'}`}
              >
                ตั้ง PIN แรก
              </button>
              <button
                type="button"
                onClick={() => setAuthMode('OTP')}
                className={`py-2 rounded-lg ${authMode === 'OTP' ? 'bg-emerald-500 text-slate-950' : 'text-slate-400'}`}
              >
                OTP / ลืม PIN
              </button>
            </div>

            <div className="space-y-3">
              <input
                type="tel"
                placeholder="เบอร์โทรที่องค์กรลงทะเบียน (08xxxxxxxx)"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                required
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2.5 text-sm text-white"
              />
              {(authMode === 'OTP' || authMode === 'SET_PIN') && (
                <div className="space-y-2">
                  <button
                    type="button"
                    disabled={busy || !phone.trim()}
                    onClick={() => void handleRequestOtp()}
                    className="w-full py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold text-emerald-300"
                  >
                    {otpSent ? 'ส่งรหัส OTP อีกครั้ง' : 'ขอรหัส OTP 6 หลัก'}
                  </button>
                  <input
                    type="text"
                    maxLength={64}
                    placeholder={authMode === 'SET_PIN' ? 'กรอกรหัส OTP 6 หลัก หรือ Setup Token จากองค์กร' : 'กรอกรหัส OTP 6 หลัก'}
                    value={otpCode}
                    onChange={(e) => setOtpCode(e.target.value)}
                    required
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2.5 text-sm text-white"
                  />
                </div>
              )}
              <div className="relative">
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={6}
                  placeholder={authMode === 'OTP' ? 'ตั้ง PIN ใหม่ 6 หลัก (ถ้าต้องการ)' : 'PIN 6 หลัก'}
                  value={pin}
                  onChange={(e) => setPin(e.target.value)}
                  required={authMode !== 'OTP'}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-9 pr-3 py-2.5 text-sm text-white"
                />
                <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
              </div>
            </div>

            <button
              type="submit"
              disabled={busy}
              className="w-full py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-sm disabled:opacity-50"
            >
              {authMode === 'SET_PIN'
                ? 'ตั้ง PIN และเข้าสู่ระบบ'
                : authMode === 'OTP'
                ? 'ยืนยัน OTP และเข้าสู่ระบบ'
                : 'เข้าสู่ระบบ'}
            </button>
          </form>
        ) : (
          <div className="space-y-4">
            <section className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
              <h2 className="font-bold text-sm text-white flex items-center gap-2">
                <Navigation className="w-4 h-4 text-emerald-400" /> การเดินรถประจำกะ
              </h2>
              {!activeShift ? (
                <div className="space-y-2.5">
                  <div className="grid grid-cols-2 gap-2 text-xs font-bold">
                    {(['FIXED_ROUTE_RUN', 'ON_DEMAND_POOL'] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setShiftMode(m)}
                        className={`py-2 rounded-xl ${shiftMode === m ? 'bg-emerald-500 text-slate-950' : 'bg-slate-950 text-slate-400 border border-slate-800'}`}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                  {shiftMode === 'FIXED_ROUTE_RUN' && (
                    catalog.routes.length > 0 ? (
                      <select
                        value={routeId}
                        onChange={(e) => setRouteId(e.target.value)}
                        className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white"
                      >
                        <option value="">เลือกสายรถ</option>
                        {catalog.routes.map((r) => (
                          <option key={r.id} value={r.id}>{r.code}: {r.name_th}</option>
                        ))}
                      </select>
                    ) : (
                      <input
                        placeholder="Route UUID"
                        value={routeId}
                        onChange={(e) => setRouteId(e.target.value)}
                        className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white"
                      />
                    )
                  )}
                  {catalog.vehicles.length > 0 && (
                    <select
                      value={vehicleId}
                      onChange={(e) => setVehicleId(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white"
                    >
                      <option value="">เลือกรถที่ขับ (ตรวจสอบ พ.ร.บ./ความจุอัตโนมัติ)</option>
                      {catalog.vehicles.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.plate} ({v.vehicle_type} • {v.seat_capacity} ที่นั่ง{v.wheelchair_slots > 0 ? ` • วีลแชร์ ${v.wheelchair_slots}` : ''})
                        </option>
                      ))}
                    </select>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={startShift}
                    className="w-full py-2.5 rounded-xl bg-emerald-500 text-slate-950 font-bold text-sm"
                  >
                    เริ่มกะวิ่ง
                  </button>
                </div>
              ) : (
                <div className="space-y-2 text-xs">
                  <div className="text-emerald-300 font-bold">
                    กำลังวิ่ง: {activeShift.shift_mode} • ผ่านป้าย {activeShift.stops_visited_count ?? 0} • ผู้โดยสาร {activeShift.boardings_count ?? 0}
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={endShift}
                    className="px-3 py-2 rounded-xl bg-red-500/20 border border-red-500/40 text-red-300 font-bold"
                  >
                    ปิดกะวิ่ง
                  </button>
                </div>
              )}
            </section>

            <section className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2.5">
              <div className="flex items-center justify-between text-xs font-bold text-slate-300">
                <span className="flex items-center gap-1.5"><MapPin className="w-4 h-4 text-emerald-400" /> ส่งพิกัดรถ</span>
                <button type="button" onClick={refreshGps} className="text-emerald-400 flex items-center gap-1">
                  <RefreshCw className="w-3 h-3" /> GPS
                </button>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input value={lat} onChange={(e) => setLat(e.target.value)} className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs" />
                <input value={lng} onChange={(e) => setLng(e.target.value)} className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs" />
              </div>
              <button type="button" disabled={busy} onClick={sendLocation} className="w-full py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold">
                ส่งพิกัดตำแหน่งปัจจุบัน
              </button>
            </section>

            {activeShift && (
              <section className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
                <h2 className="font-bold text-sm text-white">บันทึกป้ายจอด & นับผู้โดยสาร</h2>
                <div className="flex gap-2">
                  {catalog.stops.length > 0 ? (
                    <select
                      value={stopId}
                      onChange={(e) => setStopId(e.target.value)}
                      className="flex-1 bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white"
                    >
                      <option value="">เลือกป้ายจอด</option>
                      {catalog.stops
                        .filter((s) => !routeId || s.route_id === routeId)
                        .map((s) => (
                          <option key={s.id} value={s.id}>{s.stop_sequence}. {s.name_th}</option>
                        ))}
                    </select>
                  ) : (
                    <input
                      placeholder="Stop UUID"
                      value={stopId}
                      onChange={(e) => setStopId(e.target.value)}
                      className="flex-1 bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs"
                    />
                  )}
                  <button type="button" disabled={busy} onClick={arriveStop} className="px-3 py-2 rounded-xl bg-emerald-500 text-slate-950 font-bold text-xs">
                    ถึงป้าย
                  </button>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  {[1, 2, 4].map((n) => (
                    <button
                      key={n}
                      type="button"
                      disabled={busy}
                      onClick={() => addBoardings(n)}
                      className="py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold flex items-center justify-center gap-1"
                    >
                      <Plus className="w-3.5 h-3.5 text-emerald-400" /> {n} คน
                    </button>
                  ))}
                </div>
              </section>
            )}

            {activeRequest && (
              <section className="bg-emerald-950/30 border border-emerald-500/40 rounded-2xl p-4 space-y-3">
                <div className="flex items-center justify-between text-xs font-bold">
                  <span className="text-white">งานที่รับไว้: {activeRequest.booking_mode}</span>
                  <span className="text-emerald-300">{activeRequest.status}</span>
                </div>
                <div className="text-xs text-slate-300">
                  ผู้โดยสาร {activeRequest.passenger_count} คน {activeRequest.mobility_aid_needed ? '• ต้องการรถเข็น' : ''}
                  {activeRequest.need_description ? ` • ${activeRequest.need_description}` : ''}
                </div>
                {activeRequest.status === 'ASSIGNED' && (
                  <button type="button" disabled={busy} onClick={() => void progressActiveRequest('arrive')} className="w-full py-2.5 rounded-xl bg-emerald-500 text-slate-950 font-bold text-xs">
                    ถึงจุดรับผู้โดยสารแล้ว (ตรวจสอบระยะ ≤ 100 ม.)
                  </button>
                )}
                {activeRequest.status === 'ARRIVED_PICKUP' && (
                  <div className="space-y-2">
                    <button type="button" disabled={busy} onClick={() => void progressActiveRequest('board')} className="w-full py-2.5 rounded-xl bg-emerald-500 text-slate-950 font-bold text-xs">
                      ผู้โดยสารขึ้นรถแล้ว (ON_BOARD)
                    </button>
                    <button type="button" disabled={busy} onClick={() => void progressActiveRequest('no-show')} className="w-full py-2 rounded-xl bg-red-500/20 border border-red-500/40 text-red-300 font-bold text-xs">
                      ไม่พบผู้โดยสาร (No-Show ≥ 5 นาที)
                    </button>
                  </div>
                )}
                {activeRequest.status === 'ON_BOARD' && (
                  <button type="button" disabled={busy} onClick={() => void progressActiveRequest('complete')} className="w-full py-2.5 rounded-xl bg-emerald-500 text-slate-950 font-bold text-xs">
                    ส่งถึงที่หมาย / ปิดงาน
                  </button>
                )}
              </section>
            )}

            <section className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <h2 className="font-bold text-sm text-white">งาน On-Demand ({pendingOffers.length})</h2>
                <button type="button" onClick={() => void loadProviderDashboard()} className="text-xs text-emerald-400 flex items-center gap-1">
                  <RefreshCw className="w-3 h-3" /> รีเฟรช
                </button>
              </div>
              {pendingOffers.map((o) => (
                <div key={o.id} className="bg-slate-950 border border-slate-800 rounded-xl p-3 space-y-2 text-xs">
                  <div className="flex justify-between font-bold text-white">
                    <span>{o.booking_mode} • {o.passenger_count} คน</span>
                    <span className="text-emerald-400">{Math.round(o.distance_m || 0)} ม.</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button type="button" disabled={busy} onClick={() => void respondOffer(o.id, 'accept')} className="py-2 rounded-xl bg-emerald-500 text-slate-950 font-bold">
                      รับงานนี้
                    </button>
                    <button type="button" disabled={busy} onClick={() => void respondOffer(o.id, 'reject')} className="py-2 rounded-xl bg-slate-800 text-red-300 font-bold">
                      ปฏิเสธ
                    </button>
                  </div>
                </div>
              ))}
              <input
                placeholder="Offer UUID (กรณีกรอกเอง)"
                value={offerId}
                onChange={(e) => setOfferId(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs"
              />
              <div className="grid grid-cols-2 gap-2">
                <button type="button" disabled={busy} onClick={() => void respondOffer(offerId, 'accept')} className="py-2 rounded-xl bg-emerald-500 text-slate-950 font-bold text-xs">
                  รับงาน
                </button>
                <button type="button" disabled={busy} onClick={() => void respondOffer(offerId, 'reject')} className="py-2 rounded-xl bg-slate-800 text-red-300 font-bold text-xs">
                  ปฏิเสธ
                </button>
              </div>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
