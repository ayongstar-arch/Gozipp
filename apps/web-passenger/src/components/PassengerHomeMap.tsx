'use client';

import React, { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { escapeHtml } from '@/lib/sanitizeHtml';

export interface NearbyDriver {
  id: string;
  lat: number;
  lng: number;
  etaMins: number;
  serviceType: 'MOTO' | 'TAXI';
}

interface PassengerHomeMapProps {
  center: { lat: number; lng: number };
  /** False until the phone has reported a real position: the map then shows no pin. */
  located: boolean;
  label: string;
  detail?: string;
  drivers: NearbyDriver[];
  light?: boolean;
  triggerRecenter?: number;
}

const userIcon = (label: string, detail?: string) =>
  L.divIcon({
    className: '',
    iconSize: [0, 0],
    html: `
      <div class="gz-pin">
        <i class="gz-pin-ring"></i><i class="gz-pin-ring gz-pin-ring-2"></i><i class="gz-pin-dot"></i>
        <svg width="34" height="44" viewBox="0 0 34 44"><path d="M17 1C8.2 1 1 8.1 1 16.9 1 28.5 17 43 17 43s16-14.5 16-26.1C33 8.1 25.8 1 17 1Z" fill="#12d98a"/><circle cx="17" cy="16.5" r="6.5" fill="#06231a"/></svg>
        <span><b>${escapeHtml(label)}</b>${detail ? `<small>${escapeHtml(detail)}</small>` : ''}</span>
      </div>`,
  });

// Vehicles seen from above.
const MOTO = `<svg width="22" height="34" viewBox="0 0 22 34"><g stroke="#04211a" stroke-width="1.2"><rect x="8.5" y="1" width="5" height="9" rx="2.5" fill="#0b3b2c"/><rect x="8.5" y="24" width="5" height="9" rx="2.5" fill="#0b3b2c"/><rect x="2" y="8" width="18" height="3.2" rx="1.6" fill="#7dffc8"/><path d="M7 11h8l1 8-1.5 8h-7L6 19Z" fill="#12d98a"/><ellipse cx="11" cy="19" rx="3" ry="4.5" fill="#06231a"/></g></svg>`;
const TAXI = `<svg width="22" height="36" viewBox="0 0 22 36"><g stroke="#2b1c02" stroke-width="1.2"><rect x="2" y="1.5" width="18" height="33" rx="6" fill="#fbbf24"/><path d="M4.5 12c4-2 9-2 13 0l-1 4h-11ZM5.5 27h11l1 3c-4 1.5-9 1.5-13 0Z" fill="#1f2937"/><rect x="7.5" y="19.5" width="7" height="4" rx="1.5" fill="#fff"/></g></svg>`;
const vehicleIcon = (taxi: boolean) =>
  L.divIcon({ className: 'gz-vehicle', iconSize: [22, 36], iconAnchor: [11, 18], html: taxi ? TAXI : MOTO });
const ICONS = { MOTO: vehicleIcon(false), TAXI: vehicleIcon(true) };

export default function PassengerHomeMap({
  center, located, label, detail, drivers, light = false, triggerRecenter,
}: PassengerHomeMapProps) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);

  // Plain Leaflet: react-leaflet 4 breaks when React 19 mounts a component twice.
  useEffect(() => {
    const m = L.map(box.current!, { zoomControl: false, attributionControl: false });
    map.current = m;
    L.control.attribution({ position: 'topright', prefix: false }).addTo(m);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
      maxZoom: 19,
      updateWhenIdle: true,
      updateWhenZooming: false,
    }).addTo(m);
    // Stay filled and centred when the booking sheet changes height.
    const observer = new ResizeObserver(() => m.invalidateSize({ pan: true }));
    observer.observe(box.current!);
    return () => {
      observer.disconnect();
      m.remove();
      map.current = null;
    };
  }, []);

  useEffect(() => {
    map.current?.setView([center.lat, center.lng], 16);
  }, [center.lat, center.lng, triggerRecenter]);

  useEffect(() => {
    if (!map.current || !located) return;
    const pin = L.marker([center.lat, center.lng], {
      icon: userIcon(label, detail), interactive: false, keyboard: false, zIndexOffset: 1000,
    }).addTo(map.current);
    return () => void pin.remove();
  }, [center.lat, center.lng, located, label, detail]);

  useEffect(() => {
    if (!map.current) return;
    const layer = L.layerGroup(
      drivers.map((d) => L.marker([d.lat, d.lng], { icon: ICONS[d.serviceType] || ICONS.MOTO, interactive: false, keyboard: false })),
    ).addTo(map.current);
    return () => void layer.remove();
  }, [drivers]);

  // The tint sits on the parent: Leaflet manages the map element's own classes.
  return (
    <div className={`h-full w-full ${light ? '' : 'gozipp-osm-night'}`}>
      <div ref={box} className="h-full w-full" />
    </div>
  );
}
