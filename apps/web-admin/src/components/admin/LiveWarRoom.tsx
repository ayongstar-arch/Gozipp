'use client';

import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  Radio,
  RefreshCw,
  Flame,
  MapPin,
  Navigation,
  ExternalLink,
  CheckCircle2,
  XCircle,
  Car,
  Bike,
  Layers,
  AlertCircle,
} from 'lucide-react';
import { adminFetch, PASSENGER_PUBLIC_URL } from '@/lib/adminApi';
import { escapeHtml } from '@/lib/sanitizeHtml';

interface FleetDriver {
  id: string;
  name: string;
  phone: string;
  plate: string;
  nickname?: string;
  stationId: string;
  currentStatus: string;
  approvalStatus: string;
  serviceTypes: string[];
  primaryService: 'MOTO' | 'TAXI';
  vehicleCategory: string;
  rating: number;
  totalTrips: number;
  lat: number;
  lng: number;
  hasLiveGps: boolean;
}

interface ActiveTrip {
  id: string;
  passengerId: string;
  driverId?: string;
  serviceType: 'MOTO' | 'TAXI';
  destinationMode: 'SPECIFIED' | 'OPEN_METER';
  shareToken?: string | null;
  stationId?: string;
  pickupAddress: string;
  destAddress: string;
  pickupLat: number;
  pickupLng: number;
  destLat: number;
  destLng: number;
  fare: number;
  status: string;
  requestedAt: string;
  acceptedAt?: string;
}

interface StationItem {
  id: string;
  name: string;
  area?: string;
  lat: number;
  lng: number;
  radius_m: number;
  isActive?: boolean;
}

interface HeatmapCell {
  cellId: string;
  center: { lat: number; lng: number };
  vertices: [number, number][];
  demandLevel: 'HIGH' | 'MEDIUM' | 'LOW';
  demandScore: number;
  label: string;
  waiting?: number;
  requests?: number;
}

interface LiveFleetResponse {
  timestamp: string;
  drivers: FleetDriver[];
  activeTrips: ActiveTrip[];
  stations: StationItem[];
}

export default function LiveWarRoom() {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapInstanceRef = useRef<any>(null);
  const leafletRef = useRef<any>(null);
  const layersRef = useRef<{
    drivers?: any;
    stations?: any;
    heatmap?: any;
    trips?: any;
  }>({});

  const [fleet, setFleet] = useState<LiveFleetResponse | null>(null);
  const [heatmapCells, setHeatmapCells] = useState<HeatmapCell[]>([]);
  const [heatmapLive, setHeatmapLive] = useState(false);
  const [serviceFilter, setServiceFilter] = useState<'ALL' | 'MOTO' | 'TAXI'>('ALL');
  const [showHeatmap, setShowHeatmap] = useState(true);
  const [showStations, setShowStations] = useState(true);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [mapTheme, setMapTheme] = useState<'dark' | 'light'>('dark');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionToast, setActionToast] = useState<string | null>(null);

  const notify = (msg: string) => {
    setActionToast(msg);
    setTimeout(() => setActionToast(null), 4000);
  };

  const fetchWarRoomData = useCallback(async () => {
    try {
      setError(null);
      const [fleetRes, heatRes] = await Promise.all([
        adminFetch<LiveFleetResponse>('/api/v1/admin/fleet/live'),
        adminFetch<{ cells?: HeatmapCell[]; useLiveData?: boolean }>('/api/v1/admin/fleet/heatmap?lat=13.7563&lng=100.5348'),
      ]);
      setFleet(fleetRes);
      setHeatmapCells(Array.isArray(heatRes?.cells) ? heatRes.cells : []);
      setHeatmapLive(Boolean(heatRes?.useLiveData));
    } catch (e: any) {
      setError(e?.message || 'ไม่สามารถดึงข้อมูลศูนย์บัญชาการสดได้');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchWarRoomData();
  }, [fetchWarRoomData]);

  useEffect(() => {
    if (!autoRefresh) return;
    const onRealtime = () => {
      if (!document.hidden) void fetchWarRoomData();
    };
    window.addEventListener('gozipp:admin-realtime', onRealtime);
    const id = setInterval(() => {
      if (!document.hidden) void fetchWarRoomData();
    }, 60_000);
    return () => {
      window.removeEventListener('gozipp:admin-realtime', onRealtime);
      clearInterval(id);
    };
  }, [autoRefresh, fetchWarRoomData]);

  // Initialize Leaflet + OpenStreetMap (0 THB Cost, On-Demand Tile Loading)
  useEffect(() => {
    if (!mapContainerRef.current || mapInstanceRef.current) return;
    let cancelled = false;

    (async () => {
      const L = (await import('leaflet')).default;

      if (cancelled || !mapContainerRef.current) return;

      leafletRef.current = L;
      const map = L.map(mapContainerRef.current, {
        center: [13.751, 100.532],
        zoom: 13,
        zoomControl: true,
      });

      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors',
        maxZoom: 19,
        updateWhenIdle: true,
        updateWhenZooming: false,
        keepBuffer: 2,
      }).addTo(map);

      layersRef.current = {
        heatmap: L.layerGroup().addTo(map),
        stations: L.layerGroup().addTo(map),
        trips: L.layerGroup().addTo(map),
        drivers: L.layerGroup().addTo(map),
      };

      mapInstanceRef.current = map;
      setTimeout(() => map.invalidateSize(), 200);
    })();

    return () => {
      cancelled = true;
      if (mapInstanceRef.current) {
        mapInstanceRef.current.remove();
        mapInstanceRef.current = null;
      }
    };
  }, []);

  // Sync markers, H3 polygons, geofences, and active trips onto Leaflet map
  useEffect(() => {
    const L = leafletRef.current;
    const map = mapInstanceRef.current;
    if (!L || !map || !layersRef.current.drivers) return;

    layersRef.current.heatmap.clearLayers();
    layersRef.current.stations.clearLayers();
    layersRef.current.trips.clearLayers();
    layersRef.current.drivers.clearLayers();

    // 1. H3 Demand Heatmap Overlay
    if (showHeatmap && heatmapCells.length > 0) {
      heatmapCells.forEach((cell) => {
        const color =
          cell.demandLevel === 'HIGH'
            ? '#ef4444'
            : cell.demandLevel === 'MEDIUM'
            ? '#f59e0b'
            : '#22c55e';
        const poly = L.polygon(cell.vertices, {
          color,
          weight: 1.5,
          fillColor: color,
          fillOpacity: cell.demandLevel === 'HIGH' ? 0.28 : cell.demandLevel === 'MEDIUM' ? 0.18 : 0.1,
        });
        poly.bindPopup(
          `<div style="font-family:sans-serif;font-size:12px;color:#0f172a">
            <strong>${escapeHtml(cell.cellId)}</strong><br/>
            <span>${escapeHtml(cell.label)}</span><br/>
            <span>คะแนนความต้องการ: <b>${escapeHtml(cell.demandScore)}/100</b> (${escapeHtml(cell.demandLevel)})</span>
          </div>`,
        );
        poly.addTo(layersRef.current.heatmap);
      });
    }

    // 2. Win Station Geofences + Clear Station Pins
    if (showStations && fleet?.stations) {
      const stationPinIcon = L.divIcon({
        className: 'gozipp-station-pin',
        html: '<div style="width:26px;height:26px;border-radius:9999px;background:#0284c7;color:#ffffff;display:flex;align-items:center;justify-content:center;font-size:13px;border:2px solid #020617;box-shadow:0 3px 10px rgba(0,0,0,0.45);">📍</div>',
        iconSize: [26, 26],
        iconAnchor: [13, 13],
      });
      fleet.stations.forEach((st) => {
        const popupHtml = `<b>📍 ${escapeHtml(st.name)}</b><br/>พื้นที่: ${escapeHtml(st.area || '-')}<br/>รัศมี Geofence: ${escapeHtml(st.radius_m)} ม.`;
        L.circle([st.lat, st.lng], {
          radius: st.radius_m || 100,
          color: '#38bdf8',
          weight: 1.5,
          dashArray: '5,5',
          fillColor: '#0ea5e9',
          fillOpacity: 0.08,
        })
          .bindPopup(popupHtml)
          .addTo(layersRef.current.stations);
        L.marker([st.lat, st.lng], { icon: stationPinIcon })
          .bindPopup(popupHtml)
          .addTo(layersRef.current.stations);
      });
    }

    // 3. Active Trip Pickup/Dropoff Routes
    if (fleet?.activeTrips) {
      fleet.activeTrips
        .filter((t) => serviceFilter === 'ALL' || t.serviceType === serviceFilter)
        .forEach((trip) => {
          if (trip.pickupLat && trip.pickupLng) {
            L.circleMarker([trip.pickupLat, trip.pickupLng], {
              radius: 6,
              color: trip.serviceType === 'TAXI' ? '#facc15' : '#22c55e',
              fillColor: '#ffffff',
              fillOpacity: 1,
              weight: 3,
            })
              .bindPopup(
                `<b>${trip.serviceType === 'TAXI' ? '🚕 ทริปแท็กซี่' : '🛵 ทริปวิน'} (${escapeHtml(trip.status)})</b><br/>
                 รับ: ${escapeHtml(trip.pickupAddress || '-')}<br/>
                 ส่ง: ${trip.destinationMode === 'OPEN_METER' ? 'มิเตอร์เปิด (บอกปลายทางคนขับ)' : escapeHtml(trip.destAddress || '-')}`,
              )
              .addTo(layersRef.current.trips);

            if (trip.destinationMode === 'SPECIFIED' && trip.destLat && trip.destLng) {
              L.polyline(
                [
                  [trip.pickupLat, trip.pickupLng],
                  [trip.destLat, trip.destLng],
                ],
                {
                  color: trip.serviceType === 'TAXI' ? '#facc15' : '#22c55e',
                  weight: 2.5,
                  opacity: 0.75,
                  dashArray: '6,6',
                },
              ).addTo(layersRef.current.trips);
            }
          }
        });
    }

    // 4. Drivers (Distinct MOTO vs TAXI icons)
    if (fleet?.drivers) {
      fleet.drivers
        .filter((d) => serviceFilter === 'ALL' || d.serviceTypes?.includes(serviceFilter) || d.primaryService === serviceFilter)
        .forEach((d) => {
          const isTaxi = d.primaryService === 'TAXI';
          const isBusy = d.currentStatus === 'BUSY';
          const isIdle = d.currentStatus === 'IDLE';

          const bg = isBusy
            ? '#3b82f6'
            : isIdle
            ? isTaxi
              ? '#facc15'
              : '#22c55e'
            : '#475569';
          const textColor = isIdle && isTaxi ? '#0f172a' : '#ffffff';
          const emoji = isTaxi ? '🚕' : '🛵';

          const icon = L.divIcon({
            className: 'gozipp-fleet-marker',
            html: `<div style="width:32px;height:32px;border-radius:9999px;background:${bg};color:${textColor};display:flex;align-items:center;justify-content:center;font-size:15px;border:2px solid #020617;box-shadow:0 4px 12px rgba(0,0,0,0.6);">${emoji}</div>`,
            iconSize: [32, 32],
            iconAnchor: [16, 16],
          });

          L.marker([d.lat, d.lng], { icon })
            .bindPopup(
              `<div style="font-family:sans-serif;font-size:12px;color:#0f172a;min-width:170px">
                <strong>${emoji} ${escapeHtml(d.name)}</strong> (${escapeHtml(d.plate || '-')})<br/>
                <span>บริการ: <b>${escapeHtml(d.serviceTypes?.join(' / ') || d.primaryService)}</b></span><br/>
                <span>สถานะ: <b>${escapeHtml(d.currentStatus)}</b> • ⭐ ${Number(d.rating || 0).toFixed(1)}</span><br/>
                <span>GPS: ${d.hasLiveGps ? '🟢 สด (Live Redis)' : '⚪ พิกัดประจำวิน'}</span>
              </div>`,
            )
            .addTo(layersRef.current.drivers);
        });
    }
  }, [fleet, heatmapCells, serviceFilter, showHeatmap, showStations]);

  const handleCancelTrip = async (tripId: string) => {
    const reason = window.prompt('ระบุเหตุผลในการยกเลิกทริปฉุกเฉิน:', 'ยกเลิกโดยศูนย์ควบคุมปฏิบัติการ');
    if (reason === null) return;
    try {
      await adminFetch(`/api/v1/admin/trips/${tripId}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason }),
      });
      notify(`ยกเลิกทริป #${tripId.slice(0, 8)} สำเร็จ`);
      fetchWarRoomData();
    } catch (e: any) {
      setError(e.message);
    }
  };

  const handleCompleteTrip = async (tripId: string) => {
    if (!window.confirm('ยืนยันบังคับจบงานทริปนี้จากศูนย์ควบคุม?')) return;
    try {
      const res = await adminFetch<{ message?: string }>(`/api/v1/admin/trips/${tripId}/complete`, { method: 'POST' });
      notify(res?.message || `บังคับจบงานทริป #${tripId.slice(0, 8)} สำเร็จ`);
      fetchWarRoomData();
    } catch (e: any) {
      setError(e.message);
    }
  };

  const handleManualAssign = async (tripId: string, driverId: string) => {
    if (!driverId) return;
    try {
      const res = await adminFetch<{ message?: string }>(`/api/v1/admin/trips/${tripId}/assign`, {
        method: 'POST',
        body: JSON.stringify({ driverId }),
      });
      notify(res?.message || `โอนย้าย/จ่ายงานทริป #${tripId.slice(0, 8)} สำเร็จ`);
      fetchWarRoomData();
    } catch (e: any) {
      setError(e.message);
    }
  };

  const drivers = fleet?.drivers || [];
  const motoCount = drivers.filter((d) => d.primaryService === 'MOTO').length;
  const taxiCount = drivers.filter((d) => d.primaryService === 'TAXI').length;
  const activeTrips = (fleet?.activeTrips || []).filter(
    (t) => serviceFilter === 'ALL' || t.serviceType === serviceFilter,
  );

  return (
    <div className="p-4 sm:p-6 space-y-4 sm:space-y-5">
      {/* Control Toolbar */}
      <div className="admin-glass rounded-2xl p-3 sm:p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 max-w-full">
          <div className="flex items-center gap-2 pr-3 border-r border-white/10">
            <Radio className={`w-4 h-4 ${autoRefresh ? 'text-emerald-400 animate-pulse' : 'text-sky-400'}`} />
            <span className="text-xs font-black text-white">แผนที่จุดวิน &amp; พิกัดรถ</span>
            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400">
              OpenStreetMap 0฿ • โหลดตามต้องการ
            </span>
          </div>

          {/* Service Filter */}
          <div className="flex items-center overflow-x-auto max-w-full bg-slate-950 p-1 rounded-xl border border-white/5 text-xs font-bold whitespace-nowrap">
            {[
              { id: 'ALL', label: `ทั้งหมด (${drivers.length})` },
              { id: 'MOTO', label: `🛵 วิน (${motoCount})` },
              { id: 'TAXI', label: `🚕 แท็กซี่ (${taxiCount})` },
            ].map((tab) => (
              <button
                key={tab.id}
                onClick={() => setServiceFilter(tab.id as any)}
                className={`px-3 py-1.5 rounded-lg transition-all ${
                  serviceFilter === tab.id
                    ? 'bg-emerald-500 text-slate-950 font-black'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Layer Toggles */}
          <button
            onClick={() => setShowHeatmap((v) => !v)}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 border transition-all ${
              showHeatmap
                ? 'bg-red-500/15 text-red-300 border-red-500/30'
                : 'bg-slate-950 text-slate-500 border-white/5'
            }`}
          >
            <Flame className="w-3.5 h-3.5" />
            <span>H3 Heatmap {heatmapLive ? '(Live)' : '(Baseline)'}</span>
          </button>

          <button
            onClick={() => setShowStations((v) => !v)}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 border transition-all ${
              showStations
                ? 'bg-sky-500/15 text-sky-300 border-sky-500/30'
                : 'bg-slate-950 text-slate-500 border-white/5'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>จุดวิน ({fleet?.stations?.length || 0})</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setMapTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            className="px-3 py-1.5 rounded-xl bg-slate-950 hover:bg-white/10 border border-white/10 text-xs font-bold text-slate-200 transition-colors"
            title="สลับธีมแผนที่มืด/สว่าง"
          >
            {mapTheme === 'dark' ? '🌙 แผนที่มืด' : '☀️ แผนที่สว่าง'}
          </button>
          <button
            type="button"
            onClick={() => setAutoRefresh((v) => !v)}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all ${
              autoRefresh
                ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                : 'bg-slate-950 text-slate-400 border-white/10 hover:text-white'
            }`}
          >
            รีเฟรชอัตโนมัติ 60วิ: {autoRefresh ? 'เปิด' : 'ปิด'}
          </button>
          <button
            type="button"
            onClick={fetchWarRoomData}
            className="px-3.5 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-xs font-bold text-slate-950 flex items-center gap-1.5 transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>ดึงข้อมูลล่าสุด</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3.5 rounded-2xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs font-bold flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {actionToast && (
        <div className="p-3.5 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-bold flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{actionToast}</span>
        </div>
      )}

      {/* Main Split: Leaflet Map + Active Trips Sidebar */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-5">
        <div className="xl:col-span-2 admin-glass rounded-3xl overflow-hidden flex flex-col">
          <div className={`relative h-[320px] sm:h-[440px] xl:h-[540px] w-full ${mapTheme === 'dark' ? 'bg-slate-950 gozipp-osm-dark' : 'bg-slate-200'}`}>
            <div ref={mapContainerRef} className="w-full h-full z-10" />
            {/* Legend */}
            <div className="absolute bottom-3 left-3 z-[400] bg-slate-950/90 backdrop-blur-md border border-white/10 rounded-xl px-3 py-2 text-[11px] text-slate-300 flex flex-wrap items-center gap-3 pointer-events-none">
              <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-emerald-500" /> 🛵 วินว่าง</span>
              <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-yellow-400" /> 🚕 แท็กซี่ว่าง</span>
              <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-blue-500" /> กำลังวิ่งงาน</span>
              <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-red-500/60 border border-red-400" /> โซนความต้องการสูง (H3)</span>
            </div>
          </div>
          <div className="px-5 py-3 bg-slate-950/80 border-t border-white/5 flex flex-wrap items-center justify-between text-xs text-slate-400 gap-2">
            <div className="flex items-center gap-4">
              <span className="flex items-center gap-1.5"><Bike className="w-3.5 h-3.5 text-emerald-400" /> วิน: <strong className="text-white">{motoCount}</strong></span>
              <span className="flex items-center gap-1.5"><Car className="w-3.5 h-3.5 text-amber-400" /> แท็กซี่: <strong className="text-white">{taxiCount}</strong></span>
              <span className="flex items-center gap-1.5"><MapPin className="w-3.5 h-3.5 text-sky-400" /> จุดวิน: <strong className="text-white">{fleet?.stations?.length || 0}</strong></span>
            </div>
            <span className="text-[11px] font-mono text-slate-400">
              {fleet?.timestamp
                ? `ข้อมูล ณ เวลา ${new Date(fleet.timestamp).toLocaleTimeString('th-TH')} น.${autoRefresh ? ' (อัปเดตทุก 60 วิ)' : ' (โหมดเปิดดูตามต้องการ)'}`
                : 'กำลังโหลดข้อมูล...'}
            </span>
          </div>
        </div>

        {/* Active Trips Command Column */}
        <div className="admin-glass rounded-3xl p-5 flex flex-col max-h-[595px]">
          <div className="flex items-center justify-between pb-4 border-b border-white/5">
            <div>
              <h3 className="text-sm font-black text-white flex items-center gap-2">
                <Navigation className="w-4 h-4 text-emerald-400" />
                เที่ยววิ่งกำลังดำเนินการ ({activeTrips.length})
              </h3>
              <p className="text-[11px] text-slate-400 mt-0.5">
                รองรับทั้งวิน แท็กซี่ระบุปลายทาง และแท็กซี่มิเตอร์เปิด
              </p>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto space-y-3 mt-4 pr-1 admin-scrollbar">
            {activeTrips.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center py-16 text-slate-500">
                <CheckCircle2 className="w-10 h-10 text-emerald-500/30 mb-2" />
                <div className="text-xs font-bold text-slate-400">ไม่มีเที่ยววิ่งค้างอยู่ในขณะนี้</div>
                <div className="text-[11px] text-slate-500 mt-1">กดปุ่ม &quot;ดึงข้อมูลล่าสุด&quot; เมื่อต้องการตรวจสอบเที่ยววิ่งและพิกัดรถ ณ ขณะนั้น</div>
              </div>
            ) : (
              activeTrips.map((trip) => (
                <div
                  key={trip.id}
                  className="bg-slate-950/90 border border-white/10 rounded-2xl p-3.5 space-y-2.5 text-xs hover:border-emerald-500/30 transition-all"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span
                        className={`px-2 py-0.5 rounded-md text-[10px] font-black ${
                          trip.serviceType === 'TAXI'
                            ? 'bg-amber-400/15 text-amber-300 border border-amber-400/30'
                            : 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                        }`}
                      >
                        {trip.serviceType === 'TAXI' ? '🚕 TAXI' : '🛵 MOTO'}
                      </span>
                      <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-blue-500/15 text-blue-300">
                        {trip.status}
                      </span>
                      {trip.destinationMode === 'OPEN_METER' && (
                        <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-purple-500/15 text-purple-300">
                          มิเตอร์เปิด
                        </span>
                      )}
                    </div>
                    <span className="font-mono font-black text-white">฿{trip.fare}</span>
                  </div>

                  <div className="space-y-1 text-[11px]">
                    <div className="text-slate-200 truncate">
                      <span className="text-emerald-400 mr-1">●</span>รับ: {trip.pickupAddress || 'จุดรับผู้โดยสาร'}
                    </div>
                    <div className="text-slate-400 truncate">
                      <span className="text-amber-400 mr-1">●</span>ส่ง:{' '}
                      {trip.destinationMode === 'OPEN_METER'
                        ? 'แจ้งปลายทางกับคนขับโดยตรง'
                        : trip.destAddress || '-'}
                    </div>
                  </div>

                  <div className="flex items-center justify-between pt-2 border-t border-white/5 text-[11px] gap-2">
                    {trip.shareToken ? (
                      <a
                        href={`${PASSENGER_PUBLIC_URL}/track/${trip.shareToken}`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-sky-400 hover:text-sky-300 font-bold"
                      >
                        <ExternalLink className="w-3 h-3" />
                        <span>ดู Live Track</span>
                      </a>
                    ) : (
                      <span className="text-slate-500 font-mono">#{trip.id.slice(0, 8)}</span>
                    )}

                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={() => handleCancelTrip(trip.id)}
                        className="px-2.5 py-1 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-300 font-bold flex items-center gap-1"
                      >
                        <XCircle className="w-3 h-3" /> ยกเลิก
                      </button>
                      <button
                        onClick={() => handleCompleteTrip(trip.id)}
                        className="px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 font-bold flex items-center gap-1"
                      >
                        <CheckCircle2 className="w-3 h-3" /> จบงาน
                      </button>
                    </div>
                  </div>

                  {/* Manual Dispatch / Re-Assign Driver Control */}
                  <div className="pt-2 border-t border-white/5 flex items-center gap-2">
                    <select
                      defaultValue=""
                      onChange={(e) => {
                        if (e.target.value) {
                          void handleManualAssign(trip.id, e.target.value);
                          e.target.value = '';
                        }
                      }}
                      className="flex-1 bg-slate-900 border border-white/10 rounded-lg px-2 py-1 text-[11px] text-slate-200"
                    >
                      <option value="">⚡ จ่ายงานตรง / ย้ายคนขับ ({drivers.filter((d) => d.approvalStatus === 'APPROVED' && d.currentStatus !== 'SUSPENDED').length} คันพร้อมรับ)</option>
                      {drivers
                        .filter(
                          (d) =>
                            d.approvalStatus === 'APPROVED' &&
                            d.currentStatus !== 'SUSPENDED' &&
                            (d.serviceTypes?.includes(trip.serviceType) || d.primaryService === trip.serviceType || trip.serviceType === 'MOTO'),
                        )
                        .map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.currentStatus === 'IDLE' ? '🟢' : '🔵'} {d.name} ({d.plate || '-'}) • {d.currentStatus}
                          </option>
                        ))}
                    </select>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
