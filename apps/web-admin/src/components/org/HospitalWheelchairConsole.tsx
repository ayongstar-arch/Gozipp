'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { io } from 'socket.io-client';
import {
  Accessibility,
  AlertTriangle,
  ArrowLeft,
  BarChart3,
  Building2,
  Check,
  QrCode,
  RefreshCw,
  ShieldAlert,
  UserPlus,
  Users,
  X,
} from 'lucide-react';

async function hwOrgFetch<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-client-platform': 'web',
    ...((init.headers as Record<string, string>) || {}),
  };
  const res = await fetch(path, { ...init, headers, credentials: 'include' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.message || `HTTP ${res.status}`) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return data as T;
}

export default function HospitalWheelchairConsole() {
  const [tab, setTab] = useState<
    'DISPATCH' | 'TOPOLOGY' | 'STAFF' | 'WHEELCHAIRS' | 'REPORTS'
  >('DISPATCH');
  const [board, setBoard] = useState<{
    openRequests: any[];
    alerts: any[];
    staffList: any[];
    assetSummary: any[];
    zones: any[];
  }>({ openRequests: [], alerts: [], staffList: [], assetSummary: [], zones: [] });
  const [topology, setTopology] = useState<{
    buildings: any[];
    floors: any[];
    zones: any[];
    pickupPoints: any[];
  }>({ buildings: [], floors: [], zones: [], pickupPoints: [] });
  const [staffAdminList, setStaffAdminList] = useState<any[]>([]);
  const [assets, setAssets] = useState<any[]>([]);
  const [report, setReport] = useState<any>(null);

  const [zoneFilter, setZoneFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  // Manual assign / cancel state
  const [assignStaffByReq, setAssignStaffByReq] = useState<Record<string, string>>({});
  const [reasonByReq, setReasonByReq] = useState<Record<string, string>>({});

  // Staff-assisted desk form
  const [deskPickupPointId, setDeskPickupPointId] = useState('');
  const [deskDestPointId, setDeskDestPointId] = useState('');
  const [deskServiceMode, setDeskServiceMode] = useState<
    'STAFF_ONLY' | 'WHEELCHAIR_AND_STAFF' | 'PERSONAL_CHAIR_ASSIST'
  >('WHEELCHAIR_AND_STAFF');
  const [deskPriority, setDeskPriority] = useState<'NORMAL' | 'URGENT'>('NORMAL');
  const [deskWheelchairType, setDeskWheelchairType] = useState<
    'STANDARD' | 'BARIATRIC' | 'RECLINING' | 'OXYGEN_EQUIPPED'
  >('STANDARD');
  const [deskPatientLabel, setDeskPatientLabel] = useState('');
  const [deskPatientPhone, setDeskPatientPhone] = useState('');

  // Topology forms
  const [bldCode, setBldCode] = useState('');
  const [bldName, setBldName] = useState('');
  const [flrBuildingId, setFlrBuildingId] = useState('');
  const [flrNumber, setFlrNumber] = useState(1);
  const [flrLabel, setFlrLabel] = useState('');
  const [znBuildingId, setZnBuildingId] = useState('');
  const [znFloorId, setZnFloorId] = useState('');
  const [znCode, setZnCode] = useState('');
  const [znName, setZnName] = useState('');
  const [znSlaSec, setZnSlaSec] = useState(300);
  const [ptZoneId, setPtZoneId] = useState('');
  const [ptCode, setPtCode] = useState('');
  const [ptLabel, setPtLabel] = useState('');
  const [generatedQrInfo, setGeneratedQrInfo] = useState<{
    label: string;
    qrToken: string;
  } | null>(null);

  // Staff Admin form
  const [stEmpCode, setStEmpCode] = useState('');
  const [stName, setStName] = useState('');
  const [stPhone, setStPhone] = useState('');
  const [stDept, setStDept] = useState('');
  const [stActivate, setStActivate] = useState(true);
  const [lastSetupToken, setLastSetupToken] = useState<{
    displayName: string;
    phone: string;
    token: string;
  } | null>(null);

  // Asset form
  const [asCode, setAsCode] = useState('');
  const [asType, setAsType] = useState<
    'STANDARD' | 'BARIATRIC' | 'RECLINING' | 'OXYGEN_EQUIPPED'
  >('STANDARD');
  const [asHomeZoneId, setAsHomeZoneId] = useState('');

  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [authRequired, setAuthRequired] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const [b, t, s, a, r] = await Promise.all([
        hwOrgFetch('/api/v1/hospital-wheelchair/supervisor/board'),
        hwOrgFetch('/api/v1/hospital-wheelchair/admin/topology'),
        hwOrgFetch('/api/v1/hospital-wheelchair/admin/staff').catch(() => []),
        hwOrgFetch('/api/v1/hospital-wheelchair/admin/wheelchairs').catch(() => []),
        hwOrgFetch('/api/v1/hospital-wheelchair/admin/reports/sla').catch(() => null),
      ]);
      setBoard(b);
      setTopology(t);
      setStaffAdminList(Array.isArray(s) ? s : []);
      setAssets(Array.isArray(a) ? a : []);
      setReport(r);
      setAuthRequired(false);

      if (!deskPickupPointId && t?.pickupPoints?.[0]?.id) {
        setDeskPickupPointId(t.pickupPoints[0].id);
      }
      if (!flrBuildingId && t?.buildings?.[0]?.id) setFlrBuildingId(t.buildings[0].id);
      if (!znBuildingId && t?.buildings?.[0]?.id) setZnBuildingId(t.buildings[0].id);
      if (!znFloorId && t?.floors?.[0]?.id) setZnFloorId(t.floors[0].id);
      if (!ptZoneId && t?.zones?.[0]?.id) setPtZoneId(t.zones[0].id);
      if (!asHomeZoneId && t?.zones?.[0]?.id) setAsHomeZoneId(t.zones[0].id);
    } catch (err: any) {
      const needsAuth = err?.status === 401 || err?.status === 403;
      setAuthRequired(needsAuth);
      setErrorMsg(
        needsAuth
          ? 'กรุณาเข้าสู่ระบบ /org พร้อมยืนยัน MFA ก่อนเข้าใช้งาน Hospital Wheelchair Console'
          : err?.message
            ? `ไม่สามารถเชื่อมต่อข้อมูลได้ (${err.message}) — กรุณาตรวจสอบการเข้าสู่ระบบ /org (MFA) หรือสถานะเซิร์ฟเวอร์ API`
            : 'กรุณาเข้าสู่ระบบ /org พร้อมยืนยัน MFA ก่อนเข้าใช้งาน Hospital Wheelchair Console',
      );
    } finally {
      setLoading(false);
    }
  }, [deskPickupPointId, flrBuildingId, znBuildingId, znFloorId, ptZoneId, asHomeZoneId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    const wsBase = process.env.NEXT_PUBLIC_SOCKET_URL || process.env.NEXT_PUBLIC_API_URL || '';
    const socket = io(`${wsBase}/network`, {
      withCredentials: true,
      transports: ['websocket', 'polling'],
    });
    socket.on('hospital.request.updated', () => void loadAll());
    socket.on('hospital.alert.supervisor', (evt: any) => {
      setNotice(`แจ้งเตือน Supervisor: ${evt?.kind || 'ALERT'} (Request ${evt?.requestId || ''})`);
      void loadAll();
    });
    socket.on('hospital.staff.revoked', () => void loadAll());
    return () => {
      socket.disconnect();
    };
  }, [loadAll]);

  const handleDeskRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    try {
      await hwOrgFetch('/api/v1/hospital-wheelchair/supervisor/requests', {
        method: 'POST',
        body: JSON.stringify({
          pickupPointId: deskPickupPointId,
          destinationPointId: deskDestPointId || undefined,
          serviceMode: deskServiceMode,
          priority: deskPriority,
          requestedWheelchairType: deskWheelchairType,
          patientDisplayLabel: deskPatientLabel.trim(),
          patientPhone: deskPatientPhone.trim() || undefined,
        }),
      });
      setDeskPatientLabel('');
      setDeskPatientPhone('');
      setNotice('สร้างคำขอแทนผู้ป่วยและเริ่มจัดสรรงานเรียบร้อยแล้ว');
      await loadAll();
    } catch (err: any) {
      setErrorMsg(err?.message || 'สร้างคำขอไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const handleManualAssign = async (requestId: string) => {
    const staffId = assignStaffByReq[requestId];
    const reason = (reasonByReq[requestId] || '').trim();
    if (!staffId || reason.length < 3) {
      setErrorMsg('ต้องเลือกพนักงานและระบุเหตุผลอย่างน้อย 3 ตัวอักษรเพื่อบันทึก Audit Log');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      await hwOrgFetch(`/api/v1/hospital-wheelchair/supervisor/requests/${requestId}/assign`, {
        method: 'POST',
        body: JSON.stringify({ staffId, reason }),
      });
      setReasonByReq((prev) => ({ ...prev, [requestId]: '' }));
      setNotice('มอบหมายงานด้วยตนเองและบันทึก Audit Log เรียบร้อย');
      await loadAll();
    } catch (err: any) {
      setErrorMsg(err?.message || 'มอบหมายงานไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const handleSupervisorCancel = async (requestId: string) => {
    const reason = (reasonByReq[requestId] || '').trim();
    if (reason.length < 3) {
      setErrorMsg('ต้องระบุเหตุผลการยกเลิกอย่างน้อย 3 ตัวอักษรเพื่อบันทึก Audit Log');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      await hwOrgFetch(`/api/v1/hospital-wheelchair/supervisor/requests/${requestId}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason }),
      });
      setReasonByReq((prev) => ({ ...prev, [requestId]: '' }));
      setNotice('ยกเลิกคำขอและบันทึก Audit Log เรียบร้อย');
      await loadAll();
    } catch (err: any) {
      setErrorMsg(err?.message || 'ยกเลิกคำขอไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateBuilding = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    try {
      await hwOrgFetch('/api/v1/hospital-wheelchair/admin/topology/buildings', {
        method: 'POST',
        body: JSON.stringify({ code: bldCode.trim(), name: bldName.trim() }),
      });
      setBldCode('');
      setBldName('');
      setNotice('เพิ่มอาคารสำเร็จ');
      await loadAll();
    } catch (err: any) {
      setErrorMsg(err?.message || 'เพิ่มอาคารไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateFloor = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    try {
      await hwOrgFetch('/api/v1/hospital-wheelchair/admin/topology/floors', {
        method: 'POST',
        body: JSON.stringify({
          buildingId: flrBuildingId,
          floorNumber: Number(flrNumber),
          label: flrLabel.trim(),
        }),
      });
      setFlrLabel('');
      setNotice('เพิ่มชั้นสำเร็จ');
      await loadAll();
    } catch (err: any) {
      setErrorMsg(err?.message || 'เพิ่มชั้นไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateZone = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    try {
      await hwOrgFetch('/api/v1/hospital-wheelchair/admin/topology/zones', {
        method: 'POST',
        body: JSON.stringify({
          buildingId: znBuildingId,
          floorId: znFloorId,
          zoneCode: znCode.trim(),
          name: znName.trim(),
          slaTargetSeconds: Number(znSlaSec),
        }),
      });
      setZnCode('');
      setZnName('');
      setNotice('เพิ่ม Service Zone สำเร็จ');
      await loadAll();
    } catch (err: any) {
      setErrorMsg(err?.message || 'เพิ่มโซนไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const handleCreatePickupPoint = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await hwOrgFetch(
        '/api/v1/hospital-wheelchair/admin/topology/pickup-points',
        {
          method: 'POST',
          body: JSON.stringify({
            zoneId: ptZoneId,
            pointCode: ptCode.trim(),
            label: ptLabel.trim(),
            isDestinationAllowed: true,
          }),
        },
      );
      setPtCode('');
      setPtLabel('');
      if (res?.qrToken) {
        setGeneratedQrInfo({ label: res.label, qrToken: res.qrToken });
      }
      setNotice('สร้างจุดรับและรหัส QR เรียบร้อย');
      await loadAll();
    } catch (err: any) {
      setErrorMsg(err?.message || 'สร้างจุดรับไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const handleRegenerateQr = async (pointId: string) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await hwOrgFetch(
        `/api/v1/hospital-wheelchair/admin/topology/pickup-points/${pointId}/regenerate-qr`,
        { method: 'POST', body: '{}' },
      );
      setGeneratedQrInfo({ label: res.label, qrToken: res.qrToken });
      setNotice('ออกรหัส QR จุดรับใหม่เรียบร้อย');
      await loadAll();
    } catch (err: any) {
      setErrorMsg(err?.message || 'ออกรหัส QR ใหม่ไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await hwOrgFetch('/api/v1/hospital-wheelchair/admin/staff', {
        method: 'POST',
        body: JSON.stringify({
          employeeCode: stEmpCode.trim(),
          displayName: stName.trim(),
          phone: stPhone.trim(),
          department: stDept.trim(),
          activateImmediately: stActivate,
        }),
      });
      setStEmpCode('');
      setStName('');
      setStPhone('');
      setStDept('');
      if (res?.initialSetupToken) {
        setLastSetupToken({
          displayName: res.displayName,
          phone: res.phone,
          token: res.initialSetupToken,
        });
      }
      setNotice('เพิ่มบัญชีพนักงานโรงพยาบาลเรียบร้อย');
      await loadAll();
    } catch (err: any) {
      setErrorMsg(err?.message || 'เพิ่มพนักงานไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateStaffStatus = async (
    staffId: string,
    status: 'PENDING' | 'ACTIVE' | 'SUSPENDED' | 'INACTIVE',
  ) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      await hwOrgFetch(`/api/v1/hospital-wheelchair/admin/staff/${staffId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status, reason: `ADMIN_SET_${status}` }),
      });
      setNotice(`อัปเดตสถานะพนักงานเป็น ${status} แล้ว`);
      await loadAll();
    } catch (err: any) {
      setErrorMsg(err?.message || 'อัปเดตสถานะพนักงานไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateAsset = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    try {
      await hwOrgFetch('/api/v1/hospital-wheelchair/admin/wheelchairs', {
        method: 'POST',
        body: JSON.stringify({
          assetCode: asCode.trim(),
          wheelchairType: asType,
          homeZoneId: asHomeZoneId || undefined,
        }),
      });
      setAsCode('');
      setNotice('เพิ่มทะเบียนรถเข็นสำเร็จ');
      await loadAll();
    } catch (err: any) {
      setErrorMsg(err?.message || 'เพิ่มรถเข็นไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateAssetStatus = async (
    assetId: string,
    status: 'AVAILABLE' | 'MAINTENANCE' | 'RETIRED',
  ) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      await hwOrgFetch(`/api/v1/hospital-wheelchair/admin/wheelchairs/${assetId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      setNotice(`อัปเดตสถานะรถเข็นเป็น ${status} แล้ว`);
      await loadAll();
    } catch (err: any) {
      setErrorMsg(err?.message || 'เปลี่ยนสถานะรถเข็นไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const filteredRequests = (board.openRequests || []).filter((r) => {
    if (zoneFilter && r.pickup_zone_name !== zoneFilter) return false;
    if (statusFilter && r.status !== statusFilter) return false;
    return true;
  });

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <div className="max-w-7xl mx-auto p-6 space-y-5">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
          <div className="flex items-center gap-3">
            <Accessibility className="w-7 h-7 text-emerald-400" />
            <div>
              <h1 className="font-extrabold text-xl text-white">
                Hospital Wheelchair Service — Supervisor &amp; Admin Console
              </h1>
              <p className="text-xs text-slate-400">
                Hybrid Indoor Dispatch • Multi-Tenant RLS • Closed Staff Registry
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <a
              href="/org"
              className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-100 no-underline border border-slate-700 text-xs font-bold inline-flex items-center gap-1"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> กลับ Organization Portal
            </a>
            <button
              type="button"
              onClick={() => void loadAll()}
              className="px-3 py-1.5 rounded-xl bg-emerald-500 text-slate-950 border-0 cursor-pointer text-xs font-extrabold inline-flex items-center gap-1"
            >
              <RefreshCw className="w-3.5 h-3.5" /> รีเฟรชข้อมูลสด
            </button>
          </div>
        </header>

        {(authRequired || errorMsg) && (
          <div
            role="alert"
            className="bg-amber-950/70 border border-amber-500/60 text-amber-100 rounded-xl p-3.5 text-xs flex flex-wrap justify-between items-center gap-3"
          >
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
              <span>
                {errorMsg ||
                  'กรุณาเข้าสู่ระบบ /org พร้อมยืนยัน MFA ก่อนเข้าใช้งาน Hospital Wheelchair Console'}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <a
                href="/org"
                className="px-3 py-1.5 rounded-lg bg-emerald-500 text-slate-950 font-extrabold no-underline"
              >
                ไปหน้าเข้าสู่ระบบ /org (MFA)
              </a>
              {!authRequired && (
                <button
                  type="button"
                  onClick={() => setErrorMsg(null)}
                  className="bg-transparent border-0 text-current cursor-pointer p-1"
                  aria-label="ปิดการแจ้งเตือน"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        )}

        {notice && (
          <div className="bg-emerald-950/70 border border-emerald-500/50 text-emerald-200 rounded-xl p-3 text-xs flex justify-between items-center">
            <span className="flex items-center gap-1.5">
              <Check className="w-4 h-4 text-emerald-400" /> {notice}
            </span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="bg-transparent border-0 text-current cursor-pointer p-1"
              aria-label="ปิดข้อความ"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        <div className="flex flex-wrap gap-2 bg-slate-900 p-1.5 rounded-2xl border border-slate-800 text-xs font-bold">
          {([
            ['DISPATCH', 'Supervisor Live Dispatch'],
            ['TOPOLOGY', 'อาคาร / โซน & QR จุดรับ'],
            ['STAFF', 'บัญชีพนักงาน (Closed Registry)'],
            ['WHEELCHAIRS', 'ทะเบียนรถเข็น'],
            ['REPORTS', 'รายงาน SLA & ประวัติบริการ'],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={`px-4 py-2 rounded-xl border-0 cursor-pointer transition-all ${
                tab === key
                  ? 'bg-emerald-500 text-slate-950 font-extrabold'
                  : 'bg-slate-900 text-slate-200 hover:bg-slate-800 hover:text-white'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {tab === 'DISPATCH' && (
          <div className="space-y-5">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
                <div className="text-xs text-slate-400">คำขอค้างอยู่ในคิว</div>
                <div className="text-2xl font-extrabold text-white mt-1">
                  {board.openRequests.length}
                </div>
              </div>
              <div className="bg-slate-900 border border-amber-500/40 rounded-2xl p-4">
                <div className="text-xs text-amber-300">งานต้องแทรกแซง / SLA Alert</div>
                <div className="text-2xl font-extrabold text-amber-400 mt-1">
                  {board.alerts.length}
                </div>
              </div>
              <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
                <div className="text-xs text-slate-400">พนักงาน Online</div>
                <div className="text-2xl font-extrabold text-emerald-400 mt-1">
                  {board.staffList.filter((s) => s.is_online).length}
                </div>
              </div>
              <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
                <div className="text-xs text-slate-400">รถเข็นพร้อมใช้งาน (AVAILABLE)</div>
                <div className="text-2xl font-extrabold text-sky-400 mt-1">
                  {board.assetSummary.find((a) => a.status === 'AVAILABLE')?.count || 0}
                </div>
              </div>
            </div>

            <div className="grid lg:grid-cols-3 gap-5">
              {/* Column 1: Escalation & Staff-Assisted Desk */}
              <div className="space-y-4">
                <section className="bg-slate-900 border border-amber-500/40 rounded-2xl p-4 space-y-2.5">
                  <h2 className="font-bold text-sm text-amber-300 flex items-center gap-1.5">
                    <ShieldAlert className="w-4 h-4" /> คิวเร่งด่วน / SAFETY_HOLD / ไม่มีพนักงาน ({board.alerts.length})
                  </h2>
                  {board.alerts.map((a) => (
                    <div
                      key={a.id}
                      className="bg-slate-950 border border-amber-500/40 rounded-xl p-3 text-xs space-y-1"
                    >
                      <div className="font-bold text-white flex justify-between">
                        <span>{a.status}</span>
                        <span className="text-amber-400">รอ {a.waitSeconds}s</span>
                      </div>
                      <div className="text-slate-300">
                        {a.pickup_zone_name} • {a.pickup_label}
                      </div>
                      {a.safety_hold_reason && (
                        <div className="text-red-300">Safety Hold: {a.safety_hold_reason}</div>
                      )}
                    </div>
                  ))}
                  {board.alerts.length === 0 && (
                    <p className="text-xs text-slate-400">ไม่มีงานค้างที่ต้องแทรกแซง</p>
                  )}
                </section>

                <form
                  onSubmit={handleDeskRequest}
                  className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2.5"
                >
                  <h2 className="font-bold text-sm text-white flex items-center gap-1.5">
                    <UserPlus className="w-4 h-4 text-emerald-400" /> สร้างคำขอแทนผู้ป่วย (Nurse Desk)
                  </h2>
                  <select
                    required
                    value={deskPickupPointId}
                    onChange={(e) => setDeskPickupPointId(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs"
                  >
                    <option value="">เลือกจุดรับ</option>
                    {topology.pickupPoints.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.zone_code}: {p.label} ({p.point_code})
                      </option>
                    ))}
                  </select>
                  <select
                    value={deskDestPointId}
                    onChange={(e) => setDeskDestPointId(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs"
                  >
                    <option value="">เลือกจุดส่ง (ไม่บังคับ)</option>
                    {topology.pickupPoints.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.zone_code}: {p.label}
                      </option>
                    ))}
                  </select>
                  <div className="grid grid-cols-2 gap-2">
                    <select
                      value={deskServiceMode}
                      onChange={(e) => setDeskServiceMode(e.target.value as any)}
                      className="bg-slate-950 border border-slate-800 rounded-xl px-2 py-2 text-xs"
                    >
                      <option value="WHEELCHAIR_AND_STAFF">รถเข็น + พนักงาน</option>
                      <option value="STAFF_ONLY">เฉพาะพนักงาน</option>
                      <option value="PERSONAL_CHAIR_ASSIST">รถเข็นส่วนตัว</option>
                    </select>
                    <select
                      value={deskPriority}
                      onChange={(e) => setDeskPriority(e.target.value as any)}
                      className="bg-slate-950 border border-slate-800 rounded-xl px-2 py-2 text-xs"
                    >
                      <option value="NORMAL">NORMAL</option>
                      <option value="URGENT">URGENT (ตามกฎ รพ.)</option>
                    </select>
                  </div>
                  <select
                    value={deskWheelchairType}
                    onChange={(e) => setDeskWheelchairType(e.target.value as any)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs"
                  >
                    <option value="STANDARD">STANDARD</option>
                    <option value="BARIATRIC">BARIATRIC</option>
                    <option value="RECLINING">RECLINING</option>
                    <option value="OXYGEN_EQUIPPED">OXYGEN_EQUIPPED</option>
                  </select>
                  <input
                    required
                    placeholder="ชื่อเรียกผู้รับบริการ / จุดสังเกต"
                    value={deskPatientLabel}
                    onChange={(e) => setDeskPatientLabel(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs"
                  />
                  <input
                    placeholder="เบอร์โทรติดต่อ (ไม่บังคับ)"
                    value={deskPatientPhone}
                    onChange={(e) => setDeskPatientPhone(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs"
                  />
                  <button
                    type="submit"
                    disabled={busy || !deskPickupPointId}
                    className="w-full py-2.5 rounded-xl bg-emerald-500 text-slate-950 font-extrabold text-xs"
                  >
                    ส่งคำขอเข้า Hybrid Dispatch
                  </button>
                </form>
              </div>

              {/* Column 2: Active Requests & Manual Controls */}
              <div className="space-y-3">
                <div className="flex gap-2">
                  <select
                    value={zoneFilter}
                    onChange={(e) => setZoneFilter(e.target.value)}
                    className="flex-1 bg-slate-900 border border-slate-800 rounded-xl px-2.5 py-2 text-xs"
                  >
                    <option value="">ทุก Zone</option>
                    {board.zones.map((z) => (
                      <option key={z.id} value={z.name}>
                        {z.name}
                      </option>
                    ))}
                  </select>
                  <select
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                    className="flex-1 bg-slate-900 border border-slate-800 rounded-xl px-2.5 py-2 text-xs"
                  >
                    <option value="">ทุกสถานะที่เปิดอยู่</option>
                    <option value="REQUESTED">REQUESTED</option>
                    <option value="OFFERED">OFFERED</option>
                    <option value="NEEDS_SUPERVISOR">NEEDS_SUPERVISOR</option>
                    <option value="SAFETY_HOLD">SAFETY_HOLD</option>
                    <option value="ACCEPTED">ACCEPTED</option>
                    <option value="IN_SERVICE">IN_SERVICE</option>
                  </select>
                </div>

                {filteredRequests.map((r) => (
                  <div
                    key={r.id}
                    className="bg-slate-900 border border-slate-800 rounded-2xl p-3.5 text-xs space-y-2"
                  >
                    <div className="flex items-center justify-between font-bold">
                      <span className="text-emerald-400">
                        {r.status} • {r.priority}
                      </span>
                      <span className="text-slate-400">รอ {r.waitSeconds}s</span>
                    </div>
                    <div className="text-white font-semibold">
                      {r.pickup_zone_name} • {r.pickup_label} →{' '}
                      {r.destination_label || r.destination_point_label || 'แจ้งหน้างาน'}
                    </div>
                    <div className="text-slate-300">
                      ผู้รับบริการ: {r.patient_display_label} ({r.service_mode}) •{' '}
                      {r.requester_channel}
                    </div>
                    {r.staff_display_name && (
                      <div className="text-sky-300">
                        ผู้รับผิดชอบ: {r.staff_display_name} ({r.staff_employee_code}){' '}
                        {r.wheelchair_asset_code ? `• รถเข็น ${r.wheelchair_asset_code}` : ''}
                      </div>
                    )}

                    {!['IN_SERVICE', 'COMPLETED', 'CANCELLED'].includes(r.status) && (
                      <div className="pt-2 border-t border-slate-800 space-y-1.5">
                        <input
                          placeholder="เหตุผลการแทรกแซง (บังคับสำหรับ Audit Log)"
                          value={reasonByReq[r.id] || ''}
                          onChange={(e) =>
                            setReasonByReq((prev) => ({ ...prev, [r.id]: e.target.value }))
                          }
                          className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-[11px]"
                        />
                        <div className="flex gap-1.5">
                          <select
                            value={assignStaffByReq[r.id] || ''}
                            onChange={(e) =>
                              setAssignStaffByReq((prev) => ({ ...prev, [r.id]: e.target.value }))
                            }
                            className="flex-1 bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-[11px]"
                          >
                            <option value="">เลือกพนักงาน (Manual Assign)</option>
                            {board.staffList
                              .filter((s) => !s.active_request_id)
                              .map((s) => (
                                <option key={s.id} value={s.id}>
                                  {s.display_name} ({s.employee_code}) {s.is_online ? 'Online' : 'Offline'}
                                </option>
                              ))}
                          </select>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleManualAssign(r.id)}
                            className="px-2.5 py-1 rounded-lg bg-emerald-500 text-slate-950 font-extrabold text-[11px]"
                          >
                            Assign
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleSupervisorCancel(r.id)}
                            className="px-2.5 py-1 rounded-lg bg-red-600/80 text-white font-bold text-[11px]"
                          >
                            ยกเลิก
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                ))}
                {filteredRequests.length === 0 && (
                  <p className="text-xs text-slate-400">ไม่มีคำขอที่ตรงเงื่อนไข</p>
                )}
              </div>

              {/* Column 3: Staff Live Workload */}
              <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2.5 h-fit">
                <h2 className="font-bold text-sm text-white flex items-center gap-1.5">
                  <Users className="w-4 h-4 text-emerald-400" /> พนักงานเข็นรถเข็น ({board.staffList.length})
                </h2>
                {board.staffList.map((s) => (
                  <div
                    key={s.id}
                    className="bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-xs flex justify-between items-center"
                  >
                    <div>
                      <div className="font-bold text-white">
                        {s.display_name} ({s.employee_code})
                      </div>
                      <div className="text-slate-400">
                        {s.department} • {s.current_zone_name || 'ยังไม่เลือกโซน'}
                      </div>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                        s.active_request_id
                          ? 'bg-amber-500/20 text-amber-300'
                          : s.is_online
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'bg-slate-800 text-slate-400'
                      }`}
                    >
                      {s.active_request_id ? 'กำลังทำงาน' : s.is_online ? 'ONLINE' : 'OFFLINE'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {tab === 'TOPOLOGY' && (
          <div className="grid md:grid-cols-2 gap-5">
            <div className="space-y-4">
              <form
                onSubmit={handleCreateBuilding}
                className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2.5"
              >
                <h2 className="font-bold text-sm text-white flex items-center gap-1.5">
                  <Building2 className="w-4 h-4 text-emerald-400" /> 1. สร้างอาคาร
                </h2>
                <div className="grid grid-cols-3 gap-2">
                  <input
                    required
                    placeholder="รหัส เช่น OPD"
                    value={bldCode}
                    onChange={(e) => setBldCode(e.target.value)}
                    className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs"
                  />
                  <input
                    required
                    placeholder="ชื่ออาคาร"
                    value={bldName}
                    onChange={(e) => setBldName(e.target.value)}
                    className="col-span-2 bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-4 py-2 rounded-xl bg-emerald-500 text-slate-950 font-bold text-xs"
                >
                  เพิ่มอาคาร
                </button>
              </form>

              <form
                onSubmit={handleCreateFloor}
                className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2.5"
              >
                <h2 className="font-bold text-sm text-white">2. เพิ่มชั้น</h2>
                <select
                  required
                  value={flrBuildingId}
                  onChange={(e) => setFlrBuildingId(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs"
                >
                  <option value="">เลือกอาคาร</option>
                  {topology.buildings.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.code}: {b.name}
                    </option>
                  ))}
                </select>
                <div className="grid grid-cols-3 gap-2">
                  <input
                    type="number"
                    required
                    value={flrNumber}
                    onChange={(e) => setFlrNumber(Number(e.target.value))}
                    className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs"
                  />
                  <input
                    required
                    placeholder="ป้ายชั้น เช่น ชั้น 1"
                    value={flrLabel}
                    onChange={(e) => setFlrLabel(e.target.value)}
                    className="col-span-2 bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy || !flrBuildingId}
                  className="px-4 py-2 rounded-xl bg-emerald-500 text-slate-950 font-bold text-xs"
                >
                  เพิ่มชั้น
                </button>
              </form>

              <form
                onSubmit={handleCreateZone}
                className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2.5"
              >
                <h2 className="font-bold text-sm text-white">3. เพิ่ม Service Zone</h2>
                <div className="grid grid-cols-2 gap-2">
                  <select
                    required
                    value={znBuildingId}
                    onChange={(e) => setZnBuildingId(e.target.value)}
                    className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs"
                  >
                    <option value="">อาคาร</option>
                    {topology.buildings.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                  <select
                    required
                    value={znFloorId}
                    onChange={(e) => setZnFloorId(e.target.value)}
                    className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs"
                  >
                    <option value="">ชั้น</option>
                    {topology.floors
                      .filter((f) => !znBuildingId || f.building_id === znBuildingId)
                      .map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.label}
                        </option>
                      ))}
                  </select>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <input
                    required
                    placeholder="รหัสโซน"
                    value={znCode}
                    onChange={(e) => setZnCode(e.target.value)}
                    className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs"
                  />
                  <input
                    required
                    placeholder="ชื่อโซน"
                    value={znName}
                    onChange={(e) => setZnName(e.target.value)}
                    className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs"
                  />
                  <input
                    type="number"
                    value={znSlaSec}
                    onChange={(e) => setZnSlaSec(Number(e.target.value))}
                    className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs"
                    placeholder="SLA (วิ)"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy || !znFloorId}
                  className="px-4 py-2 rounded-xl bg-emerald-500 text-slate-950 font-bold text-xs"
                >
                  เพิ่ม Service Zone
                </button>
              </form>

              <form
                onSubmit={handleCreatePickupPoint}
                className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2.5"
              >
                <h2 className="font-bold text-sm text-white flex items-center gap-1.5">
                  <QrCode className="w-4 h-4 text-emerald-400" /> 4. สร้างจุดรับและ QR Token
                </h2>
                <select
                  required
                  value={ptZoneId}
                  onChange={(e) => setPtZoneId(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs"
                >
                  <option value="">เลือก Service Zone</option>
                  {topology.zones.map((z) => (
                    <option key={z.id} value={z.id}>
                      {z.zone_code}: {z.name} ({z.building_name} • {z.floor_label})
                    </option>
                  ))}
                </select>
                <div className="grid grid-cols-3 gap-2">
                  <input
                    required
                    placeholder="รหัสจุด เช่น P01"
                    value={ptCode}
                    onChange={(e) => setPtCode(e.target.value)}
                    className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs"
                  />
                  <input
                    required
                    placeholder="ชื่อจุดรับ"
                    value={ptLabel}
                    onChange={(e) => setPtLabel(e.target.value)}
                    className="col-span-2 bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy || !ptZoneId}
                  className="px-4 py-2 rounded-xl bg-emerald-500 text-slate-950 font-bold text-xs"
                >
                  สร้างจุดรับ + ออก QR
                </button>
              </form>
            </div>

            <div className="space-y-4">
              {generatedQrInfo && (
                <div className="bg-emerald-950/60 border border-emerald-500 rounded-2xl p-4 space-y-1.5 text-xs">
                  <div className="font-extrabold text-emerald-300">
                    QR Token ใหม่สำหรับจุดรับ: {generatedQrInfo.label}
                  </div>
                  <div className="font-mono text-white select-all break-all">
                    {generatedQrInfo.qrToken}
                  </div>
                  <div className="text-slate-300 font-mono select-all break-all">
                    /hospital-wheelchair?qr={generatedQrInfo.qrToken}
                  </div>
                </div>
              )}

              <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2">
                <h3 className="font-bold text-sm text-white">
                  จุดรับ QR ที่ลงทะเบียน ({topology.pickupPoints.length})
                </h3>
                {topology.pickupPoints.map((p) => (
                  <div
                    key={p.id}
                    className="bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-xs flex justify-between items-center gap-2"
                  >
                    <div>
                      <div className="font-bold text-white">
                        {p.point_code}: {p.label}
                      </div>
                      <div className="text-slate-400">
                        {p.zone_code} ({p.zone_name}) • QR Hint: {p.qr_hint || '-'}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleRegenerateQr(p.id)}
                      className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] font-bold"
                    >
                      Re-QR
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {tab === 'STAFF' && (
          <div className="grid md:grid-cols-2 gap-5">
            <form
              onSubmit={handleCreateStaff}
              className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3 h-fit"
            >
              <h2 className="font-bold text-sm text-white">เพิ่มบัญชีพนักงานเข็นรถเข็น (Admin Only)</h2>
              <input
                required
                placeholder="รหัสพนักงาน เช่น HWP-001"
                value={stEmpCode}
                onChange={(e) => setStEmpCode(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs"
              />
              <input
                required
                placeholder="ชื่อ-นามสกุลพนักงาน"
                value={stName}
                onChange={(e) => setStName(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs"
              />
              <input
                required
                placeholder="เบอร์โทรศัพท์ (08xxxxxxxx)"
                value={stPhone}
                onChange={(e) => setStPhone(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs"
              />
              <input
                required
                placeholder="แผนก เช่น ศูนย์เคลื่อนย้ายผู้ป่วย"
                value={stDept}
                onChange={(e) => setStDept(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs"
              />
              <label className="flex items-center gap-2 text-xs text-slate-300">
                <input
                  type="checkbox"
                  checked={stActivate}
                  onChange={(e) => setStActivate(e.target.checked)}
                />
                เปิดใช้งานทันที (ACTIVE) เพื่อออก Setup Token ตั้ง PIN ครั้งแรก
              </label>
              <button
                type="submit"
                disabled={busy}
                className="w-full py-2.5 rounded-xl bg-emerald-500 text-slate-950 font-extrabold text-xs"
              >
                ลงทะเบียนพนักงานโรงพยาบาล
              </button>

              {lastSetupToken && (
                <div className="bg-emerald-950/60 border border-emerald-500 rounded-xl p-3 text-xs space-y-1">
                  <div className="font-bold text-emerald-300">
                    Setup Token สำหรับ {lastSetupToken.displayName} ({lastSetupToken.phone})
                  </div>
                  <div className="font-mono break-all select-all text-white">
                    {lastSetupToken.token}
                  </div>
                </div>
              )}
            </form>

            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2.5">
              <h2 className="font-bold text-sm text-white">
                รายชื่อพนักงานโรงพยาบาล ({staffAdminList.length})
              </h2>
              {staffAdminList.map((s) => (
                <div
                  key={s.id}
                  className="bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs space-y-2"
                >
                  <div className="flex justify-between font-bold">
                    <span className="text-white">
                      {s.employee_code} — {s.display_name}
                    </span>
                    <span
                      className={
                        s.status === 'ACTIVE'
                          ? 'text-emerald-400'
                          : s.status === 'PENDING'
                            ? 'text-amber-300'
                            : 'text-red-400'
                      }
                    >
                      {s.status}
                    </span>
                  </div>
                  <div className="text-slate-400">
                    {s.department} • {s.phone} • PIN: {s.pin_configured ? 'ตั้งแล้ว' : 'ยังไม่ตั้ง'}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {(['ACTIVE', 'SUSPENDED', 'INACTIVE'] as const).map((nextSt) => (
                      <button
                        key={nextSt}
                        type="button"
                        disabled={busy || s.status === nextSt}
                        onClick={() => void handleUpdateStaffStatus(s.id, nextSt)}
                        className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-[11px] font-bold"
                      >
                        {nextSt}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === 'WHEELCHAIRS' && (
          <div className="grid md:grid-cols-2 gap-5">
            <form
              onSubmit={handleCreateAsset}
              className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3 h-fit"
            >
              <h2 className="font-bold text-sm text-white">เพิ่มทะเบียนรถเข็นโรงพยาบาล</h2>
              <input
                required
                placeholder="รหัสรถเข็น เช่น WC-001"
                value={asCode}
                onChange={(e) => setAsCode(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs"
              />
              <select
                value={asType}
                onChange={(e) => setAsType(e.target.value as any)}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs"
              >
                <option value="STANDARD">STANDARD</option>
                <option value="BARIATRIC">BARIATRIC</option>
                <option value="RECLINING">RECLINING</option>
                <option value="OXYGEN_EQUIPPED">OXYGEN_EQUIPPED</option>
              </select>
              <select
                value={asHomeZoneId}
                onChange={(e) => setAsHomeZoneId(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs"
              >
                <option value="">เลือกจุดจอดหลัก (Home Zone)</option>
                {topology.zones.map((z) => (
                  <option key={z.id} value={z.id}>
                    {z.zone_code}: {z.name}
                  </option>
                ))}
              </select>
              <button
                type="submit"
                disabled={busy}
                className="w-full py-2.5 rounded-xl bg-emerald-500 text-slate-950 font-extrabold text-xs"
              >
                บันทึกรถเข็นใหม่
              </button>
            </form>

            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2.5">
              <h2 className="font-bold text-sm text-white">รายการรถเข็น ({assets.length})</h2>
              {assets.map((a) => (
                <div
                  key={a.id}
                  className="bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs flex justify-between items-center"
                >
                  <div>
                    <div className="font-bold text-white">
                      {a.asset_code} ({a.wheelchair_type})
                    </div>
                    <div className="text-slate-400">
                      สถานะ: {a.status} • โซนปัจจุบัน: {a.current_zone_name || '-'}
                    </div>
                  </div>
                  <div className="flex gap-1">
                    {(['AVAILABLE', 'MAINTENANCE', 'RETIRED'] as const).map((st) => (
                      <button
                        key={st}
                        type="button"
                        disabled={busy || a.status === st || a.status === 'IN_USE'}
                        onClick={() => void handleUpdateAssetStatus(a.id, st)}
                        className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-[10px] font-bold"
                      >
                        {st}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === 'REPORTS' &&
          (report ? (
            <div className="space-y-4">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
                  <div className="text-xs text-slate-400">คำขอทั้งหมด (30 วัน)</div>
                  <div className="text-2xl font-extrabold text-white">{report.totalRequests}</div>
                </div>
                <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
                  <div className="text-xs text-slate-400">เสร็จสิ้นสำเร็จ</div>
                  <div className="text-2xl font-extrabold text-emerald-400">
                    {report.completedRequests}
                  </div>
                </div>
                <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
                  <div className="text-xs text-slate-400">เวลารอจัดสรรเฉลี่ย</div>
                  <div className="text-2xl font-extrabold text-sky-400">
                    {report.avgDispatchSeconds} วินาที
                  </div>
                </div>
                <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
                  <div className="text-xs text-slate-400">Supervisor Overrides</div>
                  <div className="text-2xl font-extrabold text-amber-300">
                    {report.supervisorOverrideCount}
                  </div>
                </div>
              </div>

              <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2">
                <h2 className="font-bold text-sm text-white flex items-center gap-1.5">
                  <BarChart3 className="w-4 h-4 text-emerald-400" /> ประวัติคำขอล่าสุด
                </h2>
                {(report.recentHistory || []).length === 0 ? (
                  <p className="text-xs text-slate-400">ยังไม่มีประวัติคำขอในช่วง 30 วันที่ผ่านมา</p>
                ) : (
                  (report.recentHistory || []).map((h: any) => (
                    <div
                      key={h.id}
                      className="bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-xs flex justify-between"
                    >
                      <div>
                        <span className="font-bold text-white">{h.status}</span> •{' '}
                        {h.zone_name} ({h.pickup_label}) • {h.patient_display_label}
                      </div>
                      <div className="text-slate-400">
                        {h.staff_display_name || '-'} •{' '}
                        {new Date(h.created_at).toLocaleString()}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          ) : (
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-8 text-center space-y-3 text-xs text-slate-300">
              <BarChart3 className="w-8 h-8 text-slate-500 mx-auto" />
              <div className="font-bold text-sm text-white">
                {loading
                  ? 'กำลังโหลดรายงาน SLA และประวัติบริการ...'
                  : 'ยังไม่มีข้อมูลรายงาน SLA หรือยังไม่ได้เชื่อมต่อ API'}
              </div>
              <p className="text-slate-400 max-w-md mx-auto">
                {loading
                  ? 'กรุณารอสักครู่ระบบกำลังดึงข้อมูลจากเซิร์ฟเวอร์'
                  : 'กรุณาเข้าสู่ระบบ /org ด้วยบัญชี ORG_DISPATCHER หรือ ORG_ADMIN (MFA) แล้วกดรีเฟรชข้อมูลสด'}
              </p>
            </div>
          ))}
      </div>
    </div>
  );
}
