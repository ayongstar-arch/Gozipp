'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { MapContainer, TileLayer, Marker, Circle, Polygon, useMap } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { API_BASE_URL } from '@/constants';
import { escapeHtml } from '@/lib/sanitizeHtml';

interface PassengerHomeMapProps {
  center: { lat: number; lng: number };
  triggerRecenter?: number;
  selectedService?: 'MOTO' | 'TAXI';
  isSearching?: boolean;
}

interface NearbyDriverMarker {
  id: string;
  lat: number;
  lng: number;
  distance: string;
  etaMins: number;
  serviceType: 'MOTO' | 'TAXI';
  plate?: string;
  heading?: number;
}

// Generate Uber H3-style Hexagonal Grid vertices around a center coordinate (0 Token Cost)
function createHexagonVertices(centerLat: number, centerLng: number, radiusDeg = 0.0036): [number, number][] {
  const vertices: [number, number][] = [];
  for (let i = 0; i < 6; i++) {
    const angleRad = ((60 * i - 30) * Math.PI) / 180;
    vertices.push([
      centerLat + radiusDeg * Math.sin(angleRad),
      centerLng + radiusDeg * Math.cos(angleRad),
    ]);
  }
  return vertices;
}

// Controller to smoothly pan map when GPS coordinates update or recenter is clicked
const MapController: React.FC<{ center: [number, number]; triggerRecenter?: number }> = ({
  center,
  triggerRecenter,
}) => {
  const map = useMap();
  const prevCenterRef = useRef<[number, number]>(center);

  useEffect(() => {
    const [lat, lng] = center;
    const [prevLat, prevLng] = prevCenterRef.current;
    const hasMoved = Math.abs(lat - prevLat) > 0.0001 || Math.abs(lng - prevLng) > 0.0001;

    if (hasMoved || (triggerRecenter && triggerRecenter > 0)) {
      map.flyTo([lat, lng], 16, { duration: 1.2 });
      prevCenterRef.current = [lat, lng];
    }
  }, [center, triggerRecenter, map]);

  return null;
};

// Custom DivIcon for User Location with pulsing radar rings & "คุณอยู่ที่นี่" tooltip
const createUserIcon = (isSearching?: boolean) => {
  const pulseColor = isSearching ? '#00e58b' : '#0088ff';
  const labelText = isSearching ? 'กำลังกวาดเรดาร์หารถใกล้สุด...' : 'คุณอยู่ที่นี่';
  return L.divIcon({
    className: 'gozipp-user-marker',
    iconSize: [60, 60],
    iconAnchor: [30, 30],
    html: `
      <div style="position: relative; width: 60px; height: 60px; display: flex; align-items: center; justify-content: center;">
        <!-- Tooltip Badge -->
        <div style="position: absolute; bottom: 44px; left: 50%; transform: translateX(-50%); display: flex; flex-direction: column; align-items: center; pointer-events: none; z-index: 50;">
          <div style="background: ${pulseColor}; color: ${isSearching ? '#041a12' : '#ffffff'}; font-size: 11px; font-weight: 800; padding: 4px 10px; border-radius: 6px; box-shadow: 0 4px 14px ${pulseColor}73; white-space: nowrap; font-family: inherit; letter-spacing: -0.2px;">
            ${labelText}
          </div>
          <div style="width: 0; height: 0; border-left: 5px solid transparent; border-right: 5px solid transparent; border-top: 5px solid ${pulseColor}; margin-top: -1px;"></div>
        </div>
        <!-- Outer Pulse Radar Ring -->
        <div style="position: absolute; width: ${isSearching ? '110px' : '64px'}; height: ${isSearching ? '110px' : '64px'}; border-radius: 50%; background: ${pulseColor}29; border: 1.5px solid ${pulseColor}73; animation: userRadarPulse ${isSearching ? '1.4s' : '2.4s'} ease-out infinite;"></div>
        <div style="position: absolute; width: 40px; height: 40px; border-radius: 50%; background: ${pulseColor}40; border: 1px solid ${pulseColor}99;"></div>
        <!-- Center Dot -->
        <div style="position: relative; z-index: 10; width: 18px; height: 18px; border-radius: 50%; background: #ffffff; border: 4px solid ${pulseColor}; box-shadow: 0 0 16px ${pulseColor};"></div>
      </div>
    `,
  });
};

// Custom DivIcon for Motorbike (MOTO) or Moving Taxi (TAXI) with Distance & ETA Tag
const createVehicleIcon = (distanceText: string, etaMins: number, serviceType: 'MOTO' | 'TAXI') => {
  const isTaxi = serviceType === 'TAXI';
  const badgeBg = isTaxi ? 'linear-gradient(135deg, #f59e0b, #eab308)' : '#00d075';
  const pillBg = isTaxi ? '#0f172a' : '#00d075';
  const pillText = isTaxi ? '#fbbf24' : '#041a12';
  const pillBorder = isTaxi ? '#f59e0b' : '#07151e';
  const shadowColor = isTaxi ? 'rgba(245, 158, 11, 0.5)' : 'rgba(0, 208, 117, 0.45)';

  const vehicleSvg = isTaxi
    ? `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="#041a12" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round">
        <path d="M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3c-.5-.4-1.1-.7-1.8-.7H5c-.6 0-1.1.4-1.4.9l-1.4 2.9A3.7 3.7 0 0 0 2 12v4c0 .6.4 1 1 1h2"/>
        <circle cx="7" cy="17" r="2"/>
        <path d="M9 17h6"/>
        <circle cx="17" cy="17" r="2"/>
      </svg>`
    : `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="18.5" cy="17.5" r="3.5"/>
        <circle cx="5.5" cy="17.5" r="3.5"/>
        <circle cx="15" cy="5" r="1"/>
        <path d="M12 17.5V14l-3-3 4-3 2 3h2"/>
      </svg>`;

  return L.divIcon({
    className: 'gozipp-driver-marker',
    iconSize: [110, 38],
    iconAnchor: [18, 18],
    html: `
      <div style="display: flex; align-items: center; pointer-events: auto; transition: all 0.6s ease;">
        <!-- Vehicle Circle Pin -->
        <div style="width: 36px; height: 36px; border-radius: 50%; background: ${badgeBg}; display: flex; align-items: center; justify-content: center; box-shadow: 0 4px 14px ${shadowColor}; border: 2.5px solid #07151e; flex-shrink: 0;">
          ${vehicleSvg}
        </div>
        <!-- Distance & ETA Tag Pill -->
        <div style="margin-left: -4px; background: ${pillBg}; color: ${pillText}; font-size: 10px; font-weight: 900; padding: 2.5px 8px; border-radius: 9999px; box-shadow: 0 2px 10px rgba(0,0,0,0.45); white-space: nowrap; border: 1.5px solid ${pillBorder}; font-family: inherit;">
          ${escapeHtml(distanceText)} • ${Number(etaMins) || 0}น.
        </div>
      </div>
    `,
  });
};

export default function PassengerHomeMap({
  center,
  triggerRecenter,
  selectedService = 'MOTO',
  isSearching = false,
}: PassengerHomeMapProps) {
  const userIcon = useMemo(() => createUserIcon(isSearching), [isSearching]);
  const [liveDrivers, setLiveDrivers] = useState<NearbyDriverMarker[]>([]);
  const [roamingTick, setRoamingTick] = useState(0);

  // Smooth roaming tick every 3.5 seconds so roaming taxis visually cruise along nearby roads
  useEffect(() => {
    const timer = setInterval(() => {
      setRoamingTick((t) => (t + 1) % 360);
    }, 3500);
    return () => clearInterval(timer);
  }, []);

  // Poll real online nearby drivers from Backend Radar API (Zero-cost Socket/Redis Geo)
  useEffect(() => {
    let active = true;
    const fetchNearby = async () => {
      try {
        const res = await fetch(
          `${API_BASE_URL}/api/v1/passenger/nearby-drivers?lat=${center.lat}&lng=${center.lng}&radiusKm=5&serviceType=${selectedService}`
        );
        if (res.ok) {
          const data = await res.json();
          if (active && Array.isArray(data) && data.length > 0) {
            setLiveDrivers(
              data.map((d: any) => ({
                id: d.id,
                lat: d.lat,
                lng: d.lng,
                distance: d.distanceText || `${d.distanceKm} กม.`,
                etaMins: d.etaMins || 2,
                serviceType: d.serviceType || selectedService,
                plate: d.plate,
              }))
            );
            return;
          }
        }
      } catch {
        // Fallback to local radar simulation if offline
      }
      if (active) setLiveDrivers([]);
    };

    void fetchNearby();
    const poll = setInterval(fetchNearby, 8000);
    return () => {
      active = false;
      clearInterval(poll);
    };
  }, [center.lat, center.lng, selectedService]);

  // Combine real drivers from Redis or fallback to responsive roaming radar markers
  const displayedDrivers = useMemo<NearbyDriverMarker[]>(() => {
    if (liveDrivers.length > 0) return liveDrivers;

    // In TAXI mode, simulate smooth cruising movement along urban streets around user
    const drift = selectedService === 'TAXI' ? Math.sin(roamingTick * 0.45) * 0.00045 : 0;
    const driftCos = selectedService === 'TAXI' ? Math.cos(roamingTick * 0.45) * 0.00045 : 0;

    return [
      {
        id: `${selectedService}-1`,
        lat: center.lat + 0.0032 + drift,
        lng: center.lng - 0.0028 + driftCos,
        distance: selectedService === 'TAXI' ? '550 ม.' : '1.2 กม.',
        etaMins: 2,
        serviceType: selectedService,
      },
      {
        id: `${selectedService}-2`,
        lat: center.lat + 0.0021 - driftCos,
        lng: center.lng + 0.0026 + drift,
        distance: '850 ม.',
        etaMins: 2,
        serviceType: selectedService,
      },
      {
        id: `${selectedService}-3`,
        lat: center.lat - 0.0016 + drift,
        lng: center.lng + 0.0036 - driftCos,
        distance: '600 ม.',
        etaMins: 1,
        serviceType: selectedService,
      },
      {
        id: `${selectedService}-4`,
        lat: center.lat - 0.0035 - drift,
        lng: center.lng - 0.003 + driftCos,
        distance: '1.4 กม.',
        etaMins: 3,
        serviceType: selectedService,
      },
    ];
  }, [liveDrivers, center.lat, center.lng, selectedService, roamingTick]);

  return (
    <div className="w-full h-full relative bg-[#1c1d1e] overflow-hidden">
      <MapContainer
        center={[center.lat, center.lng]}
        zoom={15}
        scrollWheelZoom={true}
        zoomControl={false}
        attributionControl={false}
        className="w-full h-full"
        style={{ width: '100%', height: '100%', background: '#1c1d1e' }}
      >
        <MapController center={[center.lat, center.lng]} triggerRecenter={triggerRecenter} />

        {/* ESRI World Dark Gray Canvas: High-speed, 100% Free, ZERO Watermark */}
        <TileLayer
          url="https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}"
          maxZoom={16}
        />

        {/* Progressive Search Radius Ring & Uber H3 Hexagonal Spatial Grid */}
        {(isSearching || selectedService === 'TAXI') && (
          <>
            <Polygon
              positions={createHexagonVertices(center.lat, center.lng, 0.0038)}
              pathOptions={{
                color: selectedService === 'TAXI' ? '#f59e0b' : '#00e58b',
                fillColor: selectedService === 'TAXI' ? '#f59e0b' : '#00e58b',
                fillOpacity: isSearching ? 0.11 : 0.04,
                weight: 1.2,
                dashArray: '4, 6',
              }}
            />
            {isSearching && (
              <Circle
                center={[center.lat, center.lng]}
                radius={1500}
                pathOptions={{
                  color: selectedService === 'TAXI' ? '#f59e0b' : '#00e58b',
                  fillColor: selectedService === 'TAXI' ? '#f59e0b' : '#00e58b',
                  fillOpacity: 0.07,
                  weight: 1.5,
                  dashArray: '6, 6',
                }}
              />
            )}
          </>
        )}

        {/* Center User Location Marker with radar & tooltip */}
        <Marker position={[center.lat, center.lng]} icon={userIcon} />

        {/* Nearby Drivers (MOTO Win Queue or Roaming TAXI) with distance & ETA badges */}
        {displayedDrivers.map((d) => (
          <Marker
            key={d.id}
            position={[d.lat, d.lng]}
            icon={createVehicleIcon(d.distance, d.etaMins, d.serviceType)}
          />
        ))}
      </MapContainer>

      {/* Global CSS for animation */}
      <style jsx global>{`
        @keyframes userRadarPulse {
          0% {
            transform: scale(0.85);
            opacity: 0.9;
          }
          70% {
            transform: scale(1.55);
            opacity: 0;
          }
          100% {
            transform: scale(1.6);
            opacity: 0;
          }
        }
        .leaflet-container {
          background-color: #1c1d1e !important;
          outline: none;
        }
      `}</style>
    </div>
  );
}
