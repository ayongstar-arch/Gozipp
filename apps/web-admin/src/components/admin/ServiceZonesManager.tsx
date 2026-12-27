'use client';

import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  MapPin,
  Globe,
  ShieldCheck,
  Power,
  Plus,
  Trash2,
  Edit2,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  Sparkles,
  Car,
  Bike,
  Crosshair,
  TrendingUp,
} from 'lucide-react';
import { adminFetch } from '@/lib/adminApi';
import { escapeHtml } from '@/lib/sanitizeHtml';

type GeoRolloutMode = 'ALL_THAILAND' | 'RESTRICTED_ZONES';
type ZoneShapeType = 'CIRCLE' | 'POLYGON';

interface ServiceZone {
  id: string;
  name: string;
  province: string;
  description?: string;
  shapeType?: ZoneShapeType;
  centerLat: number;
  centerLng: number;
  radiusKm: number;
  polygonCoords?: Array<[number, number]>;
  openTime?: string;
  closeTime?: string;
  isActive: boolean;
  allowMoto: boolean;
  allowTaxi: boolean;
  isPilot: boolean;
  updatedAt?: string;
}

interface OutOfZoneHotspot {
  key: string;
  lat: number;
  lng: number;
  count: number;
  sampleAddress: string;
  lastSeen: string;
  services: Record<string, number>;
}

interface ZonesConfigResponse {
  mode: GeoRolloutMode;
  zones: ServiceZone[];
  presets: Omit<ServiceZone, 'isActive' | 'updatedAt'>[];
  outOfZoneSummary: {
    totalAttempts: number;
    hotspots: OutOfZoneHotspot[];
  };
}

export default function ServiceZonesManager() {
  const mapRef = useRef<HTMLDivElement | null>(null);
  const leafletMapRef = useRef<any>(null);
  const leafletLibRef = useRef<any>(null);
  const overlayLayerRef = useRef<any>(null);
  const draftLayerRef = useRef<any>(null);

  const [mode, setMode] = useState<GeoRolloutMode>('ALL_THAILAND');
  const [zones, setZones] = useState<ServiceZone[]>([]);
  const [presets, setPresets] = useState<Omit<ServiceZone, 'isActive' | 'updatedAt'>[]>([]);
  const [hotspots, setHotspots] = useState<OutOfZoneHotspot[]>([]);
  const [totalOutAttempts, setTotalOutAttempts] = useState(0);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [mapTheme, setMapTheme] = useState<'dark' | 'light'>('dark');
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Create/Edit Zone Form (supports CIRCLE & POLYGON + Operating Hours)
  const [form, setForm] = useState<{
    id: string;
    name: string;
    province: string;
    description: string;
    shapeType: ZoneShapeType;
    centerLat: number;
    centerLng: number;
    radiusKm: number;
    polygonCoords: Array<[number, number]>;
    openTime: string;
    closeTime: string;
    isActive: boolean;
    allowMoto: boolean;
    allowTaxi: boolean;
    isPilot: boolean;
  }>({
    id: '',
    name: '',
    province: 'สมุทรปราการ',
    description: '',
    shapeType: 'CIRCLE',
    centerLat: 13.5991,
    centerLng: 100.6350,
    radiusKm: 15,
    polygonCoords: [],
    openTime: '',
    closeTime: '',
    isActive: true,
    allowMoto: true,
    allowTaxi: true,
    isPilot: true,
  });

  const shapeModeRef = useRef<ZoneShapeType>('CIRCLE');
  shapeModeRef.current = form.shapeType;

  const notify = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 4000);
  };

  const loadZones = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await adminFetch<ZonesConfigResponse>('/api/v1/admin/zones');
      setMode(data?.mode || 'ALL_THAILAND');
      setZones(Array.isArray(data?.zones) ? data.zones : []);
      setPresets(Array.isArray(data?.presets) ? data.presets : []);
      setHotspots(Array.isArray(data?.outOfZoneSummary?.hotspots) ? data.outOfZoneSummary.hotspots : []);
      setTotalOutAttempts(data?.outOfZoneSummary?.totalAttempts || 0);
    } catch (e: any) {
      setError(e?.message || 'ไม่สามารถโหลดข้อมูลพื้นที่ให้บริการได้');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadZones();
  }, [loadZones]);

  // Initialize Leaflet Map (0 THB OpenStreetMap, On-Demand Tile Loading)
  useEffect(() => {
    if (!mapRef.current || leafletMapRef.current) return;
    let cancelled = false;

    (async () => {
      const L = (await import('leaflet')).default;
      if (cancelled || !mapRef.current) return;

      leafletLibRef.current = L;
      // Default focus centered on Samut Prakan & Southern Bangkok
      const map = L.map(mapRef.current, {
        center: [13.635, 100.635],
        zoom: 11,
      });

      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors',
        maxZoom: 19,
        updateWhenIdle: true,
        updateWhenZooming: false,
        keepBuffer: 2,
      }).addTo(map);

      overlayLayerRef.current = L.layerGroup().addTo(map);
      draftLayerRef.current = L.layerGroup().addTo(map);

      // Click on map: if POLYGON mode, append vertex; if CIRCLE mode, set center
      map.on('click', (ev: any) => {
        const lat = Number(ev.latlng.lat.toFixed(5));
        const lng = Number(ev.latlng.lng.toFixed(5));
        if (shapeModeRef.current === 'POLYGON') {
          setForm((prev) => ({
            ...prev,
            centerLat: lat,
            centerLng: lng,
            polygonCoords: [...prev.polygonCoords, [lat, lng]],
          }));
        } else {
          setForm((prev) => ({ ...prev, centerLat: lat, centerLng: lng }));
        }
      });

      leafletMapRef.current = map;
      setTimeout(() => map.invalidateSize(), 200);
    })();

    return () => {
      cancelled = true;
      if (leafletMapRef.current) {
        leafletMapRef.current.remove();
        leafletMapRef.current = null;
      }
    };
  }, []);

  // Render configured zones & out-of-zone hotspots
  useEffect(() => {
    const L = leafletLibRef.current;
    const layer = overlayLayerRef.current;
    if (!L || !layer) return;

    layer.clearLayers();

    zones.forEach((z) => {
      const color = z.isActive ? '#22c55e' : '#64748b';
      const popupHtml = `<div style="font-family:sans-serif;font-size:12px;color:#0f172a">
            <strong>${escapeHtml(z.name)}</strong><br/>
            <span>จ.${escapeHtml(z.province)} • ${z.shapeType === 'POLYGON' ? `หลายเหลี่ยม (${Number(z.polygonCoords?.length || 0)} จุด)` : `รัศมี ${Number(z.radiusKm || 0)} กม.`}</span><br/>
            ${z.openTime && z.closeTime ? `<span>เวลาทำการ: ${escapeHtml(z.openTime)}–${escapeHtml(z.closeTime)} น.</span><br/>` : ''}
            <span>สถานะ: <b>${z.isActive ? '🟢 เปิดให้บริการ' : '⚪ ปิดชั่วคราว'}</b></span><br/>
            <span>🛵 วิน: ${z.allowMoto ? 'เปิด' : 'ปิด'} | 🚕 แท็กซี่: ${z.allowTaxi ? 'เปิด' : 'ปิด'}</span>
          </div>`;

      if (z.shapeType === 'POLYGON' && Array.isArray(z.polygonCoords) && z.polygonCoords.length >= 3) {
        L.polygon(z.polygonCoords, {
          color,
          weight: z.isActive ? 2.5 : 1.5,
          dashArray: z.isActive ? undefined : '6,6',
          fillColor: color,
          fillOpacity: z.isActive ? 0.18 : 0.06,
        })
          .bindPopup(popupHtml)
          .addTo(layer);
      } else {
        L.circle([z.centerLat, z.centerLng], {
          radius: z.radiusKm * 1000,
          color,
          weight: z.isActive ? 2.5 : 1.5,
          dashArray: z.isActive ? undefined : '6,6',
          fillColor: color,
          fillOpacity: z.isActive ? 0.16 : 0.05,
        })
          .bindPopup(popupHtml)
          .addTo(layer);
      }

      L.circleMarker([z.centerLat, z.centerLng], {
        radius: 5,
        color,
        fillColor: '#ffffff',
        fillOpacity: 1,
        weight: 2,
      }).addTo(layer);
    });

    // Out-of-zone demand hotspots (Orange markers)
    hotspots.forEach((h) => {
      L.circleMarker([h.lat, h.lng], {
        radius: Math.min(18, 6 + h.count * 2),
        color: '#f97316',
        fillColor: '#fb923c',
        fillOpacity: 0.65,
        weight: 2,
      })
        .bindPopup(
          `<div style="font-family:sans-serif;font-size:12px;color:#0f172a">
            <strong>🔥 ความต้องการนอกพื้นที่ (${Number(h.count || 0)} ครั้ง)</strong><br/>
            <span>${escapeHtml(h.sampleAddress)}</span>
          </div>`,
        )
        .addTo(layer);
    });
  }, [zones, hotspots]);

  // Render live draft preview circle or polygon when creating/editing
  useEffect(() => {
    const L = leafletLibRef.current;
    const draft = draftLayerRef.current;
    if (!L || !draft) return;

    draft.clearLayers();
    if (form.shapeType === 'POLYGON' && form.polygonCoords.length > 0) {
      form.polygonCoords.forEach((pt) => {
        L.circleMarker(pt, { radius: 4, color: '#38bdf8', fillColor: '#ffffff', fillOpacity: 1 }).addTo(draft);
      });
      if (form.polygonCoords.length >= 3) {
        L.polygon(form.polygonCoords, {
          color: '#38bdf8',
          weight: 2,
          dashArray: '4,4',
          fillColor: '#38bdf8',
          fillOpacity: 0.15,
        }).addTo(draft);
      } else if (form.polygonCoords.length === 2) {
        L.polyline(form.polygonCoords, { color: '#38bdf8', weight: 2, dashArray: '4,4' }).addTo(draft);
      }
    } else if (form.name.trim() || form.id) {
      L.circle([form.centerLat, form.centerLng], {
        radius: form.radiusKm * 1000,
        color: '#38bdf8',
        weight: 2,
        dashArray: '4,4',
        fillColor: '#38bdf8',
        fillOpacity: 0.1,
      }).addTo(draft);
    }
  }, [form.shapeType, form.polygonCoords, form.centerLat, form.centerLng, form.radiusKm, form.name, form.id]);

  const focusMap = (lat: number, lng: number, radiusKm: number) => {
    const map = leafletMapRef.current;
    if (!map) return;
    const zoom = radiusKm >= 18 ? 10 : radiusKm >= 10 ? 11 : 12;
    map.flyTo([lat, lng], zoom, { duration: 0.6 });
  };

  const handleModeChange = async (nextMode: GeoRolloutMode) => {
    if (nextMode === mode) return;
    setSaving(true);
    setError(null);
    try {
      await adminFetch('/api/v1/admin/zones/mode', {
        method: 'POST',
        body: JSON.stringify({ mode: nextMode }),
      });
      setMode(nextMode);
      notify(
        nextMode === 'RESTRICTED_ZONES'
          ? 'เปิดโหมดจำกัดพื้นที่นำร่องแล้ว (รับงานเฉพาะโซนที่เปิด ON)'
          : 'เปิดให้บริการทั่วประเทศไทยแล้ว (All Thailand)',
      );
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };

  const handleToggleZone = async (
    z: ServiceZone,
    patch: Partial<Pick<ServiceZone, 'isActive' | 'allowMoto' | 'allowTaxi' | 'isPilot'>>,
  ) => {
    setError(null);
    try {
      await adminFetch(`/api/v1/admin/zones/${encodeURIComponent(z.id)}/toggle`, {
        method: 'POST',
        body: JSON.stringify(patch),
      });
      notify(`อัปเดตการตั้งค่า "${z.name}" สำเร็จ`);
      loadZones();
    } catch (e: any) {
      setError(e.message);
    }
  };

  const handleQuickAddPreset = async (preset: Omit<ServiceZone, 'isActive' | 'updatedAt'>) => {
    setSaving(true);
    setError(null);
    try {
      await adminFetch('/api/v1/admin/zones', {
        method: 'POST',
        body: JSON.stringify({ ...preset, isActive: true }),
      });
      notify(`เพิ่มและเปิดใช้งาน "${preset.name}" เรียบร้อยแล้ว`);
      focusMap(preset.centerLat, preset.centerLng, preset.radiusKm);
      loadZones();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };

  const handleSaveForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) return;
    setSaving(true);
    setError(null);
    try {
      await adminFetch('/api/v1/admin/zones', {
        method: 'POST',
        body: JSON.stringify(form),
      });
      notify(`บันทึกโซน "${form.name}" สำเร็จ`);
      focusMap(form.centerLat, form.centerLng, form.radiusKm);
      setForm({
        id: '',
        name: '',
        province: 'สมุทรปราการ',
        description: '',
        shapeType: 'CIRCLE',
        centerLat: 13.5991,
        centerLng: 100.6350,
        radiusKm: 15,
        polygonCoords: [],
        openTime: '',
        closeTime: '',
        isActive: true,
        allowMoto: true,
        allowTaxi: true,
        isPilot: true,
      });
      loadZones();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteZone = async (z: ServiceZone) => {
    if (!window.confirm(`ยืนยันลบโซนพื้นที่ "${z.name}"?`)) return;
    try {
      await adminFetch(`/api/v1/admin/zones/${encodeURIComponent(z.id)}`, { method: 'DELETE' });
      notify(`ลบโซน "${z.name}" สำเร็จ`);
      loadZones();
    } catch (e: any) {
      setError(e.message);
    }
  };

  const activeCount = zones.filter((z) => z.isActive).length;
  const existingIds = new Set(zones.map((z) => z.id));

  return (
    <div className="p-4 sm:p-6 space-y-4 sm:space-y-6">
      {/* MASTER ROLLOUT MODE BANNER */}
      <div className="admin-glass rounded-3xl p-6 border border-emerald-500/20 flex flex-col lg:flex-row lg:items-center justify-between gap-5">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2">
            <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
              Geo-Fenced Pilot Launch Control
            </span>
            <span className="text-xs font-bold text-slate-400">
              เปิดใช้งานอยู่ <strong className="text-emerald-400">{activeCount}</strong> / {zones.length} โซน
            </span>
          </div>
          <h2 className="text-lg font-black text-white">
            ศูนย์ควบคุมการเปิดพื้นที่ให้บริการ (เลือกเปิดนำร่องทีละจังหวัด/โซน)
          </h2>
          <p className="text-xs text-slate-400 max-w-2xl">
            เลือกโหมด &quot;จำกัดเฉพาะโซนนำร่อง&quot; เพื่อทดลองระบบเฉพาะพื้นที่ เช่น <strong>จังหวัดสมุทรปราการ</strong> ก่อน
            แล้วค่อยคลิกเปิดโซนอื่นเพิ่มได้ทันทีโดยไม่ต้องแก้โค้ดหรือ Deploy ใหม่
          </p>
        </div>

        <div className="flex items-center gap-2 bg-slate-950 p-1.5 rounded-2xl border border-white/10 shrink-0">
          <button
            disabled={saving}
            onClick={() => handleModeChange('RESTRICTED_ZONES')}
            className={`px-4 py-2.5 rounded-xl text-xs font-black flex items-center gap-2 transition-all ${
              mode === 'RESTRICTED_ZONES'
                ? 'bg-emerald-500 text-slate-950 shadow-lg shadow-emerald-500/25'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <ShieldCheck className="w-4 h-4" />
            <span>จำกัดเฉพาะโซนที่เปิด (Pilot)</span>
          </button>
          <button
            disabled={saving}
            onClick={() => handleModeChange('ALL_THAILAND')}
            className={`px-4 py-2.5 rounded-xl text-xs font-black flex items-center gap-2 transition-all ${
              mode === 'ALL_THAILAND'
                ? 'bg-sky-400 text-slate-950 shadow-lg shadow-sky-400/25'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <Globe className="w-4 h-4" />
            <span>เปิดทั่วประเทศ</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3.5 rounded-2xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs font-bold flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" /> {error}
        </div>
      )}
      {toast && (
        <div className="p-3.5 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-bold flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" /> {toast}
        </div>
      )}

      {/* QUICK-ADD THAILAND PROVINCE PRESETS */}
      <div className="admin-glass rounded-2xl p-4 space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-black text-white flex items-center gap-1.5">
            <Sparkles className="w-4 h-4 text-amber-400" />
            เพิ่มโซนจังหวัด/พื้นที่ยอดนิยมใน 1 คลิก (Quick Presets)
          </span>
          <button
            onClick={loadZones}
            className="text-xs text-slate-400 hover:text-white flex items-center gap-1 font-bold"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> รีเฟรช
          </button>
        </div>
        <div className="flex flex-wrap gap-2">
          {presets.map((p) => {
            const added = existingIds.has(p.id);
            return (
              <button
                key={p.id}
                disabled={saving}
                onClick={() => handleQuickAddPreset(p)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all flex items-center gap-1.5 ${
                  added
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/20'
                    : 'bg-slate-950 border-white/10 text-slate-300 hover:border-emerald-500/50 hover:text-white'
                }`}
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{p.province}: {p.name.replace(/^โซนจังหวัด/, '').replace(/^โซน/, '')}</span>
                <span className="text-[10px] font-mono opacity-70">({p.radiusKm} กม.)</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* MAP + ZONE LIST */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        {/* Interactive Zone Map (2 cols) */}
        <div className="xl:col-span-2 admin-glass rounded-3xl overflow-hidden flex flex-col">
          <div className="px-5 py-3.5 border-b border-white/5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-black text-white flex items-center gap-2">
              <Crosshair className="w-4 h-4 text-sky-400" />
              แผนที่ขอบเขตพื้นที่ให้บริการ — คลิกบนแผนที่เพื่อเลือกจุดศูนย์กลางโซนใหม่
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setMapTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
                className="px-2.5 py-1 rounded-lg bg-slate-950 hover:bg-white/10 border border-white/10 text-[11px] font-bold text-slate-200 transition-colors"
                title="สลับธีมแผนที่มืด/สว่าง"
              >
                {mapTheme === 'dark' ? '🌙 แผนที่มืด' : '☀️ แผนที่สว่าง'}
              </button>
              <span className="text-[11px] font-mono text-slate-400">
                หมุดที่เลือก: {form.centerLat}, {form.centerLng}
              </span>
            </div>
          </div>
          <div className={`relative h-[300px] sm:h-[460px] w-full ${mapTheme === 'dark' ? 'bg-slate-950 gozipp-osm-dark' : 'bg-slate-200'}`}>
            <div ref={mapRef} className="w-full h-full z-10" />
            <div className="absolute bottom-3 left-3 z-[400] bg-slate-950/90 backdrop-blur-md border border-white/10 rounded-xl px-3 py-1.5 text-[11px] text-slate-300 flex flex-wrap items-center gap-3 pointer-events-none">
              <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-emerald-500" /> เปิดให้บริการ (Active)</span>
              <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-slate-500" /> ปิดชั่วคราว (Paused)</span>
              <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-orange-400" /> ความต้องการนอกโซน</span>
            </div>
          </div>
        </div>

        {/* Custom Zone Builder Form (1 col) */}
        <form onSubmit={handleSaveForm} className="admin-glass rounded-3xl p-5 space-y-3.5 text-xs flex flex-col justify-between">
          <div className="space-y-3.5">
            <h3 className="text-sm font-black text-white flex items-center gap-2">
              <MapPin className="w-4 h-4 text-emerald-400" />
              {form.id ? `แก้ไขโซน (${form.id})` : 'สร้างโซนพื้นที่ใหม่เอง'}
            </h3>

            <div>
              <label className="text-slate-400 font-bold block mb-1">ชื่อโซนพื้นที่</label>
              <input
                required
                placeholder="เช่น โซนบางพลี–เมกาบางนา"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white"
              />
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="text-slate-400 font-bold block mb-1">จังหวัด</label>
                <input
                  value={form.province}
                  onChange={(e) => setForm({ ...form, province: e.target.value })}
                  className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="text-slate-400 font-bold block mb-1">รัศมี: <strong className="text-emerald-400">{form.radiusKm} กม.</strong></label>
                <input
                  type="range"
                  min={1}
                  max={50}
                  step={1}
                  value={form.radiusKm}
                  onChange={(e) => setForm({ ...form, radiusKm: parseInt(e.target.value, 10) })}
                  className="w-full accent-emerald-500 mt-2"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="text-slate-400 font-bold block mb-1">Latitude</label>
                <input
                  type="number"
                  step="0.0001"
                  value={form.centerLat}
                  onChange={(e) => setForm({ ...form, centerLat: parseFloat(e.target.value) || 13.5991 })}
                  className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white font-mono"
                />
              </div>
              <div>
                <label className="text-slate-400 font-bold block mb-1">Longitude</label>
                <input
                  type="number"
                  step="0.0001"
                  value={form.centerLng}
                  onChange={(e) => setForm({ ...form, centerLng: parseFloat(e.target.value) || 100.635 })}
                  className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white font-mono"
                />
              </div>
            </div>

            <div>
              <label className="text-slate-400 font-bold block mb-1">รูปแบบขอบเขตพื้นที่ (Geo-Fence Shape)</label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setForm({ ...form, shapeType: 'CIRCLE' })}
                  className={`py-2 px-3 rounded-xl font-bold border ${
                    form.shapeType === 'CIRCLE'
                      ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
                      : 'bg-slate-950 border-white/10 text-slate-400'
                  }`}
                >
                  ⭕ รัศมีวงกลม (Circle)
                </button>
                <button
                  type="button"
                  onClick={() => setForm({ ...form, shapeType: 'POLYGON' })}
                  className={`py-2 px-3 rounded-xl font-bold border ${
                    form.shapeType === 'POLYGON'
                      ? 'bg-sky-500/20 border-sky-500/40 text-sky-300'
                      : 'bg-slate-950 border-white/10 text-slate-400'
                  }`}
                >
                  📐 หลายเหลี่ยม (คลิกบนแผนที่)
                </button>
              </div>
              {form.shapeType === 'POLYGON' && (
                <div className="mt-2 p-2.5 rounded-xl bg-sky-500/10 border border-sky-500/25 flex items-center justify-between text-[11px] text-sky-200">
                  <span>คลิกจุดมุมบนแผนที่แล้ว {form.polygonCoords.length} จุด (ขั้นต่ำ 3 จุด)</span>
                  <button
                    type="button"
                    onClick={() => setForm({ ...form, polygonCoords: [] })}
                    className="px-2 py-0.5 rounded bg-slate-900 text-red-300 font-bold"
                  >
                    ล้างจุด
                  </button>
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="text-slate-400 font-bold block mb-1">เวลาเปิดโซน (ไม่บังคับ)</label>
                <input
                  type="time"
                  value={form.openTime}
                  onChange={(e) => setForm({ ...form, openTime: e.target.value })}
                  className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white font-mono"
                />
              </div>
              <div>
                <label className="text-slate-400 font-bold block mb-1">เวลาปิดโซน (ไม่บังคับ)</label>
                <input
                  type="time"
                  value={form.closeTime}
                  onChange={(e) => setForm({ ...form, closeTime: e.target.value })}
                  className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white font-mono"
                />
              </div>
            </div>

            <div>
              <label className="text-slate-400 font-bold block mb-1">คำอธิบายขอบเขตพื้นที่</label>
              <input
                placeholder="เช่น ปากน้ำ สำโรง บางพลี แพรกษา"
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white"
              />
            </div>

            <div className="grid grid-cols-3 gap-2 pt-1">
              <label className="flex items-center gap-1.5 p-2 rounded-xl bg-slate-950 border border-white/5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.allowMoto}
                  onChange={(e) => setForm({ ...form, allowMoto: e.target.checked })}
                />
                <span className="text-slate-200 font-bold">🛵 วิน</span>
              </label>
              <label className="flex items-center gap-1.5 p-2 rounded-xl bg-slate-950 border border-white/5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.allowTaxi}
                  onChange={(e) => setForm({ ...form, allowTaxi: e.target.checked })}
                />
                <span className="text-slate-200 font-bold">🚕 แท็กซี่</span>
              </label>
              <label className="flex items-center gap-1.5 p-2 rounded-xl bg-slate-950 border border-white/5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.isPilot}
                  onChange={(e) => setForm({ ...form, isPilot: e.target.checked })}
                />
                <span className="text-amber-300 font-bold">Pilot</span>
              </label>
            </div>
          </div>

          <div className="flex gap-2 pt-2">
            {form.id && (
              <button
                type="button"
                onClick={() =>
                  setForm({
                    id: '',
                    name: '',
                    province: 'สมุทรปราการ',
                    description: '',
                    shapeType: 'CIRCLE',
                    centerLat: 13.5991,
                    centerLng: 100.635,
                    radiusKm: 15,
                    polygonCoords: [],
                    openTime: '',
                    closeTime: '',
                    isActive: true,
                    allowMoto: true,
                    allowTaxi: true,
                    isPilot: true,
                  })
                }
                className="px-4 py-2.5 rounded-xl bg-white/5 text-slate-300 font-bold"
              >
                ยกเลิก
              </button>
            )}
            <button
              type="submit"
              disabled={saving}
              className="flex-1 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black shadow-lg shadow-emerald-500/20"
            >
              {saving ? 'กำลังบันทึก...' : form.id ? 'บันทึกการแก้ไขโซน' : 'สร้างและเปิดโซนนี้'}
            </button>
          </div>
        </form>
      </div>

      {/* CONFIGURED ZONES CARDS (1-CLICK SWITCHES) */}
      <div className="space-y-3">
        <h3 className="text-sm font-black text-white">รายการโซนพื้นที่ทั้งหมด ({zones.length} โซน)</h3>
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {zones.map((z) => (
            <div
              key={z.id}
              className={`admin-glass rounded-3xl p-5 border transition-all space-y-4 ${
                z.isActive ? 'border-emerald-500/40 bg-emerald-500/[0.03]' : 'border-white/5 opacity-80'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <button
                  onClick={() => focusMap(z.centerLat, z.centerLng, z.radiusKm)}
                  className="text-left group"
                >
                  <div className="flex items-center gap-2 flex-wrap">
                    <h4 className="font-black text-white text-sm group-hover:text-emerald-400 transition-colors">
                      {z.name}
                    </h4>
                    {z.isPilot && (
                      <span className="text-[9px] font-black px-2 py-0.5 rounded-full bg-amber-400/15 text-amber-300 border border-amber-400/30 uppercase">
                        PILOT
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5">
                    จ.{z.province} •{' '}
                    {z.shapeType === 'POLYGON' ? (
                      <strong className="text-sky-300 font-mono">Polygon ({z.polygonCoords?.length || 0} จุด)</strong>
                    ) : (
                      <>
                        รัศมี <strong className="text-white font-mono">{z.radiusKm} กม.</strong>
                      </>
                    )}
                    {z.openTime && z.closeTime ? ` • 🕒 ${z.openTime}–${z.closeTime}` : ''}
                  </div>
                  {z.description && <p className="text-[11px] text-slate-500 mt-1 line-clamp-2">{z.description}</p>}
                </button>

                <button
                  onClick={() => handleToggleZone(z, { isActive: !z.isActive })}
                  className={`px-3 py-1.5 rounded-xl text-[11px] font-black flex items-center gap-1 shrink-0 transition-all ${
                    z.isActive
                      ? 'bg-emerald-500 text-slate-950 shadow-md shadow-emerald-500/20'
                      : 'bg-slate-800 text-slate-400 hover:text-white'
                  }`}
                >
                  <Power className="w-3.5 h-3.5" />
                  {z.isActive ? 'ON' : 'OFF'}
                </button>
              </div>

              {/* Per-Service Switches (MOTO vs TAXI) */}
              <div className="grid grid-cols-2 gap-2 text-xs">
                <button
                  onClick={() => handleToggleZone(z, { allowMoto: !z.allowMoto })}
                  className={`py-2 px-3 rounded-xl border font-bold flex items-center justify-center gap-1.5 transition-all ${
                    z.allowMoto
                      ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                      : 'bg-slate-950 border-white/5 text-slate-500'
                  }`}
                >
                  <Bike className="w-3.5 h-3.5" />
                  <span>วิน: {z.allowMoto ? 'เปิด' : 'ปิด'}</span>
                </button>
                <button
                  onClick={() => handleToggleZone(z, { allowTaxi: !z.allowTaxi })}
                  className={`py-2 px-3 rounded-xl border font-bold flex items-center justify-center gap-1.5 transition-all ${
                    z.allowTaxi
                      ? 'bg-amber-400/15 border-amber-400/30 text-amber-300'
                      : 'bg-slate-950 border-white/5 text-slate-500'
                  }`}
                >
                  <Car className="w-3.5 h-3.5" />
                  <span>แท็กซี่: {z.allowTaxi ? 'เปิด' : 'ปิด'}</span>
                </button>
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-white/5 text-[11px]">
                <span className="font-mono text-slate-500">
                  {z.centerLat.toFixed(3)}, {z.centerLng.toFixed(3)}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    onClick={() => {
                      setForm({
                        id: z.id,
                        name: z.name,
                        province: z.province,
                        description: z.description || '',
                        shapeType: z.shapeType || 'CIRCLE',
                        centerLat: z.centerLat,
                        centerLng: z.centerLng,
                        radiusKm: z.radiusKm,
                        polygonCoords: z.polygonCoords || [],
                        openTime: z.openTime || '',
                        closeTime: z.closeTime || '',
                        isActive: z.isActive,
                        allowMoto: z.allowMoto,
                        allowTaxi: z.allowTaxi,
                        isPilot: z.isPilot,
                      });
                      focusMap(z.centerLat, z.centerLng, z.radiusKm);
                    }}
                    className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-slate-300"
                    title="แก้ไขโซน"
                  >
                    <Edit2 className="w-3.5 h-3.5" />
                  </button>
                  <button
                    onClick={() => handleDeleteZone(z)}
                    className="p-1.5 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-400"
                    title="ลบโซน"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* OUT-OF-ZONE DEMAND EXPANSION INSIGHTS */}
      <div className="admin-glass rounded-3xl p-6 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-black text-white flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-orange-400" />
              ข้อมูลความต้องการนอกพื้นที่ให้บริการ (Expansion Demand Signals)
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              บันทึกพิกัดที่มีผู้ใช้พยายามเรียกรถนอกโซนที่เปิดอยู่ ({totalOutAttempts} ครั้ง) เพื่อช่วยตัดสินใจว่าควรขยายไปเปิดโซนไหนต่อ
            </p>
          </div>
        </div>

        {hotspots.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-500 bg-slate-950/60 rounded-2xl border border-white/5">
            ยังไม่มีคำขอจากนอกพื้นที่ที่เปิดให้บริการ (ข้อมูลจะเริ่มสะสมอัตโนมัติเมื่อเปิดโหมดจำกัดโซน)
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {hotspots.map((h) => (
              <div
                key={h.key}
                className="p-4 rounded-2xl bg-slate-950/80 border border-orange-500/20 flex items-center justify-between gap-3 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-bold text-white truncate">{h.sampleAddress}</div>
                  <div className="text-[11px] text-orange-300 font-bold mt-0.5">
                    พยายามเรียก {h.count} ครั้ง • {Object.entries(h.services).map(([k, v]) => `${k}:${v}`).join(' ')}
                  </div>
                </div>
                <button
                  onClick={() => {
                    setForm({
                      id: '',
                      name: `โซนขยายใหม่ (${h.sampleAddress.slice(0, 20)})`,
                      province: 'ระบุจังหวัด',
                      description: 'สร้างจากจุดความต้องการนอกพื้นที่',
                      shapeType: 'CIRCLE',
                      centerLat: h.lat,
                      centerLng: h.lng,
                      radiusKm: 10,
                      polygonCoords: [],
                      openTime: '',
                      closeTime: '',
                      isActive: true,
                      allowMoto: true,
                      allowTaxi: true,
                      isPilot: true,
                    });
                    focusMap(h.lat, h.lng, 10);
                  }}
                  className="px-3 py-1.5 rounded-xl bg-orange-500/15 hover:bg-orange-500/25 text-orange-300 font-bold shrink-0"
                >
                  เปิดโซนนี้
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
