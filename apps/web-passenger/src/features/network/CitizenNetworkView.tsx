'use client';

import React, { useState, useEffect, useCallback, useRef } from 'react';
import Link from 'next/link';
import { io, type Socket } from 'socket.io-client';
import {
  MapPin,
  Navigation,
  Phone,
  ShieldAlert,
  Clock,
  Check,
  X,
  RefreshCw,
  Building2,
  Users,
  Copy,
  ArrowLeft,
} from 'lucide-react';
import { apiFetch, ApiError } from '@/services/api';
import { useT, useLangStore } from '@/lib/i18n';
import LanguageToggle from '@/components/LanguageToggle';

interface NearbyOrg {
  id: string;
  name: string;
  slug?: string;
  primary_domain: string;
  access_mode: 'OPEN_IN_ZONE' | 'MEMBERS_ONLY';
  service_area_id: string;
  service_area_name: string;
}

interface ShuttleStop {
  id: string;
  stop_sequence: number;
  name_th: string;
  name_en?: string;
  is_accessible?: boolean;
}

interface ShuttleRoute {
  id: string;
  code: string;
  name_th: string;
  name_en?: string;
  route_mode: string;
  headway_mins?: number;
  stops?: ShuttleStop[];
}

interface RouteLiveState {
  activeShuttles: Array<{ providerId: string; lat: number; lng: number; heading: number; updatedAt: number }>;
  stopEtas: Array<{ stopId: string; stopSequence: number; nameTh: string; etaMins: number | null }>;
}

interface Handoff1669Result {
  handoffId: string;
  dialNumber: string;
  telUri: string;
  coordinates: { lat: number; lng: number; accuracyMeters: number | null };
  resolvedAddress: string | null;
  nearestOrganization: string | null;
  orgDeskNotified: boolean;
  disclaimerTh: string;
  disclaimerEn: string;
}

export default function CitizenNetworkView() {
  const t = useT();
  const lang = useLangStore((s) => s.lang);

  const [tab, setTab] = useState<'SHUTTLE' | 'EMERGENCY_1669'>('SHUTTLE');
  const [hasToken, setHasToken] = useState<boolean>(true);
  const [serviceDisabled, setServiceDisabled] = useState<boolean>(
    process.env.NEXT_PUBLIC_NETWORK_PUBLIC_ENABLED === 'false',
  );

  const [lat, setLat] = useState<string>('13.6152');
  const [lng, setLng] = useState<string>('100.7150');
  const [accuracyM, setAccuracyM] = useState<number | undefined>(undefined);

  const [orgs, setOrgs] = useState<NearbyOrg[]>([]);
  const [selectedOrg, setSelectedOrg] = useState<NearbyOrg | null>(null);
  const [routes, setRoutes] = useState<ShuttleRoute[]>([]);
  const [selectedRouteId, setSelectedRouteId] = useState<string | null>(null);
  const [liveState, setLiveState] = useState<RouteLiveState | null>(null);

  const [bookingMode, setBookingMode] = useState<'ON_DEMAND' | 'STOP_PICKUP' | 'SCHEDULED'>('ON_DEMAND');
  const [selectedStopId, setSelectedStopId] = useState<string>('');
  const [passengerCount, setPassengerCount] = useState<number>(1);
  const [mobilityAidNeeded, setMobilityAidNeeded] = useState<boolean>(false);
  const [scheduledFor, setScheduledFor] = useState<string>('');
  const [needDescription, setNeedDescription] = useState<string>('');
  const [acceptShuttleTerms, setAcceptShuttleTerms] = useState<boolean>(true);

  const [activeRequest, setActiveRequest] = useState<any>(null);
  const [providerLivePos, setProviderLivePos] = useState<{ lat: number; lng: number } | null>(null);
  const [handoffResult, setHandoffResult] = useState<Handoff1669Result | null>(null);
  const [copiedCoords, setCopiedCoords] = useState(false);
  const networkSocketRef = useRef<Socket | null>(null);

  // Resident/Member onboarding for MEMBERS_ONLY projects
  const [memberships, setMemberships] = useState<any[]>([]);
  const [unitOrHousehold, setUnitOrHousehold] = useState('');
  const [memberCode, setMemberCode] = useState('');
  const [membershipConsent, setMembershipConsent] = useState(false);
  const [membershipNotice, setMembershipNotice] = useState<string | null>(null);

  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleApiError = useCallback((err: unknown) => {
    if (err instanceof ApiError && err.status === 503) {
      setServiceDisabled(true);
    }
    setErrorMsg(err instanceof Error ? err.message : 'เกิดข้อผิดพลาดในการเชื่อมต่อ');
  }, []);

  const acquireGps = useCallback(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLat(pos.coords.latitude.toFixed(6));
        setLng(pos.coords.longitude.toFixed(6));
        setAccuracyM(Math.round(pos.coords.accuracy));
      },
      () => {},
      { enableHighAccuracy: true, timeout: 6000 },
    );
  }, []);

  const loadMemberships = useCallback(async () => {
    try {
      const list = await apiFetch<any[]>('/api/v1/network/citizen/memberships');
      setMemberships(Array.isArray(list) ? list : []);
      setHasToken(true);
    } catch {
      // Ignore if unauthenticated yet
    }
  }, []);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      void loadMemberships();
    }
    acquireGps();
  }, [acquireGps, loadMemberships]);

  const loadNearby = useCallback(async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const data = await apiFetch<NearbyOrg[]>(
        `/api/v1/network/citizen/organizations/nearby?lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}`,
      );
      setOrgs(Array.isArray(data) ? data : []);
    } catch (err) {
      handleApiError(err);
    } finally {
      setBusy(false);
    }
  }, [lat, lng, handleApiError]);

  const selectOrg = async (org: NearbyOrg) => {
    setSelectedOrg(org);
    setSelectedRouteId(null);
    setLiveState(null);
    setErrorMsg(null);
    setBusy(true);
    try {
      const data = await apiFetch<ShuttleRoute[]>(
        `/api/v1/network/citizen/organizations/${org.id}/routes`,
      );
      const list = Array.isArray(data) ? data : [];
      setRoutes(list);
      if (list[0]) setSelectedRouteId(list[0].id);
    } catch (err) {
      setRoutes([]);
      handleApiError(err);
    } finally {
      setBusy(false);
    }
  };

  const loadRouteLive = useCallback(async (routeId: string) => {
    try {
      const data = await apiFetch<RouteLiveState>(
        `/api/v1/network/citizen/routes/${routeId}/live`,
      );
      setLiveState(data);
    } catch (err) {
      handleApiError(err);
    }
  }, [handleApiError]);

  useEffect(() => {
    if (!selectedRouteId) return;
    void loadRouteLive(selectedRouteId);
    const id = setInterval(() => void loadRouteLive(selectedRouteId), 15000);
    return () => clearInterval(id);
  }, [selectedRouteId, loadRouteLive]);

  useEffect(() => {
    if (typeof window === 'undefined' || !hasToken) return;
    const wsBase = process.env.NEXT_PUBLIC_SOCKET_URL || process.env.NEXT_PUBLIC_API_URL || '';
    const socket = io(`${wsBase}/network`, {
      withCredentials: true,
      transports: ['websocket', 'polling'],
    });
    networkSocketRef.current = socket;

    socket.on('NETWORK_SHUTTLE_POSITION', (pos: any) => {
      setLiveState((prev) =>
        prev
          ? {
              ...prev,
              activeShuttles: [
                {
                  providerId: pos.providerId,
                  lat: Number(pos.lat),
                  lng: Number(pos.lng),
                  heading: Number(pos.heading || 0),
                  updatedAt: Number(pos.updatedAt || Date.now()),
                },
                ...prev.activeShuttles.filter((s) => s.providerId !== pos.providerId),
              ],
            }
          : prev,
      );
    });

    socket.on('NETWORK_STOP_ARRIVED', () => {
      if (selectedRouteId) void loadRouteLive(selectedRouteId);
      if (activeRequest?.id) void refreshActiveRequest();
    });

    socket.on('NETWORK_REQUEST_STATUS', (evt: any) => {
      if (evt?.status) {
        setActiveRequest((prev: any) => (prev && prev.id === evt.requestId ? { ...prev, status: evt.status } : prev));
      }
    });

    socket.on('NETWORK_PROVIDER_LOCATION', (evt: any) => {
      if (evt?.lat != null && evt?.lng != null) {
        setProviderLivePos({ lat: Number(evt.lat), lng: Number(evt.lng) });
      }
    });

    return () => {
      socket.disconnect();
      networkSocketRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasToken]);

  useEffect(() => {
    const sock = networkSocketRef.current;
    if (sock && selectedRouteId) {
      sock.emit('join_route', { routeId: selectedRouteId });
    }
  }, [selectedRouteId]);

  useEffect(() => {
    const sock = networkSocketRef.current;
    if (sock && activeRequest?.id) {
      sock.emit('join_request', { requestId: activeRequest.id });
    }
  }, [activeRequest?.id]);

  const submitMembershipJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedOrg) return;
    setBusy(true);
    setErrorMsg(null);
    setMembershipNotice(null);
    try {
      await apiFetch('/api/v1/network/citizen/memberships/join', {
        method: 'POST',
        body: JSON.stringify({
          organizationId: selectedOrg.id,
          unitOrHousehold: unitOrHousehold.trim(),
          memberCode: memberCode.trim() || undefined,
          acceptMembershipConsent: membershipConsent,
        }),
      });
      setMembershipNotice('ส่งคำขอลงทะเบียนลูกบ้าน/สมาชิกแล้ว กรุณารอนิติบุคคลอนุมัติ');
      setUnitOrHousehold('');
      setMemberCode('');
      await loadMemberships();
    } catch (err) {
      handleApiError(err);
    } finally {
      setBusy(false);
    }
  };

  const selectedOrgMembership = selectedOrg
    ? memberships.find((m) => m.organization_id === selectedOrg.id)
    : null;

  const submitRequest = async () => {
    if (!selectedOrg) return;
    if (!acceptShuttleTerms) {
      setErrorMsg('กรุณายอมรับข้อตกลงการใช้บริการรถรับส่งก่อนเรียกรถ');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    setProviderLivePos(null);
    try {
      const payload: Record<string, any> = {
        organizationId: selectedOrg.id,
        bookingMode,
        routeId: selectedRouteId || undefined,
        pickupStopId: bookingMode === 'STOP_PICKUP' && selectedStopId ? selectedStopId : undefined,
        pickupLat: parseFloat(lat),
        pickupLng: parseFloat(lng),
        passengerCount,
        mobilityAidNeeded,
        needDescription: needDescription.trim() || undefined,
        acceptShuttleTerms,
      };
      if (bookingMode === 'SCHEDULED' && scheduledFor) {
        payload.scheduledFor = new Date(scheduledFor).toISOString();
      }
      const res = await apiFetch('/api/v1/network/citizen/requests', {
        method: 'POST',
        headers: { 'Idempotency-Key': crypto.randomUUID() },
        body: JSON.stringify(payload),
      });
      setActiveRequest(res.request || res);
    } catch (err) {
      handleApiError(err);
    } finally {
      setBusy(false);
    }
  };

  const refreshActiveRequest = async () => {
    if (!activeRequest?.id) return;
    try {
      const res = await apiFetch(`/api/v1/network/citizen/requests/${activeRequest.id}`);
      setActiveRequest(res);
    } catch (err) {
      handleApiError(err);
    }
  };

  const cancelActiveRequest = async () => {
    if (!activeRequest?.id) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch(`/api/v1/network/citizen/requests/${activeRequest.id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Citizen cancelled via /network' }),
      });
      setActiveRequest(res);
    } catch (err) {
      handleApiError(err);
    } finally {
      setBusy(false);
    }
  };

  const trigger1669Handoff = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch<Handoff1669Result>('/api/v1/network/citizen/emergency/1669-handoff', {
        method: 'POST',
        body: JSON.stringify({
          lat: parseFloat(lat),
          lng: parseFloat(lng),
          accuracyMeters: accuracyM,
        }),
      });
      setHandoffResult(res);
    } catch (err) {
      handleApiError(err);
    } finally {
      setBusy(false);
    }
  };

  const copyCoords = () => {
    if (!handoffResult) return;
    const text = `${handoffResult.coordinates.lat}, ${handoffResult.coordinates.lng}`;
    void navigator.clipboard?.writeText(text);
    setCopiedCoords(true);
    setTimeout(() => setCopiedCoords(false), 2000);
  };

  if (serviceDisabled) {
    return (
      <div className="min-h-screen bg-slate-950 text-white p-6 flex flex-col items-center justify-center gap-4">
        <Building2 className="w-12 h-12 text-slate-400" />
        <h1 className="text-lg font-bold text-center">{t('บริการ GOZIPP Public ยังไม่เปิดใช้งานในขณะนี้')}</h1>
        <Link href="/passenger" className="px-4 py-2 rounded-xl bg-emerald-500 text-slate-950 font-bold text-sm">
          {t('กลับหน้าหลัก GoZipp')}
        </Link>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 pb-16">
      <header className="border-b border-slate-800 bg-slate-900/80 backdrop-blur px-4 py-3 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Link href="/passenger" className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200">
            <ArrowLeft className="w-4 h-4" />
          </Link>
          <div>
            <h1 className="font-bold text-base text-white">{t('รถรับส่งชุมชน & พิกัดฉุกเฉิน 1669')}</h1>
            <p className="text-xs text-emerald-400">{t('ฟรี 0 บาท • 0 แต้ม (สนับสนุนโดยองค์กร)')}</p>
          </div>
        </div>
        <div className="text-xs font-bold text-slate-300">
          {lang.toUpperCase()}
        </div>
      </header>

      <main className="max-w-xl mx-auto p-4 space-y-4">
        <LanguageToggle />

        {!hasToken && (
          <div className="bg-amber-950/60 border border-amber-500/40 rounded-2xl p-4 flex items-center justify-between gap-3">
            <p className="text-xs text-amber-200">กรุณาเข้าสู่ระบบด้วยบัญชีผู้โดยสาร GoZipp ก่อนเรียกรถหรือดูพิกัด 1669</p>
            <Link href="/passenger" className="shrink-0 px-3 py-1.5 rounded-lg bg-amber-500 text-slate-950 font-bold text-xs">
              เข้าสู่ระบบ
            </Link>
          </div>
        )}

        <div className="grid grid-cols-2 gap-2 bg-slate-900 p-1 rounded-2xl border border-slate-800">
          <button
            type="button"
            onClick={() => setTab('SHUTTLE')}
            className={`py-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-2 ${
              tab === 'SHUTTLE' ? 'bg-emerald-500 text-slate-950' : 'text-slate-300'
            }`}
          >
            <Navigation className="w-4 h-4" />
            {t('รถรับส่งชุมชน')}
          </button>
          <button
            type="button"
            onClick={() => setTab('EMERGENCY_1669')}
            className={`py-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-2 ${
              tab === 'EMERGENCY_1669' ? 'bg-red-500 text-white' : 'text-red-300'
            }`}
          >
            <ShieldAlert className="w-4 h-4" />
            1669 GPS
          </button>
        </div>

        <section className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-300 flex items-center gap-1.5">
              <MapPin className="w-4 h-4 text-emerald-400" /> GPS Coordinates (WGS84)
            </span>
            <button
              type="button"
              onClick={acquireGps}
              className="text-xs px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-emerald-300 font-bold flex items-center gap-1"
            >
              <RefreshCw className="w-3 h-3" /> GPS
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <input
              aria-label="Latitude"
              value={lat}
              onChange={(e) => setLat(e.target.value)}
              className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white"
            />
            <input
              aria-label="Longitude"
              value={lng}
              onChange={(e) => setLng(e.target.value)}
              className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white"
            />
          </div>
        </section>

        {errorMsg && (
          <div className="bg-red-950/60 border border-red-500/40 text-red-200 rounded-2xl p-3 text-xs flex items-center justify-between">
            <span>{errorMsg}</span>
            <button type="button" onClick={() => setErrorMsg(null)}><X className="w-4 h-4" /></button>
          </div>
        )}

        {tab === 'SHUTTLE' && (
          <div className="space-y-4">
            <button
              type="button"
              disabled={busy}
              onClick={loadNearby}
              className="w-full py-3 rounded-2xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-sm disabled:opacity-50"
            >
              {t('ค้นหาจุดให้บริการใกล้ฉัน')}
            </button>

            {orgs.length === 0 ? (
              <div className="bg-slate-900/50 border border-slate-800 rounded-2xl p-4 text-center text-xs text-slate-400">
                {t('ไม่พบโครงการรถรับส่งในรัศมีปัจจุบัน')}
              </div>
            ) : (
              <div className="space-y-2">
                {orgs.map((o) => (
                  <button
                    key={o.id}
                    type="button"
                    onClick={() => selectOrg(o)}
                    className={`w-full text-left p-3.5 rounded-2xl border transition-all ${
                      selectedOrg?.id === o.id
                        ? 'bg-emerald-950/40 border-emerald-500'
                        : 'bg-slate-900 border-slate-800 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-sm text-white">{o.name}</span>
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 font-bold">
                        0 THB
                      </span>
                    </div>
                    <div className="text-xs text-slate-400 mt-1">
                      {o.service_area_name} • {o.access_mode}
                    </div>
                  </button>
                ))}
              </div>
            )}

            {selectedOrg && selectedOrg.access_mode === 'MEMBERS_ONLY' && selectedOrgMembership?.verification_status !== 'APPROVED' && (
              <form onSubmit={submitMembershipJoin} className="bg-amber-950/30 border border-amber-500/40 rounded-2xl p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <h2 className="font-bold text-sm text-amber-200">ลงทะเบียนสมาชิกโครงการ ({selectedOrg.name})</h2>
                  {selectedOrgMembership && (
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 font-bold">
                      {selectedOrgMembership.verification_status}
                    </span>
                  )}
                </div>
                {membershipNotice && <p className="text-xs text-emerald-300">{membershipNotice}</p>}
                <input
                  placeholder="บ้านเลขที่ / อาคาร-ห้อง (เช่น B-1204)"
                  value={unitOrHousehold}
                  onChange={(e) => setUnitOrHousehold(e.target.value)}
                  required
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white"
                />
                <input
                  placeholder="รหัสสมาชิก/คีย์การ์ด (ถ้ามี)"
                  value={memberCode}
                  onChange={(e) => setMemberCode(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white"
                />
                <label className="flex items-start gap-2 text-[11px] text-slate-300">
                  <input
                    type="checkbox"
                    checked={membershipConsent}
                    onChange={(e) => setMembershipConsent(e.target.checked)}
                    required
                  />
                  <span>ยินยอมให้ GoZipp แชร์ชื่อและเลขห้อง/รหัสสมาชิกแก่ {selectedOrg.name} เพื่อยืนยันสิทธิ์การใช้รถรับส่ง (PDPA)</span>
                </label>
                <button
                  type="submit"
                  disabled={busy}
                  className="w-full py-2.5 rounded-xl bg-amber-500 text-slate-950 font-bold text-xs disabled:opacity-50"
                >
                  ส่งคำขอยืนยันสิทธิ์ลูกบ้าน
                </button>
              </form>
            )}

            {selectedOrg && (
              <section className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
                <h2 className="font-bold text-sm text-white">{t('สายรถรับส่งที่เปิดวิ่ง')} — {selectedOrg.name}</h2>
                {routes.length === 0 ? (
                  <p className="text-xs text-slate-400">ยังไม่มีสายรถประจำทาง (สามารถส่งคำขอ On-Demand ได้)</p>
                ) : (
                  <div className="space-y-2">
                    {routes.map((r) => (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => setSelectedRouteId(r.id)}
                        className={`w-full text-left p-3 rounded-xl border text-xs ${
                          selectedRouteId === r.id ? 'border-emerald-500 bg-slate-800' : 'border-slate-800 bg-slate-950'
                        }`}
                      >
                        <div className="font-bold text-white">{r.code}: {r.name_th}</div>
                        <div className="text-slate-400">ความถี่ทุก ~{r.headway_mins ?? 15} นาที • {r.stops?.length ?? 0} ป้าย</div>
                      </button>
                    ))}
                  </div>
                )}

                {liveState && (
                  <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 space-y-2">
                    <div className="text-xs font-bold text-emerald-300 flex items-center justify-between">
                      <span>รถกำลังวิ่งบนเส้นทาง: {liveState.activeShuttles.length} คัน</span>
                      {selectedRouteId && (
                        <button type="button" onClick={() => void loadRouteLive(selectedRouteId)}>
                          <RefreshCw className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                    {liveState.stopEtas.map((s) => (
                      <div key={s.stopId} className="flex items-center justify-between text-xs text-slate-300 py-1 border-b border-slate-900 last:border-0">
                        <span>{s.stopSequence}. {s.nameTh}</span>
                        <span className="text-emerald-400 font-bold">
                          {s.etaMins !== null ? `~${s.etaMins} min` : '—'}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                <div className="pt-2 border-t border-slate-800 space-y-2.5">
                  <div className="grid grid-cols-3 gap-1.5 text-xs">
                    {(['ON_DEMAND', 'STOP_PICKUP', 'SCHEDULED'] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setBookingMode(m)}
                        className={`py-2 rounded-lg font-bold ${
                          bookingMode === m ? 'bg-emerald-500 text-slate-950' : 'bg-slate-950 text-slate-400 border border-slate-800'
                        }`}
                      >
                        {m}
                      </button>
                    ))}
                  </div>

                  {bookingMode === 'SCHEDULED' && (
                    <input
                      type="datetime-local"
                      value={scheduledFor}
                      onChange={(e) => setScheduledFor(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white"
                    />
                  )}

                  <div className="flex items-center justify-between gap-2 text-xs">
                    <label className="flex items-center gap-1.5 text-slate-300">
                      <Users className="w-4 h-4 text-emerald-400" /> ผู้โดยสาร
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={6}
                      value={passengerCount}
                      onChange={(e) => setPassengerCount(Math.max(1, Math.min(6, Number(e.target.value) || 1)))}
                      className="w-20 bg-slate-950 border border-slate-800 rounded-xl px-3 py-1.5 text-white text-center"
                    />
                  </div>

                  <label className="flex items-center gap-2 text-xs text-slate-300">
                    <input
                      type="checkbox"
                      checked={mobilityAidNeeded}
                      onChange={(e) => setMobilityAidNeeded(e.target.checked)}
                    />
                    {t('ต้องการพื้นที่สำหรับรถเข็น / ผู้สูงอายุ')}
                  </label>

                  <input
                    placeholder="หมายเหตุจุดรับเพิ่มเติม (ถ้ามี)"
                    value={needDescription}
                    onChange={(e) => setNeedDescription(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white"
                  />

                  {bookingMode === 'STOP_PICKUP' && selectedRouteId && (
                    <select
                      value={selectedStopId}
                      onChange={(e) => setSelectedStopId(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white"
                    >
                      <option value="">เลือกป้ายที่รอรถ (STOP_PICKUP)</option>
                      {(routes.find((r) => r.id === selectedRouteId)?.stops || []).map((st) => (
                        <option key={st.id} value={st.id}>
                          {st.stop_sequence}. {st.name_th}
                        </option>
                      ))}
                    </select>
                  )}

                  <label className="flex items-start gap-2 text-[11px] text-slate-300">
                    <input
                      type="checkbox"
                      checked={acceptShuttleTerms}
                      onChange={(e) => setAcceptShuttleTerms(e.target.checked)}
                    />
                    <span>ยอมรับข้อตกลงการใช้บริการรถรับส่งโครงการ (0 บาท) และนโยบายคุ้มครองข้อมูลส่วนบุคคล (PDPA)</span>
                  </label>

                  <button
                    type="button"
                    disabled={busy || !acceptShuttleTerms}
                    onClick={submitRequest}
                    className="w-full py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-sm disabled:opacity-50"
                  >
                    {t('เรียกรถรับส่ง (ฟรี 0 บาท)')}
                  </button>
                </div>
              </section>
            )}

            {activeRequest && (
              <section className="bg-emerald-950/30 border border-emerald-500/40 rounded-2xl p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-sm text-white flex items-center gap-1.5">
                    <Clock className="w-4 h-4 text-emerald-400" /> สถานะคำขอ: {activeRequest.status}
                  </span>
                  <button type="button" onClick={refreshActiveRequest} className="text-xs text-emerald-300 flex items-center gap-1">
                    <RefreshCw className="w-3.5 h-3.5" /> รีเฟรช
                  </button>
                </div>
                {activeRequest.status === 'NO_PROVIDER_AVAILABLE' && (
                  <p className="text-xs text-amber-300">ขณะนี้ไม่มีรถว่างในพื้นที่ เจ้าหน้าที่องค์กรได้รับแจ้งเตือนแล้ว</p>
                )}
                {activeRequest.status === 'CANCELLED_BY_ORG' && (
                  <p className="text-xs text-red-300">คำขอถูกยกเลิกโดยศูนย์ควบคุมองค์กร</p>
                )}
                {activeRequest.status === 'NO_SHOW' && (
                  <p className="text-xs text-red-300">ปิดคำขอเนื่องจากไม่พบผู้โดยสารที่จุดรับเกินเวลาที่กำหนด</p>
                )}
                {providerLivePos && (
                  <p className="text-[11px] font-mono text-slate-300">
                    พิกัดรถปัจจุบัน: {providerLivePos.lat.toFixed(5)}, {providerLivePos.lng.toFixed(5)}
                  </p>
                )}
                <p className="text-xs text-emerald-300">{t('ฟรี 0 บาท • 0 แต้ม (สนับสนุนโดยองค์กร)')}</p>
                {!['COMPLETED', 'CANCELLED', 'CANCELLED_BY_ORG', 'NO_SHOW', 'NO_PROVIDER_AVAILABLE', 'UNFULFILLED'].includes(activeRequest.status) && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={cancelActiveRequest}
                    className="px-3 py-2 rounded-xl bg-red-500/20 border border-red-500/40 text-red-300 text-xs font-bold"
                  >
                    {t('ยกเลิกคำขอ')}
                  </button>
                )}
              </section>
            )}
          </div>
        )}

        {tab === 'EMERGENCY_1669' && (
          <section className="bg-slate-900 border border-red-500/40 rounded-2xl p-4 space-y-4">
            <div className="bg-red-950/60 border border-red-500/40 rounded-xl p-3 text-xs text-red-100 leading-relaxed">
              ระบบจะแสดงพิกัด GPS ปัจจุบันของคุณเพื่อให้แจ้งตำแหน่งต่อสายด่วนการแพทย์ฉุกเฉิน 1669 ได้แม่นยำ (แอปพลิเคชันไม่ได้จัดส่งรถพยาบาลโดยตรง)
            </div>

            <button
              type="button"
              disabled={busy}
              onClick={trigger1669Handoff}
              className="w-full py-3.5 rounded-2xl bg-red-600 hover:bg-red-500 text-white font-bold text-sm flex items-center justify-center gap-2 disabled:opacity-50"
            >
              <ShieldAlert className="w-5 h-5" />
              {t('ดูพิกัด & โทรฉุกเฉิน 1669')}
            </button>

            {handoffResult && (
              <div className="bg-slate-950 border border-red-500/50 rounded-2xl p-4 space-y-3">
                <p className="text-xs font-bold text-amber-300">
                  {lang === 'en' ? handoffResult.disclaimerEn : handoffResult.disclaimerTh}
                </p>

                <div className="bg-slate-900 p-3 rounded-xl flex items-center justify-between text-xs">
                  <div>
                    <div className="text-slate-400">พิกัดแจ้งเหตุ (WGS84)</div>
                    <div className="font-mono font-bold text-white text-sm">
                      {handoffResult.coordinates.lat}, {handoffResult.coordinates.lng}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={copyCoords}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 text-slate-200 font-bold flex items-center gap-1"
                  >
                    {copiedCoords ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedCoords ? 'Copied' : 'Copy'}
                  </button>
                </div>

                {handoffResult.nearestOrganization && (
                  <div className="text-xs text-emerald-300">
                    พื้นที่ใกล้เคียง: {handoffResult.nearestOrganization}
                    {handoffResult.orgDeskNotified ? ' (บันทึกพิกัดไว้ให้จุดประสานงานของโครงการแล้ว — ไม่ใช่การแจ้งเหตุ โปรดโทร 1669)' : ''}
                  </div>
                )}

                <a
                  href={handoffResult.telUri}
                  className="w-full py-4 rounded-2xl bg-red-500 hover:bg-red-400 text-white font-black text-base flex items-center justify-center gap-2"
                >
                  <Phone className="w-5 h-5" />
                  {t('กดโทรสายด่วน 1669 ทันที')}
                </a>
              </div>
            )}
          </section>
        )}
      </main>
    </div>
  );
}
