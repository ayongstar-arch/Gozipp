'use client';

import React, { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

export interface NearbyDriver {
  id: string;
  lat: number;
  lng: number;
  etaMins: number;
  serviceType: 'MOTO' | 'TAXI';
}

export interface LatLng {
  lat: number;
  lng: number;
}

interface PassengerHomeMapProps {
  /** Where to take the map; every new object moves it. */
  focus: LatLng & { zoom: number };
  label: string;
  movingLabel: string;
  drivers: NearbyDriver[];
  light?: boolean;
  /** The passenger moved the map: the pickup is now whatever lies under the fixed pin. */
  onPin: (center: LatLng) => void;
}

// Vehicles seen from above.
const MOTO = `<svg width="22" height="34" viewBox="0 0 22 34"><g stroke="#04211a" stroke-width="1.2"><rect x="8.5" y="1" width="5" height="9" rx="2.5" fill="#0b3b2c"/><rect x="8.5" y="24" width="5" height="9" rx="2.5" fill="#0b3b2c"/><rect x="2" y="8" width="18" height="3.2" rx="1.6" fill="#7dffc8"/><path d="M7 11h8l1 8-1.5 8h-7L6 19Z" fill="#12d98a"/><ellipse cx="11" cy="19" rx="3" ry="4.5" fill="#06231a"/></g></svg>`;
const TAXI = `<svg width="22" height="36" viewBox="0 0 22 36"><g stroke="#2b1c02" stroke-width="1.2"><rect x="2" y="1.5" width="18" height="33" rx="6" fill="#fbbf24"/><path d="M4.5 12c4-2 9-2 13 0l-1 4h-11ZM5.5 27h11l1 3c-4 1.5-9 1.5-13 0Z" fill="#1f2937"/><rect x="7.5" y="19.5" width="7" height="4" rx="1.5" fill="#fff"/></g></svg>`;
const vehicleIcon = (taxi: boolean) =>
  L.divIcon({ className: 'gz-vehicle', iconSize: [22, 36], iconAnchor: [11, 18], html: taxi ? TAXI : MOTO });
const ICONS = { MOTO: vehicleIcon(false), TAXI: vehicleIcon(true) };

export default function PassengerHomeMap({
  focus, label, movingLabel, drivers, light = false, onPin,
}: PassengerHomeMapProps) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const placed = useRef(false); // the map has its first view
  const auto = useRef(false); // the app is moving the map, not the passenger
  const lastCenter = useRef<L.LatLng | null>(null);
  const [dragging, setDragging] = useState(false);
  const report = useRef(onPin);
  report.current = onPin;

  // Plain Leaflet: react-leaflet 4 breaks when React 19 mounts a component twice.
  useEffect(() => {
    const m = L.map(box.current!, {
      zoomControl: false,
      attributionControl: false,
      // Zooming keeps the centre, so it never moves the pin off the chosen spot.
      touchZoom: 'center',
      doubleClickZoom: 'center',
      scrollWheelZoom: 'center',
    });
    map.current = m;
    placed.current = false;
    m.on('dragstart', () => {
      auto.current = false;
      setDragging(true);
    });
    m.on('moveend', () => {
      setDragging(false);
      const center = m.getCenter();
      const before = lastCenter.current;
      lastCenter.current = center;
      if (auto.current) auto.current = false;
      else if (before && center.distanceTo(before) > 3) report.current({ lat: center.lat, lng: center.lng });
    });
    L.control.attribution({ position: 'topright', prefix: false }).addTo(m);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
      maxZoom: 19,
      updateWhenIdle: true,
      updateWhenZooming: false,
    }).addTo(m);
    // Stay filled and centred when the booking sheet changes height.
    const observer = new ResizeObserver(() => {
      if (!placed.current) return;
      const wasAuto = auto.current;
      auto.current = true;
      m.invalidateSize({ pan: true });
      auto.current = wasAuto;
    });
    observer.observe(box.current!);
    return () => {
      observer.disconnect();
      m.remove();
      map.current = null;
    };
  }, []);

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const target = L.latLng(focus.lat, focus.lng);
    const near = placed.current && m.getCenter().distanceTo(target) < 20_000;
    placed.current = true;
    auto.current = true;
    if (near) m.flyTo(target, focus.zoom, { duration: 0.8 });
    else m.setView(target, focus.zoom, { animate: false });
  }, [focus]);

  useEffect(() => {
    if (!map.current) return;
    const layer = L.layerGroup(
      drivers.map((d) => L.marker([d.lat, d.lng], { icon: ICONS[d.serviceType] || ICONS.MOTO, interactive: false, keyboard: false })),
    ).addTo(map.current);
    return () => void layer.remove();
  }, [drivers]);

  return (
    <div className="relative h-full w-full">
      {/* The tint sits on the parent: Leaflet manages the map element's own classes. */}
      <div className={`h-full w-full ${light ? '' : 'gozipp-osm-night'}`}>
        <div ref={box} className="h-full w-full" />
      </div>
      <div className={`gz-pin ${dragging ? 'gz-pin-lifted' : ''}`}>
        <i className="gz-pin-ring" />
        <i className="gz-pin-ring gz-pin-ring-2" />
        <i className="gz-pin-dot" />
        <div className="gz-pin-body">
          <svg aria-hidden="true" width="34" height="44" viewBox="0 0 34 44">
            <path d="M17 1C8.2 1 1 8.1 1 16.9 1 28.5 17 43 17 43s16-14.5 16-26.1C33 8.1 25.8 1 17 1Z" fill="#00E676" />
            <circle cx="17" cy="16.5" r="6.5" fill="#06231a" />
          </svg>
          <span>{dragging ? movingLabel : label}</span>
        </div>
      </div>
    </div>
  );
}
