'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { io } from 'socket.io-client';
import {
  Building2,
  Lock,
  MapPin,
  Navigation,
  Plus,
  RefreshCw,
  Check,
  X,
  Users,
  ShieldAlert,
} from 'lucide-react';

const ORG_MEMBER_KEY = 'gozipp_network_org_member';

async function orgFetch<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-client-platform': 'web',
    ...((init.headers as Record<string, string>) || {}),
  };

  const res = await fetch(path, { ...init, headers, credentials: 'include' });
  const contentType = res.headers.get('content-type') || '';
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.message || `HTTP ${res.status}`);
  }
  if (contentType.includes('text/csv')) {
    return (await res.text()) as unknown as T;
  }
  return res.json() as Promise<T>;
}

export default function OrgPortalConsole() {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [member, setMember] = useState<{
    id: string;
    username: string;
    role: string;
    organizationId: string;
  } | null>(null);

  const [step, setStep] = useState<'LOGIN' | 'MFA_SETUP' | 'MFA_VERIFY'>('LOGIN');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [mfaToken, setMfaToken] = useState('');
  const [otpauthUrl, setOtpauthUrl] = useState('');
  const [totpCode, setTotpCode] = useState('');

  const [activeTab, setActiveTab] = useState<'LIVE' | 'ROUTES' | 'FLEET' | 'FUNDING' | 'AUDIT'>('LIVE');
  const [areas, setAreas] = useState<any[]>([]);
  const [routes, setRoutes] = useState<any[]>([]);
  const [providers, setProviders] = useState<any[]>([]);
  const [vehicles, setVehicles] = useState<any[]>([]);
  const [memberships, setMemberships] = useState<any[]>([]);
  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [liveAlertBanner, setLiveAlertBanner] = useState<string | null>(null);
  const [assignTargets, setAssignTargets] = useState<Record<string, string>>({});
  const [liveSnapshot, setLiveSnapshot] = useState<{
    activeShifts: any[];
    openRequests: any[];
    recentEmergencyHandoffs: any[];
  }>({ activeShifts: [], openRequests: [], recentEmergencyHandoffs: [] });
  const [fundingReport, setFundingReport] = useState<any>(null);

  // Forms
  const [newAreaName, setNewAreaName] = useState('');
  const [newAreaLat, setNewAreaLat] = useState('13.6152');
  const [newAreaLng, setNewAreaLng] = useState('100.7150');
  const [newAreaRadius, setNewAreaRadius] = useState(1500);
  const [newAreaPolygon, setNewAreaPolygon] = useState('');
  const [areaId, setAreaId] = useState('');
  const [routeCode, setRouteCode] = useState('');
  const [routeNameTh, setRouteNameTh] = useState('');
  const [routeMode, setRouteMode] = useState<'FIXED_LOOP' | 'POINT_TO_POINT' | 'FLEX_ZONE'>('FIXED_LOOP');
  const [headwayMins, setHeadwayMins] = useState(15);

  const [stopRouteId, setStopRouteId] = useState('');
  const [stopSeq, setStopSeq] = useState(1);
  const [stopNameTh, setStopNameTh] = useState('');
  const [stopLat, setStopLat] = useState('13.6152');
  const [stopLng, setStopLng] = useState('100.7150');
  const [geofenceRadiusM, setGeofenceRadiusM] = useState(60);
  const [isAccessible, setIsAccessible] = useState(false);

  const [provName, setProvName] = useState('');
  const [provPhone, setProvPhone] = useState('');

  const [vehPlate, setVehPlate] = useState('');
  const [vehType, setVehType] = useState<'EV_GOLF_SHUTTLE' | 'VAN' | 'MINIBUS' | 'SEDAN' | 'WHEELCHAIR_VAN'>('EV_GOLF_SHUTTLE');
  const [vehSeats, setVehSeats] = useState(6);
  const [vehWheelchair, setVehWheelchair] = useState(0);
  const [vehInsuranceExpiry, setVehInsuranceExpiry] = useState('');

  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadWorkspace = useCallback(async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const [a, r, live, report] = await Promise.all([
        orgFetch<any[]>('/api/v1/network/org/service-areas'),
        orgFetch<any[]>('/api/v1/network/org/routes'),
        orgFetch<any>('/api/v1/network/org/dispatch/live'),
        orgFetch<any>('/api/v1/network/org/reports/funding-utilization'),
      ]);
      const aList = Array.isArray(a) ? a : [];
      const rList = Array.isArray(r) ? r : [];
      setAreas(aList);
      setRoutes(rList);
      setLiveSnapshot({
        activeShifts: live?.activeShifts || [],
        openRequests: live?.openRequests || [],
        recentEmergencyHandoffs: live?.recentEmergencyHandoffs || [],
      });
      setFundingReport(report || null);
      if (aList[0] && !areaId) setAreaId(aList[0].id);
      if (rList[0] && !stopRouteId) setStopRouteId(rList[0].id);

      if (member?.role !== 'ORG_VIEWER') {
        const [p, m, v, logs] = await Promise.all([
          orgFetch<any[]>('/api/v1/network/org/providers').catch(() => []),
          orgFetch<any[]>('/api/v1/network/org/memberships').catch(() => []),
          orgFetch<any[]>('/api/v1/network/org/vehicles').catch(() => []),
          orgFetch<{ items?: any[] }>('/api/v1/network/org/audit-logs?limit=50').catch(() => ({ items: [] })),
        ]);
        setProviders(Array.isArray(p) ? p : []);
        setMemberships(Array.isArray(m) ? m : []);
        setVehicles(Array.isArray(v) ? v : []);
        setAuditLogs(Array.isArray(logs?.items) ? logs.items : []);
      } else {
        const logs = await orgFetch<{ items?: any[] }>('/api/v1/network/org/audit-logs?limit=50').catch(() => ({ items: [] }));
        setAuditLogs(Array.isArray(logs?.items) ? logs.items : []);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'โหลดข้อมูลองค์กรไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  }, [areaId, stopRouteId, member?.role]);

  useEffect(() => {
    if (!isAuthenticated) return;
    const wsBase = process.env.NEXT_PUBLIC_SOCKET_URL || process.env.NEXT_PUBLIC_API_URL || '';
    const socket = io(`${wsBase}/network`, {
      withCredentials: true,
      transports: ['websocket', 'polling'],
    });
    socket.on('NETWORK_LIVE_SNAPSHOT_DELTA', () => {
      void loadWorkspace();
    });
    socket.on('NETWORK_DISPATCH_ALERT', (evt: any) => {
      setLiveAlertBanner(evt?.message || `แจ้งเตือน Dispatch: ${evt?.status || evt?.requestId}`);
      void loadWorkspace();
    });
    socket.on('NETWORK_EMERGENCY_DESK_ALERT', (evt: any) => {
      setLiveAlertBanner(
        `แจ้งเตือนพิกัดฉุกเฉิน 1669 ในพื้นที่โครงการ (${evt?.lat}, ${evt?.lng}) — โปรดประสานงานจุดเวร`,
      );
      void loadWorkspace();
    });
    return () => {
      socket.disconnect();
    };
  }, [isAuthenticated, loadWorkspace]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const savedMem = sessionStorage.getItem(ORG_MEMBER_KEY);
    if (savedMem) {
      try {
        setMember(JSON.parse(savedMem));
        setIsAuthenticated(true);
      } catch {}
    }
  }, []);

  useEffect(() => {
    if (isAuthenticated) void loadWorkspace();
  }, [isAuthenticated, loadWorkspace]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await orgFetch('/api/v1/network/org/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: username.trim(), password }),
      });
      if (res.mfaSetupRequired) {
        setMfaToken(res.setupToken);
        setOtpauthUrl(res.otpauthUrl || '');
        setStep('MFA_SETUP');
      } else if (res.mfaRequired) {
        setMfaToken(res.challengeToken);
        setStep('MFA_VERIFY');
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'เข้าสู่ระบบไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const handleMfaSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    try {
      const path =
        step === 'MFA_SETUP'
          ? '/api/v1/network/org/auth/mfa/activate'
          : '/api/v1/network/org/auth/mfa/verify';
      const res = await orgFetch(path, {
        method: 'POST',
        body: JSON.stringify({ token: mfaToken, code: totpCode.trim() }),
      });
      if (res.member && typeof window !== 'undefined') {
        sessionStorage.setItem(ORG_MEMBER_KEY, JSON.stringify(res.member));
        setMember(res.member);
        setIsAuthenticated(true);
        setTotpCode('');
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'รหัส MFA ไม่ถูกต้อง');
    } finally {
      setBusy(false);
    }
  };

  const signOut = () => {
    void orgFetch('/api/v1/network/org/auth/logout', { method: 'POST' }).catch(() => {});
    if (typeof window !== 'undefined') {
      sessionStorage.removeItem(ORG_MEMBER_KEY);
    }
    setIsAuthenticated(false);
    setMember(null);
    setStep('LOGIN');
  };

  const createRoute = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    try {
      await orgFetch('/api/v1/network/org/routes', {
        method: 'POST',
        body: JSON.stringify({
          serviceAreaId: areaId,
          code: routeCode.trim().toUpperCase(),
          nameTh: routeNameTh.trim(),
          routeMode,
          headwayMins,
        }),
      });
      setRouteCode('');
      setRouteNameTh('');
      setNotice('สร้างสายรถรับส่งเรียบร้อยแล้ว');
      await loadWorkspace();
    } catch (err: any) {
      setErrorMsg(err?.message || 'สร้างสายรถไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const addStop = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!stopRouteId) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await orgFetch(`/api/v1/network/org/routes/${stopRouteId}/stops`, {
        method: 'POST',
        body: JSON.stringify({
          stopSequence: stopSeq,
          nameTh: stopNameTh.trim(),
          lat: parseFloat(stopLat),
          lng: parseFloat(stopLng),
          geofenceRadiusM,
          isAccessible,
        }),
      });
      setStopNameTh('');
      setStopSeq((s) => s + 1);
      setNotice('เพิ่มป้ายหยุดรถเรียบร้อยแล้ว');
    } catch (err: any) {
      setErrorMsg(err?.message || 'เพิ่มป้ายไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const createProvider = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    try {
      await orgFetch('/api/v1/network/org/providers', {
        method: 'POST',
        body: JSON.stringify({ displayName: provName.trim(), phone: provPhone.trim() }),
      });
      setProvName('');
      setProvPhone('');
      setNotice('ลงทะเบียนพนักงานขับรถขององค์กรเรียบร้อยแล้ว');
      await loadWorkspace();
    } catch (err: any) {
      setErrorMsg(err?.message || 'เพิ่มคนขับไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const reviewMembership = async (id: string, decision: 'APPROVED' | 'REVOKED') => {
    setBusy(true);
    setErrorMsg(null);
    try {
      await orgFetch(`/api/v1/network/org/memberships/${id}/review`, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });
      setNotice(`อัปเดตสิทธิ์ลูกบ้านเป็น ${decision} แล้ว`);
      await loadWorkspace();
    } catch (err: any) {
      setErrorMsg(err?.message || 'อนุมัติสมาชิกไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const downloadCsv = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const csvText = await orgFetch<string>('/api/v1/network/org/reports/funding-utilization?format=csv');
      const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `gozipp-public-funding-${member?.organizationId || 'org'}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      setErrorMsg(err?.message || 'ดาวน์โหลด CSV ไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const createServiceArea = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    try {
      let polygonCoordinates: number[][] | undefined;
      if (newAreaPolygon.trim()) {
        polygonCoordinates = JSON.parse(newAreaPolygon.trim());
      }
      await orgFetch('/api/v1/network/org/service-areas', {
        method: 'POST',
        body: JSON.stringify({
          name: newAreaName.trim(),
          centerLat: parseFloat(newAreaLat),
          centerLng: parseFloat(newAreaLng),
          radiusM: newAreaRadius,
          ...(polygonCoordinates ? { polygonCoordinates } : {}),
        }),
      });
      setNewAreaName('');
      setNewAreaPolygon('');
      setNotice('สร้างพื้นที่ให้บริการ (Service Area) เรียบร้อยแล้ว');
      await loadWorkspace();
    } catch (err: any) {
      setErrorMsg(err?.message || 'สร้างพื้นที่ให้บริการไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const createVehicle = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    try {
      await orgFetch('/api/v1/network/org/vehicles', {
        method: 'POST',
        body: JSON.stringify({
          plate: vehPlate.trim(),
          vehicleType: vehType,
          seatCapacity: vehSeats,
          wheelchairSlots: vehWheelchair,
          ...(vehInsuranceExpiry ? { insuranceExpiryDate: vehInsuranceExpiry } : {}),
        }),
      });
      setVehPlate('');
      setNotice('ลงทะเบียนรถรับส่งเรียบร้อยแล้ว');
      await loadWorkspace();
    } catch (err: any) {
      setErrorMsg(err?.message || 'เพิ่มรถรับส่งไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const verifyVehicle = async (vehicleId: string, decision: 'VERIFIED' | 'SUSPENDED') => {
    setBusy(true);
    setErrorMsg(null);
    try {
      await orgFetch(`/api/v1/network/org/vehicles/${vehicleId}/verify`, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });
      setNotice(`อัปเดตสถานะรถเป็น ${decision} แล้ว`);
      await loadWorkspace();
    } catch (err: any) {
      setErrorMsg(err?.message || 'อัปเดตสถานะรถไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const manualAssign = async (requestId: string) => {
    const targetProviderId = assignTargets[requestId];
    if (!targetProviderId) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await orgFetch(`/api/v1/network/org/requests/${requestId}/assign`, {
        method: 'POST',
        body: JSON.stringify({ providerId: targetProviderId }),
      });
      setNotice('จ่ายงานด้วยตนเองเรียบร้อยแล้ว');
      await loadWorkspace();
    } catch (err: any) {
      setErrorMsg(err?.message || 'จ่ายงานไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const cancelRequestByOrg = async (requestId: string) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      await orgFetch(`/api/v1/network/org/requests/${requestId}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Cancelled via Organization Portal' }),
      });
      setNotice('ยกเลิกคำขอเรียบร้อยแล้ว');
      await loadWorkspace();
    } catch (err: any) {
      setErrorMsg(err?.message || 'ยกเลิกคำขอไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 p-6">
      <div className="max-w-5xl mx-auto space-y-6">
        <header className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <Building2 className="w-6 h-6 text-emerald-400" />
            <div>
              <h1 className="font-bold text-lg text-white">GOZIPP Public — Organization Portal</h1>
              {member ? (
                <p className="text-xs text-emerald-400">
                  {member.username} • {member.role} • Org: {member.organizationId}
                </p>
              ) : (
                <p className="text-xs text-slate-400">ระบบจัดการรถรับส่งสำหรับองค์กร / นิติบุคคล / อปท. (MFA Required)</p>
              )}
            </div>
          </div>
          {isAuthenticated && (
            <div className="flex items-center gap-2">
              <a
                href="/org/wheelchair"
                className="px-3 py-1.5 rounded-xl bg-sky-500/20 border border-sky-500/40 text-sky-300 hover:bg-sky-500/30 text-xs font-bold"
              >
                Hospital Wheelchair Console
              </a>
              <button
                type="button"
                onClick={() => void loadWorkspace()}
                className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold flex items-center gap-1"
              >
                <RefreshCw className="w-3.5 h-3.5" /> รีเฟรช
              </button>
              <button
                type="button"
                onClick={signOut}
                className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold text-slate-300"
              >
                ออกจากระบบ
              </button>
            </div>
          )}
        </header>

        {errorMsg && (
          <div className="bg-red-950/60 border border-red-500/40 text-red-200 rounded-xl p-3 text-xs flex justify-between">
            <span>{errorMsg}</span>
            <button type="button" onClick={() => setErrorMsg(null)}><X className="w-4 h-4" /></button>
          </div>
        )}

        {notice && (
          <div className="bg-emerald-950/60 border border-emerald-500/40 text-emerald-200 rounded-xl p-3 text-xs flex justify-between">
            <span className="flex items-center gap-1.5"><Check className="w-4 h-4 text-emerald-400" /> {notice}</span>
            <button type="button" onClick={() => setNotice(null)}><X className="w-4 h-4" /></button>
          </div>
        )}

        {liveAlertBanner && (
          <div className="bg-amber-950/60 border border-amber-500/50 text-amber-200 rounded-xl p-3 text-xs flex justify-between items-center">
            <span className="flex items-center gap-1.5"><ShieldAlert className="w-4 h-4 text-amber-400" /> {liveAlertBanner}</span>
            <button type="button" onClick={() => setLiveAlertBanner(null)}><X className="w-4 h-4" /></button>
          </div>
        )}

        {!isAuthenticated ? (
          <div className="max-w-md mx-auto bg-slate-900 border border-slate-800 rounded-2xl p-6 space-y-4">
            {step === 'LOGIN' ? (
              <form onSubmit={handleLogin} className="space-y-3">
                <h2 className="font-bold text-base text-white flex items-center gap-2">
                  <Lock className="w-4 h-4 text-emerald-400" /> เข้าสู่ระบบเจ้าหน้าที่องค์กร
                </h2>
                <input
                  placeholder="Username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  required
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2.5 text-sm"
                />
                <input
                  type="password"
                  placeholder="Password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2.5 text-sm"
                />
                <button type="submit" disabled={busy} className="w-full py-2.5 rounded-xl bg-emerald-500 text-slate-950 font-bold text-sm">
                  ดำเนินการต่อ (TOTP MFA)
                </button>
              </form>
            ) : (
              <form onSubmit={handleMfaSubmit} className="space-y-3">
                <h2 className="font-bold text-base text-white">
                  {step === 'MFA_SETUP' ? 'ลงทะเบียน TOTP MFA ครั้งแรก' : 'ยืนยันรหัส 6 หลัก (TOTP MFA)'}
                </h2>
                {step === 'MFA_SETUP' && otpauthUrl && (
                  <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 space-y-1">
                    <div className="text-xs text-slate-400">นำ URI นี้ไปเพิ่มใน Google Authenticator / 1Password:</div>
                    <div className="text-[11px] font-mono break-all text-emerald-300 select-all">{otpauthUrl}</div>
                  </div>
                )}
                <input
                  placeholder="รหัส TOTP 6 หลัก"
                  inputMode="numeric"
                  maxLength={6}
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value)}
                  required
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2.5 text-sm"
                />
                <button type="submit" disabled={busy} className="w-full py-2.5 rounded-xl bg-emerald-500 text-slate-950 font-bold text-sm">
                  ยืนยัน MFA และเข้าสู่ระบบ
                </button>
              </form>
            )}
          </div>
        ) : (
          <div className="space-y-6">
            <div className="flex flex-wrap gap-2 bg-slate-900 p-1.5 rounded-2xl border border-slate-800 text-xs font-bold">
              {([
                ['LIVE', 'ภาพรวมสด & 1669'],
                ['ROUTES', 'พื้นที่ & สายรถ'],
                ['FLEET', 'คนขับ รถ & ลูกบ้าน'],
                ['FUNDING', 'รายงานทุนสนับสนุน (CSV)'],
                ['AUDIT', 'บันทึกตรวจสอบ (Audit)'],
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setActiveTab(key)}
                  className={`px-4 py-2 rounded-xl transition-all ${
                    activeTab === key ? 'bg-emerald-500 text-slate-950' : 'text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {activeTab === 'LIVE' && (
              <div className="grid md:grid-cols-3 gap-4">
                <section className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2">
                  <h2 className="font-bold text-sm text-white">รถที่กำลังปฏิบัติงาน ({liveSnapshot.activeShifts.length})</h2>
                  {liveSnapshot.activeShifts.map((s) => (
                    <div key={s.id} className="bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-xs">
                      <div className="font-bold text-white">{s.display_name}</div>
                      <div className="text-emerald-400">{s.shift_mode} • ผู้โดยสาร {s.boardings_count}</div>
                    </div>
                  ))}
                  {liveSnapshot.activeShifts.length === 0 && <p className="text-xs text-slate-400">ยังไม่มีกะวิ่งเปิดอยู่</p>}
                </section>

                <section className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2">
                  <h2 className="font-bold text-sm text-white">คำขอเรียกรถที่ค้างอยู่ ({liveSnapshot.openRequests.length})</h2>
                  {liveSnapshot.openRequests.map((r) => (
                    <div key={r.id} className="bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-xs space-y-1.5">
                      <div className="font-bold text-white flex justify-between">
                        <span>{r.booking_mode} • {r.status}</span>
                      </div>
                      <div className="text-slate-400">{r.requester_phone} • {r.passenger_count} คน</div>
                      {member?.role !== 'ORG_VIEWER' && (
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {['SCHEDULED', 'DISPATCHING', 'REQUESTED', 'NO_PROVIDER_AVAILABLE'].includes(r.status) && (
                            <>
                              <select
                                value={assignTargets[r.id] || ''}
                                onChange={(e) => setAssignTargets((prev) => ({ ...prev, [r.id]: e.target.value }))}
                                className="flex-1 bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-[11px]"
                              >
                                <option value="">เลือกคนขับจ่ายงานมือ</option>
                                {providers
                                  .filter((p) => p.status === 'ACTIVE' && p.current_status !== 'BUSY')
                                  .map((p) => (
                                    <option key={p.id} value={p.id}>
                                      {p.display_name} ({p.current_status})
                                    </option>
                                  ))}
                              </select>
                              <button
                                type="button"
                                disabled={busy || !assignTargets[r.id]}
                                onClick={() => void manualAssign(r.id)}
                                className="px-2 py-1 rounded-lg bg-emerald-500 text-slate-950 font-bold text-[11px] disabled:opacity-40"
                              >
                                Assign
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void cancelRequestByOrg(r.id)}
                            className="px-2 py-1 rounded-lg bg-red-500/20 text-red-300 font-bold text-[11px]"
                          >
                            ยกเลิก
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                  {liveSnapshot.openRequests.length === 0 && <p className="text-xs text-slate-400">ไม่มีคำขอค้าง</p>}
                </section>

                <section className="bg-slate-900 border border-red-500/30 rounded-2xl p-4 space-y-2">
                  <h2 className="font-bold text-sm text-red-300 flex items-center gap-1.5">
                    <ShieldAlert className="w-4 h-4" /> แจ้งเตือนพิกัด 1669 ({liveSnapshot.recentEmergencyHandoffs.length})
                  </h2>
                  {liveSnapshot.recentEmergencyHandoffs.map((h) => (
                    <div key={h.id} className="bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-xs">
                      <div className="font-bold text-amber-300">{h.handoff_target}</div>
                      <div className="text-slate-400">{h.resolved_address || 'ดูพิกัดฉุกเฉินในพื้นที่โครงการ'}</div>
                    </div>
                  ))}
                  {liveSnapshot.recentEmergencyHandoffs.length === 0 && <p className="text-xs text-slate-400">ไม่มีเหตุการณ์ล่าสุด</p>}
                </section>
              </div>
            )}

            {activeTab === 'ROUTES' && (
              <div className="grid md:grid-cols-2 gap-6">
                <section className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
                  <h2 className="font-bold text-sm text-white flex items-center gap-2">
                    <MapPin className="w-4 h-4 text-emerald-400" /> พื้นที่ให้บริการ ({areas.length})
                  </h2>
                  <div className="space-y-2 max-h-56 overflow-y-auto">
                    {areas.map((a) => (
                      <div key={a.id} className="bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs">
                        <div className="font-bold text-white">{a.name}</div>
                        <div className="text-slate-400">รัศมี {a.radius_m} ม.</div>
                      </div>
                    ))}
                  </div>
                </section>

                <section className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
                  <h2 className="font-bold text-sm text-white flex items-center gap-2">
                    <Navigation className="w-4 h-4 text-emerald-400" /> สายรถรับส่ง ({routes.length})
                  </h2>
                  <div className="space-y-2 max-h-56 overflow-y-auto">
                    {routes.map((r) => (
                      <div key={r.id} className="bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs">
                        <div className="font-bold text-white">{r.code} — {r.name_th}</div>
                        <div className="text-slate-400">{r.route_mode} • ทุก {r.headway_mins} นาที</div>
                      </div>
                    ))}
                  </div>
                </section>

                {member?.role === 'ORG_ADMIN' && (
                  <>
                    <form onSubmit={createServiceArea} className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3 md:col-span-2">
                      <h3 className="font-bold text-sm text-white flex items-center gap-1.5">
                        <Plus className="w-4 h-4 text-emerald-400" /> สร้างพื้นที่ให้บริการ (Circle / GeoJSON Polygon)
                      </h3>
                      <div className="grid md:grid-cols-4 gap-2">
                        <input placeholder="ชื่อพื้นที่/โครงการ" value={newAreaName} onChange={(e) => setNewAreaName(e.target.value)} required className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs" />
                        <input placeholder="Center Lat" value={newAreaLat} onChange={(e) => setNewAreaLat(e.target.value)} required className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs" />
                        <input placeholder="Center Lng" value={newAreaLng} onChange={(e) => setNewAreaLng(e.target.value)} required className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs" />
                        <input type="number" min={50} max={50000} placeholder="รัศมี (ม.)" value={newAreaRadius} onChange={(e) => setNewAreaRadius(Number(e.target.value) || 1500)} className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs" />
                      </div>
                      <input
                        placeholder="Polygon JSON (ถ้ามี) เช่น [[13.61,100.71],[13.62,100.71],[13.62,100.72]]"
                        value={newAreaPolygon}
                        onChange={(e) => setNewAreaPolygon(e.target.value)}
                        className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs font-mono"
                      />
                      <button type="submit" disabled={busy} className="px-4 py-2 rounded-xl bg-emerald-500 text-slate-950 font-bold text-xs">
                        บันทึกพื้นที่ให้บริการ
                      </button>
                    </form>

                    <form onSubmit={createRoute} className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
                      <h3 className="font-bold text-sm text-white flex items-center gap-1.5">
                        <Plus className="w-4 h-4 text-emerald-400" /> สร้างสายรถรับส่งใหม่
                      </h3>
                      <select value={areaId} onChange={(e) => setAreaId(e.target.value)} required className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs">
                        <option value="">เลือก Service Area</option>
                        {areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                      </select>
                      <div className="grid grid-cols-2 gap-2">
                        <input placeholder="รหัสสาย (LOOP-A)" value={routeCode} onChange={(e) => setRouteCode(e.target.value)} required className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs" />
                        <select value={routeMode} onChange={(e) => setRouteMode(e.target.value as any)} className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs">
                          <option value="FIXED_LOOP">FIXED_LOOP</option>
                          <option value="POINT_TO_POINT">POINT_TO_POINT</option>
                          <option value="FLEX_ZONE">FLEX_ZONE</option>
                        </select>
                      </div>
                      <input placeholder="ชื่อสายรถ" value={routeNameTh} onChange={(e) => setRouteNameTh(e.target.value)} required className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs" />
                      <input type="number" min={3} max={240} value={headwayMins} onChange={(e) => setHeadwayMins(Number(e.target.value) || 15)} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs" />
                      <button type="submit" disabled={busy} className="w-full py-2.5 rounded-xl bg-emerald-500 text-slate-950 font-bold text-xs">สร้างสายรถ</button>
                    </form>

                    <form onSubmit={addStop} className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
                      <h3 className="font-bold text-sm text-white flex items-center gap-1.5">
                        <Plus className="w-4 h-4 text-emerald-400" /> เพิ่มป้ายหยุดรถในสาย
                      </h3>
                      <select value={stopRouteId} onChange={(e) => setStopRouteId(e.target.value)} required className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs">
                        <option value="">เลือกสายรถ</option>
                        {routes.map((r) => <option key={r.id} value={r.id}>{r.code}: {r.name_th}</option>)}
                      </select>
                      <div className="grid grid-cols-2 gap-2">
                        <input type="number" min={1} value={stopSeq} onChange={(e) => setStopSeq(Number(e.target.value) || 1)} className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs" />
                        <input type="number" min={10} max={500} value={geofenceRadiusM} onChange={(e) => setGeofenceRadiusM(Number(e.target.value) || 60)} className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs" />
                      </div>
                      <input placeholder="ชื่อป้ายจอด" value={stopNameTh} onChange={(e) => setStopNameTh(e.target.value)} required className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs" />
                      <div className="grid grid-cols-2 gap-2">
                        <input value={stopLat} onChange={(e) => setStopLat(e.target.value)} className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs" />
                        <input value={stopLng} onChange={(e) => setStopLng(e.target.value)} className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs" />
                      </div>
                      <label className="flex items-center gap-2 text-xs text-slate-300">
                        <input type="checkbox" checked={isAccessible} onChange={(e) => setIsAccessible(e.target.checked)} /> จุดจอดรองรับรถเข็น
                      </label>
                      <button type="submit" disabled={busy} className="w-full py-2.5 rounded-xl bg-emerald-500 text-slate-950 font-bold text-xs">เพิ่มป้ายจอด</button>
                    </form>
                  </>
                )}
              </div>
            )}

            {activeTab === 'FLEET' && (
              <div className="grid md:grid-cols-2 gap-6">
                <section className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
                  <h2 className="font-bold text-sm text-white">พนักงานขับรถโครงการ ({providers.length})</h2>
                  <div className="space-y-2 max-h-56 overflow-y-auto">
                    {providers.map((p) => (
                      <div key={p.id} className="bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs flex justify-between">
                        <div>
                          <div className="font-bold text-white">{p.display_name}</div>
                          <div className="text-slate-400">{p.phone} • {p.current_status}</div>
                        </div>
                        <span className="text-emerald-400 font-bold">{p.status}</span>
                      </div>
                    ))}
                  </div>
                  {member?.role === 'ORG_ADMIN' && (
                    <form onSubmit={createProvider} className="pt-2 border-t border-slate-800 space-y-2">
                      <input placeholder="ชื่อคนขับโครงการ" value={provName} onChange={(e) => setProvName(e.target.value)} required className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs" />
                      <input placeholder="เบอร์โทร (08xxxxxxxx)" value={provPhone} onChange={(e) => setProvPhone(e.target.value)} required className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs" />
                      <button type="submit" disabled={busy} className="w-full py-2 rounded-xl bg-emerald-500 text-slate-950 font-bold text-xs">ลงทะเบียนคนขับใหม่</button>
                    </form>
                  )}
                </section>

                <section className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
                  <h2 className="font-bold text-sm text-white flex items-center gap-1.5">
                    <Users className="w-4 h-4 text-emerald-400" /> สมาชิกลูกบ้าน ({memberships.length})
                  </h2>
                  <div className="space-y-2 max-h-72 overflow-y-auto">
                    {memberships.map((m) => (
                      <div key={m.id} className="bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs flex items-center justify-between gap-2">
                        <div>
                          <div className="font-bold text-white">ห้อง/บ้าน: {m.unit_or_household}</div>
                          <div className="text-slate-400">{m.member_code || 'ไม่มีรหัสบัตร'} • {m.verification_status}</div>
                        </div>
                        <div className="flex gap-1.5">
                          <button type="button" disabled={busy || m.verification_status === 'APPROVED'} onClick={() => void reviewMembership(m.id, 'APPROVED')} className="px-2.5 py-1 rounded-lg bg-emerald-500/20 text-emerald-300 font-bold disabled:opacity-40">
                            อนุมัติ
                          </button>
                          <button type="button" disabled={busy || m.verification_status === 'REVOKED'} onClick={() => void reviewMembership(m.id, 'REVOKED')} className="px-2.5 py-1 rounded-lg bg-red-500/20 text-red-300 font-bold disabled:opacity-40">
                            ระงับ
                          </button>
                        </div>
                      </div>
                    ))}
                    {memberships.length === 0 && <p className="text-xs text-slate-400">ยังไม่มีคำขอลงทะเบียนลูกบ้าน</p>}
                  </div>
                </section>

                <section className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3 md:col-span-2">
                  <h2 className="font-bold text-sm text-white">ยานพาหนะประจำองค์กร ({vehicles.length})</h2>
                  <div className="grid md:grid-cols-2 gap-2 max-h-56 overflow-y-auto">
                    {vehicles.map((v) => (
                      <div key={v.id} className="bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs flex items-center justify-between gap-2">
                        <div>
                          <div className="font-bold text-white">{v.plate} • {v.vehicle_type}</div>
                          <div className="text-slate-400">
                            {v.seat_capacity} ที่นั่ง • วีลแชร์ {v.wheelchair_slots} • {v.verification_status}
                          </div>
                        </div>
                        {member?.role === 'ORG_ADMIN' && (
                          <div className="flex gap-1.5">
                            <button type="button" disabled={busy || v.verification_status === 'VERIFIED'} onClick={() => void verifyVehicle(v.id, 'VERIFIED')} className="px-2 py-1 rounded-lg bg-emerald-500/20 text-emerald-300 font-bold disabled:opacity-40">
                              Verify
                            </button>
                            <button type="button" disabled={busy || v.verification_status === 'SUSPENDED'} onClick={() => void verifyVehicle(v.id, 'SUSPENDED')} className="px-2 py-1 rounded-lg bg-red-500/20 text-red-300 font-bold disabled:opacity-40">
                              ระงับ
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                    {vehicles.length === 0 && <p className="text-xs text-slate-400">ยังไม่มีรถรับส่งที่ลงทะเบียน</p>}
                  </div>
                  {member?.role === 'ORG_ADMIN' && (
                    <form onSubmit={createVehicle} className="pt-2 border-t border-slate-800 grid md:grid-cols-5 gap-2">
                      <input placeholder="ทะเบียนรถ" value={vehPlate} onChange={(e) => setVehPlate(e.target.value)} required className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs" />
                      <select value={vehType} onChange={(e) => setVehType(e.target.value as any)} className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs">
                        <option value="EV_GOLF_SHUTTLE">EV_GOLF_SHUTTLE</option>
                        <option value="VAN">VAN</option>
                        <option value="MINIBUS">MINIBUS</option>
                        <option value="SEDAN">SEDAN</option>
                        <option value="WHEELCHAIR_VAN">WHEELCHAIR_VAN</option>
                      </select>
                      <input type="number" min={1} max={60} placeholder="ที่นั่ง" value={vehSeats} onChange={(e) => setVehSeats(Number(e.target.value) || 4)} className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs" />
                      <input type="number" min={0} max={10} placeholder="ช่องวีลแชร์" value={vehWheelchair} onChange={(e) => setVehWheelchair(Number(e.target.value) || 0)} className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs" />
                      <button type="submit" disabled={busy} className="py-2 rounded-xl bg-emerald-500 text-slate-950 font-bold text-xs">เพิ่มรถ</button>
                      <input type="date" aria-label="วันหมดอายุประกัน" value={vehInsuranceExpiry} onChange={(e) => setVehInsuranceExpiry(e.target.value)} className="md:col-span-2 bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-300" />
                    </form>
                  )}
                </section>
              </div>
            )}

            {activeTab === 'FUNDING' && fundingReport && (
              <section className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="font-bold text-base text-white">รายงานการใช้งบสนับสนุนโครงการ (30 วันล่าสุด)</h2>
                    <p className="text-xs text-emerald-400">โมเดลค่าบริการ: ฟรี 0 บาทสำหรับประชาชน (องค์กรสนับสนุน)</p>
                  </div>
                  <button type="button" disabled={busy} onClick={downloadCsv} className="px-4 py-2 rounded-xl bg-emerald-500 text-slate-950 font-bold text-xs">
                    ดาวน์โหลด CSV
                  </button>
                </div>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
                  <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                    <div className="text-slate-400">เที่ยวสำเร็จ (On-Demand)</div>
                    <div className="text-xl font-black text-white mt-1">{fundingReport.completedRequests}</div>
                  </div>
                  <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                    <div className="text-slate-400">ผู้โดยสารรถวน (Boardings)</div>
                    <div className="text-xl font-black text-emerald-400 mt-1">{fundingReport.totalShiftBoardings}</div>
                  </div>
                  <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                    <div className="text-slate-400">ป้ายที่ผ่านทั้งหมด</div>
                    <div className="text-xl font-black text-white mt-1">{fundingReport.totalStopsVisited}</div>
                  </div>
                  <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                    <div className="text-slate-400">เวลารอเฉลี่ย</div>
                    <div className="text-xl font-black text-white mt-1">{fundingReport.avgWaitSeconds}s</div>
                  </div>
                </div>
              </section>
            )}

            {activeTab === 'AUDIT' && (
              <section className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-3">
                <h2 className="font-bold text-base text-white">บันทึกตรวจสอบระดับองค์กร (Tenant Audit Logs)</h2>
                <div className="space-y-2 max-h-96 overflow-y-auto">
                  {auditLogs.map((log) => (
                    <div key={log.id} className="bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs flex flex-wrap justify-between gap-2">
                      <div>
                        <span className="font-bold text-emerald-400">{log.action}</span>
                        <span className="text-slate-400"> • {log.entity_type} ({log.entity_id || '—'})</span>
                      </div>
                      <span className="text-slate-500 font-mono">{log.created_at}</span>
                    </div>
                  ))}
                  {auditLogs.length === 0 && <p className="text-xs text-slate-400">ยังไม่มีรายการบันทึกในองค์กร</p>}
                </div>
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
