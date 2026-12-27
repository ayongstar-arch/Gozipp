'use client';
/**
 * DemandHeatmapView.tsx — Driver Demand Hotspots (H3-style hexagonal grid)
 * Shows roaming drivers where passengers are requesting rides (loaded on demand).
 * 0 THB: OpenStreetMap standard tiles (dark filter) + self-hosted GOZIPP API.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { MapContainer, TileLayer, Polygon, Marker, Tooltip, useMap } from 'react-leaflet';
import L from 'leaflet';
import { API_BASE_URL } from '../constants';

interface HeatCell {
  cellId: string;
  center: { lat: number; lng: number };
  vertices: [number, number][];
  demandLevel: 'HIGH' | 'MEDIUM' | 'LOW' | string;
  demandScore: number;
  label: string;
  waitingPassengers?: number;
  recentRequests?: number;
}

interface HeatmapResponse {
  source?: 'LIVE_TRIPS_60MIN' | 'BASELINE_PROFILE' | string;
  updatedAt: string;
  cells: HeatCell[];
}

interface Props {
  myLocation: { lat: number; lng: number } | null;
  serviceType?: 'MOTO' | 'TAXI';
  onClose: () => void;
}

const LEVEL_STYLE: Record<string, { color: string; fill: number; text: string }> = {
  HIGH: { color: '#ef4444', fill: 0.45, text: 'สูงมาก' },
  MEDIUM: { color: '#f59e0b', fill: 0.32, text: 'ปานกลาง' },
  LOW: { color: '#10b981', fill: 0.16, text: 'ต่ำ' },
};

const REFRESH_MS = 60_000;

const buildGoogleMapsUrl = (lat: number, lng: number) =>
  `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=driving`;

const Recenter: React.FC<{ lat: number; lng: number }> = ({ lat, lng }) => {
  const map = useMap();
  useEffect(() => {
    map.setView([lat, lng], 15);
  }, [lat, lng, map]);
  return null;
};

const DemandHeatmapView: React.FC<Props> = ({ myLocation, serviceType = 'MOTO', onClose }) => {
  const [data, setData] = useState<HeatmapResponse | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<HeatCell | null>(null);

  const center = myLocation || { lat: 13.7563, lng: 100.5018 };

  const load = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `${API_BASE_URL}/api/v1/passenger/demand-heatmap?lat=${center.lat}&lng=${center.lng}`,
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json: HeatmapResponse = await res.json();
      setData(json);
    } catch (e: any) {
      setError('ไม่สามารถโหลดข้อมูลโซนผู้โดยสารได้ กรุณาลองใหม่');
    } finally {
      setIsLoading(false);
    }
    // Round to ~100m so small GPS jitter doesn't refetch constantly
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [center.lat.toFixed(3), center.lng.toFixed(3)]);

  useEffect(() => {
    void load();
  }, [load]);

  const cells = data?.cells || [];
  const hottest = [...cells].sort((a, b) => b.demandScore - a.demandScore)[0];
  const totalWaiting = cells.reduce((s, c) => s + (c.waitingPassengers || 0), 0);
  const isLive = data?.source === 'LIVE_TRIPS_60MIN';

  const meIcon = L.divIcon({
    html: `<div style="background:${serviceType === 'TAXI' ? '#f59e0b' : '#10b981'};width:36px;height:36px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:18px;border:3px solid white;box-shadow:0 4px 12px rgba(0,0,0,.4)">${serviceType === 'TAXI' ? '🚕' : '🛵'}</div>`,
    className: 'custom-marker-icon',
    iconSize: [36, 36],
    iconAnchor: [18, 18],
  });

  return (
    <div className="absolute inset-0 z-50 bg-slate-950 flex flex-col">
      {/* Header */}
      <div className="p-4 bg-slate-900 border-b border-slate-800 flex items-center justify-between">
        <div>
          <div className="text-lg font-black text-white flex items-center gap-2">🔥 โซนผู้โดยสารหนาแน่น</div>
          <div className="text-[11px] text-slate-400 flex items-center gap-1.5 mt-0.5">
            <span className={`w-2 h-2 rounded-full ${isLive ? 'bg-emerald-400 animate-pulse' : 'bg-slate-500'}`} />
            {isLive ? 'ข้อมูลสดจากการเรียกรถ 60 นาทีล่าสุด' : 'ข้อมูลประมาณการ (ยังไม่มีการเรียกรถในพื้นที่)'}
            {' · '}อัปเดตทุก 1 นาที
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => void load()}
            disabled={isLoading}
            className="bg-slate-800 hover:bg-slate-700 text-white w-10 h-10 rounded-xl border border-slate-700 disabled:opacity-50"
            title="รีเฟรช"
          >
            {isLoading ? '⏳' : '🔄'}
          </button>
          <button
            onClick={onClose}
            className="bg-slate-800 hover:bg-slate-700 text-white w-10 h-10 rounded-xl border border-slate-700"
            title="ปิด"
          >
            ✕
          </button>
        </div>
      </div>

      {/* Map */}
      <div className="flex-1 relative">
        <MapContainer center={[center.lat, center.lng]} zoom={15} className="w-full h-full gozipp-osm-dark" zoomControl={false}>
          <TileLayer
            url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
            maxZoom={19}
            updateWhenIdle={true}
            updateWhenZooming={false}
            keepBuffer={2}
          />
          <Recenter lat={center.lat} lng={center.lng} />
          {cells.map((c) => {
            const st = LEVEL_STYLE[c.demandLevel] || LEVEL_STYLE.LOW;
            return (
              <Polygon
                key={c.cellId}
                positions={c.vertices}
                pathOptions={{
                  color: st.color,
                  weight: selected?.cellId === c.cellId ? 3 : 1.5,
                  fillColor: st.color,
                  fillOpacity: st.fill,
                }}
                eventHandlers={{ click: () => setSelected(c) }}
              >
                <Tooltip direction="center" permanent className="!bg-transparent !border-0 !shadow-none">
                  <span style={{ color: 'white', fontWeight: 800, fontSize: 12, textShadow: '0 1px 3px #000' }}>
                    {c.demandScore}
                  </span>
                </Tooltip>
              </Polygon>
            );
          })}
          {myLocation && <Marker position={[myLocation.lat, myLocation.lng]} icon={meIcon} />}
        </MapContainer>

        {/* Legend */}
        <div className="absolute top-3 left-3 z-[400] bg-slate-900/90 border border-slate-700 rounded-xl p-2.5 text-[11px] text-slate-300 space-y-1">
          {(['HIGH', 'MEDIUM', 'LOW'] as const).map((lv) => (
            <div key={lv} className="flex items-center gap-2">
              <span className="w-3 h-3 rounded-sm" style={{ background: LEVEL_STYLE[lv].color }} />
              ความต้องการ{LEVEL_STYLE[lv].text}
            </div>
          ))}
        </div>

        {error && (
          <div className="absolute top-3 right-3 left-36 z-[400] bg-red-950/90 border border-red-500/40 text-red-200 text-xs rounded-xl p-2.5">
            {error}
          </div>
        )}
      </div>

      {/* Bottom sheet: recommendation */}
      <div className="p-4 bg-slate-900 border-t border-slate-800 space-y-3">
        {(() => {
          const target = selected || hottest;
          if (!target) {
            return <div className="text-sm text-slate-400 text-center py-2">กำลังโหลดข้อมูลโซน...</div>;
          }
          const st = LEVEL_STYLE[target.demandLevel] || LEVEL_STYLE.LOW;
          return (
            <>
              <div className="flex items-center justify-between">
                <div className="min-w-0">
                  <div className="text-[10px] uppercase tracking-wider text-slate-500 font-bold">
                    {selected ? 'โซนที่เลือก' : 'แนะนำ: โซนที่มีผู้โดยสารมากที่สุด'}
                  </div>
                  <div className="text-base font-black text-white truncate">{target.label}</div>
                  <div className="text-xs mt-0.5" style={{ color: st.color }}>
                    คะแนนความต้องการ {target.demandScore}/100 · ระดับ{st.text}
                  </div>
                </div>
                {totalWaiting > 0 && (
                  <div className="text-right shrink-0 ml-3">
                    <div className="text-[10px] text-slate-500 font-bold">รอรถทั้งหมด</div>
                    <div className="text-2xl font-black text-amber-400">{totalWaiting}</div>
                  </div>
                )}
              </div>
              <a
                href={buildGoogleMapsUrl(target.center.lat, target.center.lng)}
                target="_blank"
                rel="noreferrer"
                className="w-full bg-emerald-500 hover:bg-emerald-400 text-white font-black py-3.5 rounded-2xl flex items-center justify-center gap-2 text-base active:scale-[0.98] transition-transform"
              >
                🧭 นำทางไปโซนนี้ด้วย Google Maps (ฟรี)
              </a>
              <div className="text-[10px] text-slate-500 text-center">
                แตะที่รังผึ้งบนแผนที่เพื่อเลือกโซนอื่น · ระบบยังส่งงานให้คุณตามปกติขณะเปิดหน้านี้
              </div>
            </>
          );
        })()}
      </div>
    </div>
  );
};

export default DemandHeatmapView;
