'use client';

import React, { useEffect, useState } from 'react';
import { MapContainer, TileLayer, Marker, useMapEvents } from 'react-leaflet';
import L from 'leaflet';
import { X, Check, MapPin } from 'lucide-react';

interface PickupPinModalProps {
  initialCoords: { lat: number; lng: number };
  onConfirm: (coords: { lat: number; lng: number }) => void;
  onClose: () => void;
}

const pinIcon = L.divIcon({
  html: '<div style="width:30px;height:30px;border-radius:9999px;background:#00e58b;border:3px solid #041a12;box-shadow:0 4px 14px rgba(0,0,0,0.45);display:flex;align-items:center;justify-content:center;font-size:14px;">📍</div>',
  className: 'gozipp-pickup-pin',
  iconSize: [30, 30],
  iconAnchor: [15, 15],
});

function TapToMove({ onPick }: { onPick: (lat: number, lng: number) => void }) {
  useMapEvents({
    click(e) {
      onPick(Number(e.latlng.lat.toFixed(6)), Number(e.latlng.lng.toFixed(6)));
    },
  });
  return null;
}

export default function PickupPinModal({ initialCoords, onConfirm, onClose }: PickupPinModalProps) {
  const [pin, setPin] = useState(initialCoords);

  useEffect(() => {
    setPin(initialCoords);
  }, [initialCoords.lat, initialCoords.lng]);

  return (
    <div className="fixed inset-0 z-[70] bg-black/80 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="bg-[#091b27] border-t sm:border border-slate-700/80 rounded-t-3xl sm:rounded-3xl w-full max-w-md overflow-hidden shadow-2xl flex flex-col max-h-[88dvh]">
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <MapPin className="w-5 h-5 text-[#00e58b] shrink-0" />
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-white truncate">ตรวจและขยับหมุดจุดรับ</h3>
              <p className="text-[11px] text-slate-400">แตะบนแผนที่เพื่อย้ายหมุด (โหลดครั้งเดียว ไม่กินเน็ต)</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="ปิดแผนที่"
            className="w-9 h-9 rounded-full bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center justify-center shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="h-[320px] w-full relative bg-[#0f172a] gozipp-osm-dark">
          <MapContainer
            center={[initialCoords.lat, initialCoords.lng]}
            zoom={17}
            scrollWheelZoom={true}
            zoomControl={true}
            attributionControl={true}
            className="w-full h-full"
          >
            <TileLayer
              url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
              attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
              maxZoom={19}
              updateWhenIdle={true}
              updateWhenZooming={false}
              keepBuffer={2}
            />
            <TapToMove onPick={(lat, lng) => setPin({ lat, lng })} />
            <Marker position={[pin.lat, pin.lng]} icon={pinIcon} />
          </MapContainer>
        </div>

        <div className="p-4 space-y-3 bg-[#091b27]">
          <div className="text-xs font-mono text-slate-300 bg-slate-950/70 border border-slate-800 rounded-xl px-3 py-2 flex items-center justify-between">
            <span className="text-slate-400">พิกัดที่เลือก</span>
            <span className="text-[#00e58b] font-bold">
              {pin.lat.toFixed(6)}, {pin.lng.toFixed(6)}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={onClose}
              className="min-h-11 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-sm"
            >
              ยกเลิก
            </button>
            <button
              type="button"
              onClick={() => onConfirm(pin)}
              className="min-h-11 rounded-xl bg-[#00e58b] hover:bg-[#00d075] text-[#041a12] font-black text-sm flex items-center justify-center gap-1.5"
            >
              <Check className="w-4 h-4" />
              ยืนยันจุดรับนี้
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
