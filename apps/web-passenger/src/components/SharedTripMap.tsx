'use client';
/**
 * SharedTripMap.tsx — Read-only live map for the public trip-share page.
 * 0 THB: CartoDB dark tiles + OSRM public routing (straight-line fallback).
 */
import React, { useEffect, useState } from 'react';
import { MapContainer, TileLayer, Marker, Polyline, useMap } from 'react-leaflet';
import L from 'leaflet';

interface Pt { lat: number; lng: number }

interface Props {
  pickup: Pt;
  destination: Pt | null;
  driver: Pt | null;
  serviceType: string;
  phase: 'TO_PICKUP' | 'TO_DEST' | 'NONE';
}

const icon = (emoji: string, bg: string, size = 38) =>
  L.divIcon({
    html: `<div style="background:${bg};width:${size}px;height:${size}px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:${size * 0.5}px;border:3px solid white;box-shadow:0 4px 14px rgba(0,0,0,.45)">${emoji}</div>`,
    className: 'custom-marker-icon',
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
  });

const Fit: React.FC<{ points: Pt[] }> = ({ points }) => {
  const map = useMap();
  const key = points.map((p) => `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`).join('|');
  useEffect(() => {
    if (points.length >= 2) {
      map.fitBounds(L.latLngBounds(points.map((p) => [p.lat, p.lng])), { padding: [60, 60], maxZoom: 16 });
    } else if (points.length === 1) {
      map.setView([points[0].lat, points[0].lng], 15);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, map]);
  return null;
};

const SharedTripMap: React.FC<Props> = ({ pickup, destination, driver, serviceType, phase }) => {
  const [route, setRoute] = useState<[number, number][]>([]);
  const target = phase === 'TO_DEST' ? destination : phase === 'TO_PICKUP' ? pickup : null;

  // Road-snapped route from driver to the current target, refreshed when the driver moves ~100m
  const routeKey = driver && target
    ? `${driver.lat.toFixed(3)},${driver.lng.toFixed(3)}>${target.lat.toFixed(4)},${target.lng.toFixed(4)}`
    : '';
  useEffect(() => {
    if (!driver || !target) {
      setRoute([]);
      return;
    }
    const straight: [number, number][] = [[driver.lat, driver.lng], [target.lat, target.lng]];
    const ctrl = new AbortController();
    fetch(
      `https://router.project-osrm.org/route/v1/driving/${driver.lng},${driver.lat};${target.lng},${target.lat}?overview=full&geometries=geojson`,
      { signal: ctrl.signal },
    )
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        const coords = j?.routes?.[0]?.geometry?.coordinates;
        setRoute(Array.isArray(coords) ? coords.map((c: [number, number]) => [c[1], c[0]]) : straight);
      })
      .catch(() => setRoute(straight));
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeKey]);

  const isTaxi = serviceType === 'TAXI';
  const fitPoints = [pickup, ...(destination ? [destination] : []), ...(driver ? [driver] : [])];

  return (
    <MapContainer center={[pickup.lat, pickup.lng]} zoom={15} className="w-full h-full gozipp-osm-dark" zoomControl={false}>
      <TileLayer
        url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
        maxZoom={19}
        updateWhenIdle={true}
        updateWhenZooming={false}
        keepBuffer={2}
      />
      <Fit points={fitPoints} />
      <Marker position={[pickup.lat, pickup.lng]} icon={icon('📍', '#3b82f6', 34)} />
      {destination && <Marker position={[destination.lat, destination.lng]} icon={icon('🏁', '#8b5cf6', 34)} />}
      {driver && (
        <Marker
          position={[driver.lat, driver.lng]}
          icon={icon(isTaxi ? '🚕' : '🛵', isTaxi ? '#f59e0b' : '#10b981', 42)}
        />
      )}
      {route.length > 1 && (
        <Polyline positions={route} pathOptions={{ color: isTaxi ? '#f59e0b' : '#10b981', weight: 5, opacity: 0.85 }} />
      )}
    </MapContainer>
  );
};

export default SharedTripMap;
