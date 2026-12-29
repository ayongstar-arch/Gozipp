/**
 * HomeView.tsx — GoZipp Passenger Home Screen
 * Dynamic Localized Pickup Points + Real GPS Tracking + Thai Reverse Geocoding + Full Screen Mobile UX
 */
'use client';

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { createTopup, saveTopupQr, useTopupPackages, type TopupPayment } from '@/features/wallet/topup';
import dynamic from 'next/dynamic';
import { useRideStore } from '../../stores/rideStore';
import { useAuthStore } from '../../stores/authStore';
import { useUIStore } from '../../stores/uiStore';
import { useRide } from '../../hooks/useRide';
import { STATION_ZONES } from '@/constants';
import { apiFetch } from '../../services/api';
import {
  MapPin,
  LocateFixed,
  Mic,
  ChevronRight,
  ChevronDown,
  Layers,
  CircleUserRound,
  Bike,
  ArrowRight,
  Info,
  ShieldCheck,
  CheckCircle2,
  Phone,
  X,
  Store,
  Building,
  Navigation,
  Coins,
  AlertTriangle,
  CreditCard,
  Sparkles,
  Plus,
  Clock,
  Star,
  Search,
  QrCode,
  Download,
  ArrowLeft,
  Smartphone,
  Car,
} from 'lucide-react';
import InstallPwaPrompt from '../../components/InstallPwaPrompt';
import PromoCodeInput from '../../components/PromoCodeInput';
import PassModal from '../pass/PassModal';
import DriverPicker from './DriverPicker';
import { CarArt, MotoArt } from './VehicleArt';
import type { LatLng, NearbyDriver } from '@/components/PassengerHomeMap';
import SchedulePicker from './SchedulePicker';
import { takeRememberedPass } from '../pass/offer';
import { useActivePass, usePassStore } from '../pass/passStore';
import { useT } from '@/lib/i18n';

const PassengerHomeMap = dynamic(() => import('@/components/PassengerHomeMap'), { ssr: false });
const MAP_STYLE_KEY = 'gozipp_map_light';
const NO_DRIVERS: NearbyDriver[] = [];
/** Pickup text for the driver until the pin's address is known. */
const PIN_ADDRESS = 'จุดรับตามหมุดบนแผนที่';
/** A pin older than this is looked up again: the passenger may be somewhere else by now. */
const PIN_FRESH_MS = 5 * 60_000;
let lastPinAt = 0; // outlives the screen: after a ride the passenger is not at the old pickup

// Default coords fallback
const DEFAULT_COORDS = { lat: 13.738, lng: 100.562 };
const DEFAULT_ADDRESS = 'กำลังระบุตำแหน่งของคุณ...';

export interface FavoriteDriver {
  id: string;
  name: string;
  nickname?: string;
  vestNumber?: string | null;
  plate: string;
  phone?: string;
  rating?: number;
  stationId?: string;
  totalTrips?: number;
}

export interface TaxiLandmark {
  name: string;
  lat: number;
  lng: number;
  category?: string;
  address?: string;
}

export const POPULAR_BANGKOK_DESTINATIONS: TaxiLandmark[] = [
  { name: 'สยามพารากอน (Siam Paragon)', lat: 13.7466, lng: 100.5348, category: '🛍️ ห้าง', address: 'ถนนพระราม 1 ปทุมวัน' },
  { name: 'เซ็นทรัลเวิลด์ (CentralWorld)', lat: 13.7468, lng: 100.5398, category: '🛍️ ห้าง', address: 'แยกราชประสงค์' },
  { name: 'ไอคอนสยาม (ICONSIAM)', lat: 13.7267, lng: 100.5109, category: '🛍️ ห้าง', address: 'ถนนเจริญนคร คลองสาน' },
  { name: 'สนามบินสุวรรณภูมิ (BKK)', lat: 13.6900, lng: 100.7501, category: '✈️ สนามบิน', address: 'สมุทรปราการ' },
  { name: 'สนามบินดอนเมือง (DMK)', lat: 13.9126, lng: 100.6067, category: '✈️ สนามบิน', address: 'ถนนวิภาวดีรังสิต' },
  { name: 'สถานีกลางกรุงเทพอภิวัฒน์ (บางซื่อ)', lat: 13.8033, lng: 100.5396, category: '🚆 รถไฟ', address: 'จตุจักร กรุงเทพฯ' },
  { name: 'หมอชิต 2 (ขนส่งสายเหนือ)', lat: 13.8130, lng: 100.5487, category: '🚌 ขนส่ง', address: 'ถนนกำแพงเพชร 2' },
  { name: 'BTS อโศก / MRT สุขุมวิท', lat: 13.7371, lng: 100.5604, category: '🚇 รถไฟฟ้า', address: 'แยกอโศกมนตรี' },
  { name: 'โรงพยาบาลศิริราช', lat: 13.7578, lng: 100.4852, category: '🏥 รพ.', address: 'ถนนพรานนก บางกอกน้อย' },
  { name: 'เซ็นทรัลลาดพร้าว', lat: 13.8166, lng: 100.5613, category: '🛍️ ห้าง', address: 'ถนนพหลโยธิน จตุจักร' },
];

export const computeTaxiMeterEstimate = (
  fromLat: number,
  fromLng: number,
  toLat: number,
  toLng: number
) => {
  const dLat = (toLat - fromLat) * (Math.PI / 180);
  const dLng = (toLng - fromLng) * (Math.PI / 180);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(fromLat * (Math.PI / 180)) *
      Math.cos(toLat * (Math.PI / 180)) *
      Math.sin(dLng / 2) ** 2;
  const straightKm = 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  const roadKm = Math.max(1.0, Math.round(straightKm * 1.25 * 10) / 10);
  const durationMins = Math.max(6, Math.ceil((roadKm / 22) * 60));

  // Official DLT 6-Tier Distance Fare pursuant to Ministerial Regulation B.E. 2565
  // Base 35 THB covers first 1 km
  let distFare = 0;
  let remaining = roadKm - 1.0;

  // Tier 1: 1.1 - 10 km (max 9 km @ 6.50 THB/km)
  if (remaining > 0) {
    const t1 = Math.min(remaining, 9.0);
    distFare += t1 * 6.50;
    remaining -= t1;
  }
  // Tier 2: 10.1 - 20 km (max 10 km @ 7.00 THB/km)
  if (remaining > 0) {
    const t2 = Math.min(remaining, 10.0);
    distFare += t2 * 7.00;
    remaining -= t2;
  }
  // Tier 3: 20.1 - 40 km (max 20 km @ 8.00 THB/km)
  if (remaining > 0) {
    const t3 = Math.min(remaining, 20.0);
    distFare += t3 * 8.00;
    remaining -= t3;
  }
  // Tier 4: 40.1 - 60 km (max 20 km @ 8.50 THB/km)
  if (remaining > 0) {
    const t4 = Math.min(remaining, 20.0);
    distFare += t4 * 8.50;
    remaining -= t4;
  }
  // Tier 5: 60.1 - 80 km (max 20 km @ 9.00 THB/km)
  if (remaining > 0) {
    const t5 = Math.min(remaining, 20.0);
    distFare += t5 * 9.00;
    remaining -= t5;
  }
  // Tier 6: 80.1+ km (all remaining @ 10.50 THB/km)
  if (remaining > 0) {
    distFare += remaining * 10.50;
  }

  // Traffic delay (speed <= 6 km/h) @ 3.00 THB/min pursuant to DLT regulation
  const delayMidMins = Math.max(0, Math.round(durationMins * 0.28));
  const delayMinMins = Math.max(0, Math.round(durationMins * 0.10));
  const delayMaxMins = Math.max(0, Math.round(durationMins * 0.45));

  const dltRound = (val: number) => {
    const fl = Math.floor(val);
    return val - fl > 0.5 ? Math.ceil(val) : fl;
  };

  const midFare = dltRound(35 + distFare + delayMidMins * 3.0);
  const minFare = Math.max(35, dltRound(35 + distFare + delayMinMins * 3.0));
  const maxFare = Math.max(midFare, dltRound(35 + distFare + delayMaxMins * 3.0));

  return {
    roadKm,
    durationMins,
    minFare,
    maxFare,
    midFare,
  };
};

export default function HomeView() {
  const t = useT();
  const { myLocation, setMyLocation, isSearching, activeDriver, stationId, setStationId, rideStatus } =
    useRideStore();
  const { user } = useAuthStore();
  const { setToastMessage, setActiveTab } = useUIStore();
  const { requestRide, cancelRide, isLoading, error } = useRide();

  // Dynamic Pricing configured by Admin (Pricing R1.0 per-service & zone aware)
  const [tripPoints, setTripPoints] = useState(2);
  const [emergencyLimit, setEmergencyLimit] = useState(5);
  const [servicePricingMap, setServicePricingMap] = useState<{
    MOTO: {
      effectiveFeePoints: number;
      promoFreeApplied?: boolean;
      feeCollectionEnabled?: boolean;
      chargeTrigger?: string;
      cancelRefundRule?: string;
      appliedSchedulePhase?: string | null;
      appliedReason?: string;
    };
    TAXI: {
      effectiveFeePoints: number;
      promoFreeApplied?: boolean;
      feeCollectionEnabled?: boolean;
      chargeTrigger?: string;
      cancelRefundRule?: string;
      appliedSchedulePhase?: string | null;
      appliedReason?: string;
    };
  }>({
    MOTO: { effectiveFeePoints: 2, chargeTrigger: 'ON_DRIVER_ACCEPT', cancelRefundRule: 'REFUND_BEFORE_ARRIVAL', feeCollectionEnabled: true },
    TAXI: { effectiveFeePoints: 5, chargeTrigger: 'ON_DRIVER_ACCEPT', cancelRefundRule: 'REFUND_BEFORE_ARRIVAL', feeCollectionEnabled: true },
  });

  // State
  const [currentAddress, setCurrentAddress] = useState(DEFAULT_ADDRESS);
  const [isGpsLocked, setIsGpsLocked] = useState(false); // the pin is where GPS put it
  const [locating, setLocating] = useState(false);
  const [pickupNote, setPickupNote] = useState('');
  const [focus, setFocus] = useState(() => ({ ...(myLocation || DEFAULT_COORDS), zoom: myLocation ? 17 : 14 }));
  const pinRef = useRef<LatLng | null>(myLocation); // exact pickup, ahead of the delayed store update
  const viewRef = useRef<LatLng>(myLocation || DEFAULT_COORDS); // what is under the pin right now
  const commitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const geocodeSeq = useRef(0);
  const [pinMode, setPinMode] = useState(false); // sheet folded away to place the pin by hand
  const [nearbyDrivers, setNearbyDrivers] = useState<NearbyDriver[] | null>(null); // null = not known yet
  const [gpsDenied, setGpsDenied] = useState(false);
  const [gpsAccuracy, setGpsAccuracy] = useState<number | null>(null); // metres
  const [startFare, setStartFare] = useState<number | null>(null);
  const [sheetOpen, setSheetOpen] = useState(true);
  const dragStartY = useRef(0);
  // Very short screens start with the pickup note folded, so every booking choice is in view.
  useEffect(() => setSheetOpen(window.innerHeight >= 620), []);
  const [mapLight, setMapLight] = useState(false);
  useEffect(() => setMapLight(localStorage.getItem(MAP_STYLE_KEY) === '1'), []);
  const [showSafetyModal, setShowSafetyModal] = useState(false);
  const [showPickupPickerModal, setShowPickupPickerModal] = useState(false);
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [showInsufficientPointsModal, setShowInsufficientPointsModal] = useState(false);
  const [showQuickTopupModal, setShowQuickTopupModal] = useState(false);
  const [quickTopupStep, setQuickTopupStep] = useState<'INPUT' | 'QR'>('INPUT');
  const {
    packages: topupPackages,
    selected: selectedTopupPackage,
    select: selectTopupPackage,
    failed: topupPackagesFailed,
    reload: reloadTopupPackages,
  } = useTopupPackages(showQuickTopupModal);
  const [quickPaymentData, setQuickPaymentData] = useState<TopupPayment | null>(null);
  const [isTopupLoading, setIsTopupLoading] = useState(false);

  // Stage 4 Dual Mobility Selection
  const [selectedService, setSelectedService] = useState<'MOTO' | 'TAXI'>('MOTO');
  const [taxiCategory, setTaxiCategory] = useState<'PUBLIC_TAXI' | 'PRIVATE_CAR_FOR_HIRE'>('PUBLIC_TAXI');
  const [isSavingQrImage, setIsSavingQrImage] = useState(false);

  // Stage 4 Flexible Dual-Mode Destination State for TAXI
  const [taxiDestMode, setTaxiDestMode] = useState<'SPECIFY' | 'SKIP'>('SPECIFY');
  const [selectedTaxiDest, setSelectedTaxiDest] = useState<TaxiLandmark | null>(null);
  const [taxiDestQuery, setTaxiDestQuery] = useState('');
  const [taxiDestSuggestions, setTaxiDestSuggestions] = useState<TaxiLandmark[]>([]);
  const [isSearchingTaxiDest, setIsSearchingTaxiDest] = useState(false);
  const [taxiFareEstimate, setTaxiFareEstimate] = useState<{
    roadKm: number;
    durationMins: number;
    minFare: number;
    maxFare: number;
    midFare: number;
  } | null>(null);

  // Geo-Fenced Pilot Rollout Availability State
  const [zoneAvailability, setZoneAvailability] = useState<{
    available: boolean;
    mode: 'ALL_THAILAND' | 'RESTRICTED_ZONES';
    reason?: string;
    message?: string;
    matchedZone?: { id: string; name: string; province: string; isPilot?: boolean } | null;
    activeZones?: Array<{ id: string; name: string; province: string }>;
  } | null>(null);

  useEffect(() => {
    if (!myLocation?.lat || !myLocation?.lng) return;
    let cancelled = false;
    fetch(
      `/api/v1/passenger/service-availability?lat=${encodeURIComponent(myLocation.lat)}&lng=${encodeURIComponent(
        myLocation.lng,
      )}&serviceType=${encodeURIComponent(selectedService)}`,
    )
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data && typeof data.available === 'boolean') {
          setZoneAvailability(data);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [myLocation?.lat, myLocation?.lng, selectedService]);

  // Recalculate taxi fare estimate whenever pickup location or selected destination changes
  useEffect(() => {
    if (selectedTaxiDest && myLocation) {
      const estimate = computeTaxiMeterEstimate(
        myLocation.lat,
        myLocation.lng,
        selectedTaxiDest.lat,
        selectedTaxiDest.lng
      );
      setTaxiFareEstimate(estimate);
    } else {
      setTaxiFareEstimate(null);
    }
  }, [selectedTaxiDest, myLocation]);

  // Handle Taxi Destination Search (Instant local filter + debounced backend cached geocoding)
  const handleTaxiDestSearch = useCallback(async (query: string) => {
    setTaxiDestQuery(query);
    if (searchDebounceRef.current) {
      clearTimeout(searchDebounceRef.current);
      searchDebounceRef.current = null;
    }
    if (!query.trim()) {
      setTaxiDestSuggestions([]);
      setIsSearchingTaxiDest(false);
      return;
    }
    const q = query.trim().toLowerCase();
    const localMatches = POPULAR_BANGKOK_DESTINATIONS.filter(
      d => d.name.toLowerCase().includes(q) || (d.address && d.address.toLowerCase().includes(q))
    );
    setTaxiDestSuggestions(localMatches);

    if (query.trim().length >= 3) {
      searchDebounceRef.current = setTimeout(async () => {
        try {
          setIsSearchingTaxiDest(true);
          const res = await fetch(
            `/api/v1/map/search?q=${encodeURIComponent(query.trim())}&limit=6`,
            { headers: { Accept: 'application/json' } }
          );
          if (res.ok) {
            const payload = await res.json();
            const rows = Array.isArray(payload?.results) ? payload.results : [];
            if (rows.length > 0) {
              const mapped: TaxiLandmark[] = rows.map((item: any) => ({
                name: item.name,
                lat: Number(item.lat),
                lng: Number(item.lng),
                address: item.address,
                category: item.category || '📍 สถานที่',
              }));
              setTaxiDestSuggestions(prev => {
                const names = new Set(prev.map(p => p.name));
                const additions = mapped.filter(o => !names.has(o.name));
                return [...prev, ...additions];
              });
            }
          }
        } catch {
          // Fallback to local
        } finally {
          setIsSearchingTaxiDest(false);
        }
      }, 400);
    }
  }, []);

  const selectTaxiDestination = useCallback((dest: TaxiLandmark) => {
    setSelectedTaxiDest(dest);
    setTaxiDestQuery(dest.name);
    setTaxiDestSuggestions([]);
    if (myLocation) {
      const estimate = computeTaxiMeterEstimate(myLocation.lat, myLocation.lng, dest.lat, dest.lng);
      setTaxiFareEstimate(estimate);
      setToastMessage(`🎯 ปลายทาง: ${dest.name} (~${estimate.roadKm} กม. · มิเตอร์ประมาณ ฿${estimate.minFare}-฿${estimate.maxFare})`);
    } else {
      setToastMessage(`🎯 ปลายทาง: ${dest.name}`);
    }
  }, [myLocation, setToastMessage]);

  // Advance Ride Appointment (นัดหมายเวลาวินล่วงหน้า)
  const [bookingMode, setBookingMode] = useState<'NOW' | 'SCHEDULE'>('NOW');
  const [showScheduleModal, setShowScheduleModal] = useState(false);
  const [scheduledAt, setScheduledAt] = useState<string | null>(null);
  const [scheduledDisplay, setScheduledDisplay] = useState<string>('');

  // Regular / Favorite Driver Selection (เลือกวินขาประจำ)
  const [preferredDriver, setPreferredDriver] = useState<FavoriteDriver | null>(null);
  const [showDriverPickerModal, setShowDriverPickerModal] = useState(false);
  const [favoriteDrivers, setFavoriteDrivers] = useState<FavoriteDriver[]>([]);
  const [suggestedDrivers, setSuggestedDrivers] = useState<FavoriteDriver[]>([]);

  // Dynamic Location-Aware Pickup Chips (Adapts to user's real GPS position)
  const [dynamicChips, setDynamicChips] = useState<string[]>([
    'หน้าปากซอย',
    'หน้าคอนโด / หมู่บ้าน',
    'หน้าร้าน 7-Eleven',
    'สถานี BTS/MRT',
    'ป้อม รปภ. / ใต้ตึก',
  ]);

  // Detected road & area for modal
  const [detectedRoad, setDetectedRoad] = useState<string>('');
  const [detectedArea, setDetectedArea] = useState<string>('');

  // Cached backend Reverse Geocoding helper (Thai Language, 0 direct Nominatim calls)
  const fetchAddressFromCoords = useCallback(async (lat: number, lng: number) => {
    const seq = ++geocodeSeq.current;
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 4500);

      const res = await fetch(
        `/api/v1/map/reverse?lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}`,
        { signal: controller.signal }
      );
      clearTimeout(timeoutId);

      if (res.ok) {
        const data = await res.json();
        if (seq !== geocodeSeq.current) return; // the pin has moved on
        const road = data.road || '';
        const district = data.district || '';

        if (road) setDetectedRoad(road);
        if (district) setDetectedArea(district);

        if (data.shortAddress) {
          setCurrentAddress(data.shortAddress);
        } else if (road && district) {
          setCurrentAddress(`${road}, ${district}`);
        } else if (district) {
          setCurrentAddress(district);
        } else if (data.displayName) {
          const parts = String(data.displayName).split(',').map((s: string) => s.trim());
          setCurrentAddress(`${parts[0] || 'ตำแหน่งของคุณ'}`);
        }

        const chips: string[] = [];
        if (road) {
          if (road.includes('ซอย')) chips.push(`ปาก${road}`);
          else if (road.includes('ถนน')) chips.push(`ริม${road}`);
          else chips.push(`ปากซอย ${road}`);
        } else {
          chips.push('หน้าปากซอย');
        }

        if (district) {
          const cleanArea = district
            .replace('เทศบาลตำบล', '')
            .replace('เทศบาลนคร', '')
            .replace('ตำบล', '')
            .trim();
          if (cleanArea) chips.push(`หน้า ${cleanArea}`);
        }

        chips.push('หน้าคอนโด / หมู่บ้าน');
        chips.push('หน้าร้าน 7-Eleven');
        if (lat > 13.55 && lat < 13.98 && lng > 100.38 && lng < 100.78) chips.push('สถานี BTS/MRT'); // only where the trains run
        chips.push('ป้อม รปภ. / ใต้ตึก');
        setDynamicChips(chips);
      }
    } catch {
      // Keep sensible fallback
    }
  }, []);

  // The pickup is exact at once; the address, drivers and zone checks wait until the map rests.
  const placePin = useCallback((coords: LatLng, delay = 700) => {
    pinRef.current = coords;
    viewRef.current = coords;
    lastPinAt = Date.now();
    geocodeSeq.current++;
    setCurrentAddress(PIN_ADDRESS);
    if (commitTimer.current) clearTimeout(commitTimer.current);
    commitTimer.current = setTimeout(() => {
      setMyLocation(coords);
      void fetchAddressFromCoords(coords.lat, coords.lng);
    }, delay);
  }, [setMyLocation, fetchAddressFromCoords]);

  const handleMapMoved = useCallback((center: LatLng) => {
    setIsGpsLocked(false);
    placePin(center);
  }, [placePin]);

  // One GPS reading, no tracking: it only has to bring the map close, the passenger sets the exact spot.
  const locate = useCallback((manual: boolean) => {
    if (!navigator.geolocation) {
      setGpsDenied(true);
      if (manual) setToastMessage(t('⚠️ เบราว์เซอร์ไม่รองรับ GPS'), 'location');
      return;
    }
    const askedAt = lastPinAt;
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        setLocating(false);
        setGpsDenied(false);
        if (lastPinAt !== askedAt) return; // the passenger placed the pin meanwhile: theirs wins
        const here = { lat: coords.latitude, lng: coords.longitude };
        setGpsAccuracy(Math.max(5, Math.round(coords.accuracy / 5) * 5));
        setIsGpsLocked(true);
        setFocus({ ...here, zoom: 17 });
        placePin(here, 0);
      },
      (err) => {
        setLocating(false);
        if (err.code === 1 || !pinRef.current) setGpsDenied(true);
        if (manual) {
          setToastMessage(err.code === 1 ? t('เปิดสิทธิ์ตำแหน่งในการตั้งค่าเบราว์เซอร์ แล้วลองใหม่') : t('ยังหาตำแหน่งไม่พบ ลองใหม่อีกครั้ง'), 'location');
        }
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  }, [placePin, setToastMessage, t]);
  const handleRecenter = () => locate(true);

  // On opening the app, or coming back to it after a while.
  const locateRef = useRef(locate);
  locateRef.current = locate;
  useEffect(() => {
    const refresh = () => {
      if (!document.hidden && Date.now() - lastPinAt > PIN_FRESH_MS) locateRef.current(false);
    };
    refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => {
      document.removeEventListener('visibilitychange', refresh);
      if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    };
  }, []);

  const confirmPin = () => {
    if (!pinRef.current) placePin(viewRef.current, 0);
    setPinMode(false);
  };

  // Free drivers around the passenger, for the map and the waiting time; refreshed once a minute while visible.
  const nearbyKeyLat = myLocation ? myLocation.lat.toFixed(3) : '';
  const nearbyKeyLng = myLocation ? myLocation.lng.toFixed(3) : '';
  useEffect(() => {
    setNearbyDrivers(null);
    if (!nearbyKeyLat || !nearbyKeyLng) return;
    let active = true;
    const load = () => {
      if (document.hidden) return;
      fetch(
        `/api/v1/passenger/nearby-drivers?lat=${encodeURIComponent(nearbyKeyLat)}&lng=${encodeURIComponent(nearbyKeyLng)}&radiusKm=5&serviceType=${encodeURIComponent(selectedService)}`
      )
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (active && Array.isArray(data)) setNearbyDrivers(data);
        })
        .catch(() => {
          if (active) setNearbyDrivers(null);
        });
    };
    load();
    const timer = setInterval(load, 60_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [nearbyKeyLat, nearbyKeyLng, selectedService]);

  // Sync nearest station from live unified Admin StationService (/api/v1/passenger/stations) with offline fallback
  useEffect(() => {
    let cancelled = false;
    fetch('/api/v1/passenger/stations')
      .then((res) => (res.ok ? res.json() : null))
      .then((liveStations) => {
        if (cancelled) return;
        if (Array.isArray(liveStations) && liveStations.length > 0) {
          if (myLocation?.lat && myLocation?.lng) {
            const sorted = [...liveStations].sort((a: any, b: any) => {
              const dA = Math.hypot((a.lat || 0) - myLocation.lat, (a.lng || 0) - myLocation.lng);
              const dB = Math.hypot((b.lat || 0) - myLocation.lat, (b.lng || 0) - myLocation.lng);
              return dA - dB;
            });
            if (sorted[0]?.id) {
              setStationId(sorted[0].id);
              return;
            }
          }
          if (!stationId && liveStations[0]?.id) {
            setStationId(liveStations[0].id);
          }
        } else if (!stationId && STATION_ZONES.length > 0) {
          setStationId(STATION_ZONES[0].id);
        }
      })
      .catch(() => {
        if (!cancelled && !stationId && STATION_ZONES.length > 0) {
          setStationId(STATION_ZONES[0].id);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [myLocation?.lat, myLocation?.lng, stationId, setStationId]);

  // Error feedback
  useEffect(() => {
    if (error) {
      setToastMessage('❌ ' + error);
    }
  }, [error, setToastMessage]);

  // Sync latest user profile and points balance from API
  useEffect(() => {
    apiFetch('/api/v1/passenger/me')
      .then((res) => {
        if (res?.user && useAuthStore.getState().user) {
          const currentPts = typeof res.user.pointsBalance === 'number' ? res.user.pointsBalance : 0;
          useAuthStore.getState().setUser({
            ...useAuthStore.getState().user!,
            pointsBalance: currentPts, // the server alone grants welcome points
            freeRidesRemaining: res.user.freeRidesRemaining !== undefined ? res.user.freeRidesRemaining : useAuthStore.getState().user!.freeRidesRemaining,
          });
        }
      })
      .catch(() => {});
  }, []);

  // Fetch dynamic Pricing R1.0 config (zone-aware when matchedZone is known)
  useEffect(() => {
    const zoneId = zoneAvailability?.matchedZone?.id;
    const pricingUrl = zoneId
      ? `/api/v1/passenger/pricing-config?zoneId=${encodeURIComponent(zoneId)}`
      : '/api/v1/passenger/pricing-config';
    apiFetch(pricingUrl)
      .then((cfg) => {
        if (!cfg) return;
        const motoInfo = cfg?.services?.MOTO || {
          effectiveFeePoints: cfg.motoFeePoints ?? cfg.baseFarePoints ?? 2,
          chargeTrigger: 'ON_DRIVER_ACCEPT',
          cancelRefundRule: 'REFUND_BEFORE_ARRIVAL',
          feeCollectionEnabled: true,
        };
        const taxiInfo = cfg?.services?.TAXI || {
          effectiveFeePoints: cfg.taxiFeePoints ?? 5,
          chargeTrigger: 'ON_DRIVER_ACCEPT',
          cancelRefundRule: 'REFUND_BEFORE_ARRIVAL',
          feeCollectionEnabled: true,
        };
        setServicePricingMap({ MOTO: motoInfo, TAXI: taxiInfo });
        if (Number(cfg.motoBase2KmThb) > 0) setStartFare(Number(cfg.motoBase2KmThb));
        if (cfg?.emergencyOverdraftLimit !== undefined) setEmergencyLimit(cfg.emergencyOverdraftLimit);
      })
      .catch(() => {});
  }, [zoneAvailability?.matchedZone?.id]);

  const activeServicePricing = servicePricingMap[selectedService];
  const hasFreeRides = (user?.freeRidesRemaining ?? 0) > 0;
  const pass = useActivePass(); // null = rides are paid with points
  const loadPass = usePassStore((s) => s.load);
  const [showPassModal, setShowPassModal] = useState(false);
  const [pickedPassId, setPickedPassId] = useState<string | null>(null);
  useEffect(() => {
    void loadPass().then((p) => {
      const picked = p?.enabled ? takeRememberedPass() : null;
      if (!picked) return;
      setPickedPassId(picked);
      setShowPassModal(true);
    });
  }, [loadPass]);
  const passCoverText = !pass
    ? ''
    : pass.active
      ? `${t('ใช้ Pass')} (${t('เหลือ')} ${pass.daysLeft} ${t('วัน')})`
      : pass.freeRidesLeft > 0
        ? `${t('เที่ยวฟรีเดือนนี้เหลือ')} ${pass.freeRidesLeft}`
        : t('ต้องซื้อ Pass ก่อนเรียกรถ');

  useEffect(() => {
    const nextPts = hasFreeRides ? 0 : Math.max(0, Number(activeServicePricing?.effectiveFeePoints ?? (selectedService === 'TAXI' ? 5 : 2)));
    setTripPoints(nextPts);
  }, [activeServicePricing, hasFreeRides, selectedService]);

  // Helper to format Thai schedule
  const formatThaiSchedule = useCallback((date: Date): string => {
    const now = new Date();
    const isToday = date.toDateString() === now.toDateString();
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const isTomorrow = date.toDateString() === tomorrow.toDateString();

    const hours = date.getHours().toString().padStart(2, '0');
    const minutes = date.getMinutes().toString().padStart(2, '0');
    const timeStr = `${hours}:${minutes} น.`;

    if (isToday) return `วันนี้ ${timeStr}`;
    if (isTomorrow) return `พรุ่งนี้ ${timeStr}`;

    const months = [t('ม.ค.'), t('ก.พ.'), t('มี.ค.'), t('เม.ย.'), t('พ.ค.'), t('มิ.ย.'), t('ก.ค.'), t('ส.ค.'), t('ก.ย.'), t('ต.ค.'), t('พ.ย.'), t('ธ.ค.')];
    return `${date.getDate()} ${months[date.getMonth()]} ${timeStr}`;
  }, []);

  const handleSelectScheduleDate = useCallback((date: Date) => {
    if (date.getTime() <= Date.now()) {
      setToastMessage('⚠️ กรุณาเลือกเวลาในอนาคต');
      return;
    }
    setScheduledAt(date.toISOString());
    setScheduledDisplay(formatThaiSchedule(date));
    setBookingMode('SCHEDULE');
    setShowScheduleModal(false);
    setToastMessage(`⏱️ ตั้งเวลานัดหมาย: ${formatThaiSchedule(date)}`);
  }, [formatThaiSchedule, setToastMessage]);

  const handleClearSchedule = useCallback(() => {
    setScheduledAt(null);
    setScheduledDisplay('');
    setBookingMode('NOW');
    setShowScheduleModal(false);
    setToastMessage('🔄 เปลี่ยนเป็นเรียกวินทันที');
  }, [setToastMessage]);

  const saveFavoriteDriver = useCallback((driver: FavoriteDriver) => {
    setFavoriteDrivers((prev) => {
      if (prev.some((d) => d.id === driver.id)) return prev;
      const updated = [driver, ...prev];
      try {
        localStorage.setItem('gozipp_favorite_drivers', JSON.stringify(updated));
      } catch {}
      return updated;
    });
  }, []);

  const removeFavoriteDriver = useCallback((driverId: string) => {
    setFavoriteDrivers((prev) => {
      const updated = prev.filter((d) => d.id !== driverId);
      try {
        localStorage.setItem('gozipp_favorite_drivers', JSON.stringify(updated));
      } catch {}
      return updated;
    });
    if (preferredDriver?.id === driverId) {
      setPreferredDriver(null);
    }
    setToastMessage('🗑️ ลบออกจากรายการวินประจำแล้ว');
  }, [preferredDriver, setToastMessage]);

  // Load favorite drivers from localStorage & check URL ref/driverId on mount
  useEffect(() => {
    try {
      const saved = localStorage.getItem('gozipp_favorite_drivers');
      if (saved) {
        setFavoriteDrivers(JSON.parse(saved));
      }
    } catch {}

    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const refDriverId = params.get('ref') || params.get('driverId');
      if (refDriverId && !/^P-/i.test(refDriverId)) { // P- codes are passengers' invite codes
        apiFetch(`/api/v1/passenger/drivers/search?q=${encodeURIComponent(refDriverId)}`)
          .then((drivers: FavoriteDriver[]) => {
            if (drivers && drivers.length > 0) {
              const matched = drivers[0];
              setPreferredDriver(matched);
              saveFavoriteDriver(matched);
              setToastMessage(`⭐ เชื่อมต่อกับพี่วินประจำ "${matched.nickname || matched.name}" เรียบร้อยแล้ว!`);
            }
          })
          .catch(() => {});
      }
    }

    // Load suggested drivers for the area
    apiFetch('/api/v1/passenger/drivers/candidates')
      .then((res: FavoriteDriver[]) => {
        if (Array.isArray(res)) setSuggestedDrivers(res);
      })
      .catch(() => {});
  }, [saveFavoriteDriver, setToastMessage]);

  // Hybrid Local-First AI Voice-to-Landmark & Destination Parser (0 Cloud Token Cost)
  const parseThaiVoiceCommand = useCallback(
    async (rawTranscript: string) => {
      const cleaned = rawTranscript.trim();
      if (!cleaned) return;

      // 1. Optional Local Ollama AI Bridge on Master Machine (localhost:11434) - 0 Cloud Tokens!
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 1200);
        const ollamaRes = await fetch('http://localhost:11434/api/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: 'qwen2.5:3b',
            prompt: `สกัดจุดรับจากข้อความเรียกรถนี้เป็นภาษาไทยสั้นๆ: "${cleaned}" ตอบเฉพาะจุดรับ`,
            stream: false,
          }),
          signal: controller.signal,
        });
        clearTimeout(timer);
        if (ollamaRes.ok) {
          const data = await ollamaRes.json();
          if (data?.response) {
            const parsedNote = data.response.trim().replace(/^["']|["']$/g, '');
            setPickupNote(parsedNote);
            setToastMessage(`🤖 Local AI บันทึกจุดรับ: "${parsedNote}"`);
            return;
          }
        }
      } catch {
        // Local Ollama not running; use built-in deterministic Thai NLP rule engine (0 token cost)
      }

      // 2. Built-in Deterministic Thai NLP Rule Engine + OpenStreetMap Nominatim Geocoding
      const destMatch = cleaned.match(/(?:ไปที่|ไปส่งที่|ไป)\s*([^\s]+.*)/i);
      if (destMatch && selectedService === 'TAXI') {
        const destName = destMatch[1].trim();
        setTaxiDestMode('SPECIFY');
        setTaxiDestQuery(destName);
        const match = POPULAR_BANGKOK_DESTINATIONS.find(d => d.name.toLowerCase().includes(destName.toLowerCase()));
        if (match) {
          selectTaxiDestination(match);
        } else {
          void handleTaxiDestSearch(destName);
          setToastMessage(`🎙️ ค้นหาปลายทางจากเสียง: "${destName}"`);
        }
        return;
      }

      const pickupMatch = cleaned.match(/(?:รับที่|รับหน้า|รอที่|รอหน้า|อยู่หน้า|จุดรับ)\s*([^\s]+.*)/i);
      const extractedNote = pickupMatch ? pickupMatch[1].trim() : cleaned;
      setPickupNote(extractedNote);
      setToastMessage(`🎙️ สั่งงานด้วยเสียงสำเร็จ: "${extractedNote}"`);
    },
    [setToastMessage, selectedService, selectTaxiDestination, handleTaxiDestSearch]
  );

  // Voice note simulation / Web Speech API (th-TH)
  const handleVoiceInput = useCallback(() => {
    if (typeof window !== 'undefined' && ('webkitSpeechRecognition' in window || 'SpeechRecognition' in window)) {
      try {
        const SpeechRecognition =
          (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
        const recognition = new SpeechRecognition();
        recognition.lang = 'th-TH';
        recognition.onstart = () => setToastMessage('🎙️ กำลังฟังคำสั่งเสียงภาษาไทย (บอกจุดรับ/จุดสังเกต หรือปลายทาง)...');
        recognition.onresult = (event: any) => {
          const text = event.results[0][0].transcript;
          if (text) {
            void parseThaiVoiceCommand(text);
          }
        };
        recognition.onerror = () => setToastMessage('⚠️ ไม่สามารถแปลงเสียงได้ กรุณาอนุญาตการใช้ไมโครโฟน');
        recognition.start();
        return;
      } catch (e) {
        // Fallback
      }
    }
    const samples = ['รับหน้าล็อบบี้คอนโด ตึก A', 'รอหน้าร้าน 7-Eleven ปากซอย', 'รอใต้ตึกหน้าป้อม รปภ.'];
    const chosen = samples[Math.floor(Math.random() * samples.length)];
    void parseThaiVoiceCommand(chosen);
  }, [setToastMessage, parseThaiVoiceCommand]);

  // Main Call Win handler with point comparison check, advance scheduling & favorite driver support
  const handleCallWin = async () => {
    if (!pinRef.current) {
      // No GPS and the map was never moved: a ride must not go to the map's default spot.
      setPinMode(true);
      setToastMessage(t('เลื่อนแผนที่ให้หมุดตรงจุดรับ แล้วกดยืนยัน'), 'location');
      return;
    }
    const currentPoints = user?.pointsBalance ?? 0;
    const canAfford = currentPoints >= tripPoints;

    // Days or points? The server decides; ask again if it has not answered yet.
    const passNow = usePassStore.getState().pass ?? (await loadPass());
    const usesPass = passNow?.enabled === true;
    if (usesPass && !passNow.active && passNow.freeRidesLeft <= 0) {
      setShowPassModal(true);
      return;
    }

    // Check if points are sufficient
    if (!usesPass && !canAfford) {
      setShowInsufficientPointsModal(true);
      return;
    }

    const { lat, lng } = pinRef.current || viewRef.current;

    let destLat = lat + 0.006;
    let destLng = lng + 0.004;
    let destAddress = 'แจ้งคนขับเมื่อขึ้นรถ (วินใกล้คุณ)';

    if (selectedService === 'TAXI') {
      if (taxiDestMode === 'SPECIFY' && selectedTaxiDest) {
        destLat = selectedTaxiDest.lat;
        destLng = selectedTaxiDest.lng;
        destAddress = selectedTaxiDest.name;
      } else {
        destAddress = 'แจ้งคนขับเมื่อขึ้นรถ (คิดตามมิเตอร์)';
      }
    }

    const rideOptions = {
      pickupNote: pickupNote.trim() || undefined,
      scheduledAt: bookingMode === 'SCHEDULE' && scheduledAt ? scheduledAt : undefined,
      preferredDriverId: preferredDriver?.id || undefined,
      serviceType: selectedService,
      taxiCategory: selectedService === 'TAXI' ? taxiCategory : undefined,
    };

    const success = await requestRide(lat, lng, currentAddress, destLat, destLng, destAddress, false, rideOptions);
    if (success) {
      const serverCredits = useRideStore.getState().estimate?.creditsUsed;
      const effectivePts = serverCredits !== undefined ? Number(serverCredits) : tripPoints;
      const trigger = useRideStore.getState().estimate?.pricingSnapshot?.chargeTrigger || activeServicePricing?.chargeTrigger;
      const isDeferred = trigger === 'ON_TRIP_COMPLETED' && effectivePts > 0;
      const remaining = effectivePts > 0 && !isDeferred ? currentPoints - effectivePts : currentPoints;
      if (effectivePts > 0 && !isDeferred) {
        useAuthStore.getState().updatePointsBalance(remaining);
      }
      if (usesPass) void loadPass();
      const feeNote = usesPass
        ? passNow.active ? 'ใช้ GOZIPP Pass' : 'ใช้เที่ยวฟรีประจำเดือน'
        : effectivePts === 0
          ? 'ฟรีค่าบริการ 0 แต้ม'
          : isDeferred
            ? `ค่าบริการ ${effectivePts} แต้ม (หักเมื่อจบทริป)`
            : `หัก ${effectivePts} แต้มเมื่อรับงาน (คงเหลือ ${remaining} แต้ม)`;
      if (bookingMode === 'SCHEDULE') {
        setToastMessage(`⏱️ นัดหมายเวลาล่วงหน้าสำเร็จ! (${scheduledDisplay}) • ${feeNote}`);
      } else if (preferredDriver) {
        setToastMessage(`⭐ เรียกพี่วินขาประจำ "${preferredDriver.nickname || preferredDriver.name}" สำเร็จ! • ${feeNote}`);
      } else if (selectedService === 'TAXI') {
        const destText = taxiDestMode === 'SPECIFY' && selectedTaxiDest ? `ไป "${selectedTaxiDest.name}"` : '(คิดตามมิเตอร์)';
        setToastMessage(`🚕 ส่งคำขอเรียกรถ TAXI ${destText} สำเร็จ! • ${feeNote}`);
      } else {
        setToastMessage(`🛵 เรียกวินสำเร็จ! • ${feeNote}`);
      }
    }
  };

  // Emergency Ride Handler (Allows ride with overdraft / negative balance)
  const handleEmergencyCall = async () => {
    const currentPoints = user?.pointsBalance ?? 0;

    // Overdraft limit guard: configured by Admin
    if (currentPoints < -emergencyLimit) {
      setToastMessage(`❌ คุณมียอดค้างชำระฉุกเฉินสะสมเกินกำหนด (-${emergencyLimit} แต้ม) กรุณาเติมแต้มก่อนใช้งานต่อ`);
      return;
    }

    setShowInsufficientPointsModal(false);

    const { lat, lng } = pinRef.current || viewRef.current;

    let destLat = lat + 0.006;
    let destLng = lng + 0.004;
    let destAddress = 'แจ้งคนขับเมื่อขึ้นรถ (วินใกล้คุณ)';

    if (selectedService === 'TAXI') {
      if (taxiDestMode === 'SPECIFY' && selectedTaxiDest) {
        destLat = selectedTaxiDest.lat;
        destLng = selectedTaxiDest.lng;
        destAddress = selectedTaxiDest.name;
      } else {
        destAddress = 'แจ้งคนขับเมื่อขึ้นรถ (คิดตามมิเตอร์)';
      }
    }

    const rideOptions = {
      pickupNote: pickupNote.trim() || undefined,
      scheduledAt: bookingMode === 'SCHEDULE' && scheduledAt ? scheduledAt : undefined,
      preferredDriverId: preferredDriver?.id || undefined,
      serviceType: selectedService,
      taxiCategory: selectedService === 'TAXI' ? taxiCategory : undefined,
    };

    const success = await requestRide(lat, lng, currentAddress, destLat, destLng, destAddress, true, rideOptions);
    if (success) {
      const newNegativeBalance = currentPoints - tripPoints;
      useAuthStore.getState().updatePointsBalance(newNegativeBalance);
      setToastMessage(
        `🚨 เรียกวินในโหมดฉุกเฉินแล้ว! บันทึกยอดแต้มติดลบ ${newNegativeBalance} แต้ม (ระบบจะ Balance หักลบอัตโนมัติเมื่อเติมแต้มครั้งถัดไป)`
      );
    }
  };

  const effectiveTopupAmount = selectedTopupPackage?.amountBaht ?? 0;
  const effectiveTopupPoints = selectedTopupPackage ? selectedTopupPackage.points + selectedTopupPackage.bonusPoints : 0;

  const handleCloseQuickTopup = () => {
    setShowQuickTopupModal(false);
    setQuickTopupStep('INPUT');
    setQuickPaymentData(null);
  };

  // Step 1 -> 2: Request PromptPay Topup
  const handleGenerateQuickQr = async () => {
    if (!selectedTopupPackage) return;

    setIsTopupLoading(true);
    try {
      setQuickPaymentData(await createTopup(selectedTopupPackage.id));
      setQuickTopupStep('QR');
      setToastMessage(`📲 สร้าง QR Code พร้อมเพย์ ${effectiveTopupAmount} บาท สำเร็จ!`);
    } catch (err: any) {
      setToastMessage('❌ ' + (err.message || t('ไม่สามารถสร้างรายการเติมเงินได้')));
    } finally {
      setIsTopupLoading(false);
    }
  };

  // Step 2: Download / Save QR Code Image for Mobile Banking App Scan
  const handleSaveQuickQrImage = async () => {
    if (!quickPaymentData) return;
    setIsSavingQrImage(true);
    const saved = await saveTopupQr(quickPaymentData);
    setToastMessage(saved
      ? '📥 บันทึกภาพ QR Code ลงเครื่องแล้ว! เปิดแอปธนาคารเพื่อสแกนรูปภาพได้เลย'
      : '📥 เปิดรูปภาพ QR Code แล้ว กดค้างที่ภาพเพื่อบันทึกลงอัลบั้ม');
    setIsSavingQrImage(false);
  };

  // Step 2: Check payment status. Only the server's CONFIRMED status counts as paid; a pending,
  // failed or unreachable check never changes the displayed balance.
  const checkQuickPayment = useCallback(async (silent: boolean) => {
    if (!quickPaymentData) return;
    if (!silent) setIsTopupLoading(true);
    try {
      const res = await apiFetch('/api/v1/credit/topup/confirm', {
        method: 'POST',
        body: JSON.stringify({ paymentRef: quickPaymentData.paymentRef }),
      });
      if (res?.status === 'CONFIRMED') {
        const bal = await apiFetch('/api/v1/credit/balance').catch(() => null);
        const hasBalance = typeof bal?.balance === 'number';
        if (hasBalance) useAuthStore.getState().updatePointsBalance(bal.balance);
        setToastMessage(
          `✅ ได้รับการชำระเงิน ${quickPaymentData.amount} บาทแล้ว${hasBalance ? ` (คงเหลือ ${bal.balance} แต้ม)` : ''}`
        );
        setShowQuickTopupModal(false);
        setQuickTopupStep('INPUT');
        setQuickPaymentData(null);
        setShowInsufficientPointsModal(false);
      } else if (res?.status === 'FAILED') {
        setToastMessage('❌ การชำระเงินไม่สำเร็จหรือ QR หมดอายุ กรุณาสร้างรายการใหม่');
        setQuickTopupStep('INPUT');
        setQuickPaymentData(null);
      } else if (!silent) {
        setToastMessage('⏳ ยังไม่ได้รับการยืนยันการโอน แต้มจะเพิ่มเมื่อยืนยันแล้ว');
      }
    } catch (err: any) {
      if (!silent) setToastMessage('❌ ' + (err.message || t('ตรวจสอบสถานะไม่สำเร็จ')));
    } finally {
      if (!silent) setIsTopupLoading(false);
    }
  }, [quickPaymentData, setToastMessage]); // `t` changes every render and would keep resetting the poll

  const handleConfirmQuickPaid = () => checkQuickPayment(false);

  // Poll every 5 s while the QR is shown (up to 15 minutes).
  useEffect(() => {
    if (quickTopupStep !== 'QR' || !quickPaymentData) return;
    const started = Date.now();
    const timer = setInterval(() => {
      if (Date.now() - started > 15 * 60 * 1000) return clearInterval(timer);
      checkQuickPayment(true);
    }, 5000);
    return () => clearInterval(timer);
  }, [quickTopupStep, quickPaymentData, checkQuickPayment]);

  const nearestEta = nearbyDrivers?.length ? Math.min(...nearbyDrivers.map((d) => d.etaMins)) : null;
  const toggleSheet = () => setSheetOpen((open) => !open);
  const mapButton = 'flex h-12 w-12 items-center justify-center rounded-full border border-slate-600/70 bg-[#0d1b26]/90 text-slate-100 shadow-lg active:scale-95';

  return (
    <div className="relative w-full max-w-full h-full min-h-0 flex-1 flex flex-col overflow-hidden font-kanit box-border select-none bg-[#07131d]">
      <div className="relative z-20 px-3 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2 sm:px-4 shrink-0 w-full max-w-full min-w-0 box-border border-b border-slate-800">
        {/* Header Bar */}
        <div className="flex items-center justify-between pointer-events-auto w-full max-w-full min-w-0">
          {/* Logo (Official GoZipp Branding - High-Res Horizontal Transparent) */}
          <div className="flex items-center shrink-0">
            <img
              src="/brand/logo-gozipp-horizontal-transparent.png"
              alt="GOZIPP - RIDE FAST. MOVE SMART."
              className="h-9 max-[359px]:h-7 sm:h-11 w-auto object-contain drop-shadow-[0_2px_12px_rgba(0,229,139,0.35)] select-none pointer-events-none"
            />
          </div>

          {/* Right Actions: Points Balance Pill + Safety Badge + Notification */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {/* GOZIPP Pass: days left */}
            {pass && (
              <button
                onClick={() => setShowPassModal(true)}
                title={t('ซื้อ GOZIPP Pass')}
                className={`flex items-center gap-1.5 border px-3.5 rounded-full text-sm font-bold whitespace-nowrap active:scale-95 ${
                  pass.active && pass.daysLeft > 2
                    ? 'bg-[#08221b]/90 border-[#00e58b]/50 text-[#00e58b]'
                    : 'bg-amber-950/90 border-amber-400/60 text-amber-200'
                }`}
              >
                <ShieldCheck aria-hidden="true" className="w-4 h-4 shrink-0" />
                {pass.active ? `Pass ${pass.daysLeft} ${t('วัน')}` : t('ซื้อ Pass')}
              </button>
            )}
            {/* Passenger Points Balance Pill */}
            {!pass && <button
              onClick={() => setShowQuickTopupModal(true)}
              className={`backdrop-blur-md border px-2 sm:px-2.5 py-1 rounded-full text-xs font-bold flex items-center gap-1.5 shadow-lg active:scale-95 transition-all ${
                (user?.pointsBalance ?? 0) < 0
                  ? 'bg-rose-950/80 border-rose-500/60 text-rose-300'
                  : 'bg-[#08221b]/90 border-[#00e58b]/50 text-[#00e58b]'
              }`}
              title="แต้มคงเหลือของคุณ (แตะเพื่อเติมแต้ม)"
            >
              {(user?.pointsBalance ?? 0) < 0 ? (
                <>
                  <AlertTriangle className="w-3 h-3 text-rose-400 shrink-0 animate-pulse" />
                  <span>{user?.pointsBalance} แต้ม</span>
                </>
              ) : (
                <>
                  <Coins className="w-3 h-3 text-[#00e58b] shrink-0" />
                  <span>{user?.pointsBalance ?? 0} แต้ม</span>
                </>
              )}
              <span className="w-3.5 h-3.5 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center text-xs ml-0.5 font-black">
                +
              </span>
            </button>}

            <button
              onClick={() => setActiveTab('PROFILE')}
              aria-label={t('โปรไฟล์')}
              className="w-11 h-11 rounded-full bg-[#12222f] border border-slate-600/70 text-slate-200 flex items-center justify-center active:scale-95 shrink-0"
            >
              <CircleUserRound className="w-6 h-6" />
            </button>
          </div>
        </div>
      </div>

      {/* MAP: takes whatever height the sheet leaves */}
      <div className="gz-home-map relative isolate min-h-[130px] [@media(max-height:700px)]:min-h-[104px] flex-1 overflow-hidden bg-[#0b1722]">
        <PassengerHomeMap
          focus={focus}
          label={myLocation ? t('จุดรับของคุณ') : t('เลื่อนแผนที่ไปจุดรับ')}
          movingLabel={t('กำลังเลื่อนจุดรับ...')}
          onPin={handleMapMoved}
          drivers={nearbyDrivers || NO_DRIVERS}
          light={mapLight}
        />
        <button
          type="button"
          onClick={handleRecenter}
          className={`absolute left-3 top-2 z-[1001] flex items-center gap-2 rounded-full border bg-[#0d1b26]/90 px-3.5 text-sm font-bold text-white shadow-lg active:scale-95 ${gpsDenied ? 'border-amber-400/70' : 'border-slate-600/70'}`}
        >
          <LocateFixed aria-hidden="true" className={`h-4 w-4 shrink-0 ${gpsDenied ? 'text-amber-300' : 'text-[#00e58b]'}`} />
          <span role="status">
            {locating || (!myLocation && !gpsDenied)
              ? t('GPS กำลังระบุตำแหน่งของคุณ')
              : gpsDenied
                ? t('เปิด GPS เพื่อระบุตำแหน่ง')
                : !isGpsLocked
                  ? t('กลับไปตำแหน่งของฉัน')
                  : gpsAccuracy !== null && gpsAccuracy > 30
                    ? `GPS ±${gpsAccuracy} ${t('ม.')}`
                    : t('GPS พร้อมนำทาง')}
          </span>
        </button>
        <div className="gz-map-controls absolute bottom-7 right-3 z-[1001] flex flex-col gap-2">
          <button
            type="button"
            onClick={() => {
              localStorage.setItem(MAP_STYLE_KEY, mapLight ? '0' : '1');
              setMapLight(!mapLight);
            }}
            aria-pressed={mapLight}
            aria-label={t('แผนที่แบบสว่าง')}
            className={`gz-map-extra ${mapButton}`}
          >
            <Layers className="h-5 w-5" />
          </button>
          <button type="button" onClick={() => setShowSafetyModal(true)} aria-label={t('ปลอดภัย')} className={`${mapButton} !text-[#00e58b]`}>
            <ShieldCheck className="h-5 w-5" />
          </button>
          <button type="button" onClick={handleRecenter} aria-label={t('ระบุตำแหน่งปัจจุบัน')} className={mapButton}>
            <LocateFixed className="h-5 w-5" />
          </button>
        </div>
        <div className="gz-map-banner absolute bottom-5 left-0 right-14 z-[1001] h-16 flex-col">
          <InstallPwaPrompt mode="banner" />
        </div>
      </div>

      {/* BOOKING SHEET: options scroll if they ever outgrow the screen, the call button never does */}
      <div className="relative z-20 -mt-4 min-h-0 flex flex-col w-full box-border bg-[#0d1b26] rounded-t-3xl border-t border-slate-700/70 px-3 pb-2 shadow-[0_-10px_30px_rgba(0,0,0,0.45)]">
        <button
          type="button"
          onClick={toggleSheet}
          onTouchStart={(e) => { dragStartY.current = e.touches[0].clientY; }}
          onTouchEnd={(e) => {
            const moved = e.changedTouches[0].clientY - dragStartY.current;
            if (Math.abs(moved) < 24) return; // a tap: onClick handles it
            e.preventDefault();
            setSheetOpen(moved < 0);
          }}
          aria-expanded={sheetOpen}
          aria-label={sheetOpen ? t('ย่อแผงเพื่อดูแผนที่') : t('ขยายแผง')}
          className="min-h-[28px] w-full shrink-0 touch-none flex items-center justify-center"
        >
          <span className="h-1 w-10 rounded-full bg-slate-500" />
        </button>
        <div className={`min-h-0 overflow-y-auto no-scrollbar space-y-2.5 pb-2.5 ${pinMode ? '[&>*:not(:first-child)]:hidden' : ''}`}>
        <div className="flex items-start gap-2 px-1 text-sm text-slate-300">
          <span aria-hidden="true" className={`mt-[5px] h-2.5 w-2.5 shrink-0 rounded-full ring-4 ${myLocation ? 'bg-[#00e58b] ring-[#00e58b]/20' : 'bg-amber-400 ring-amber-400/20'}`} />
          {!myLocation && gpsDenied ? (
            // Works without GPS: the passenger moves the map under the pin.
            <button type="button" onClick={() => setPinMode(true)} className="-my-3 min-w-0 flex-1 text-left">
              {t('ยังไม่ทราบตำแหน่ง')} • <span className="font-semibold text-[#00e58b]">{t('แตะเพื่อระบุพิกัด')}</span>
            </button>
          ) : (
          <p role="status" className="min-w-0 line-clamp-2">
            {!myLocation ? t('GPS กำลังระบุตำแหน่งของคุณ') : (
              <>
                {t('จุดรับ')}: <span className="font-semibold text-white">{currentAddress}</span>{' '}
                <span className={nearbyDrivers?.length === 0 ? 'text-amber-200' : ''}>
                  ({nearbyDrivers === null
                    ? t('กำลังค้นหาคนขับรอบตัว')
                    : nearbyDrivers.length > 0
                      ? `${t('คนขับว่าง')} ${nearbyDrivers.length} ${t('คัน')}`
                      : t('ยังไม่มีคนขับว่าง')})
                </span>
              </>
            )}
          </p>
          )}
        </div>

        {sheetOpen && (
          <>
            <div className="flex items-center rounded-2xl border border-emerald-500/50 bg-[#132a35] pl-3.5 focus-within:border-[#00e58b]">
              <MapPin aria-hidden="true" className="mr-2.5 h-5 w-5 shrink-0 text-slate-300" />
              <input
                type="text"
                value={pickupNote}
                onChange={(e) => setPickupNote(e.target.value)}
                aria-label={t('บอกจุดรับ (สำหรับคนขับ)')}
                placeholder={t('บอกคนขับ เช่น หน้าร้านกาแฟ')}
                className="h-12 w-full min-w-0 flex-1 bg-transparent text-base text-white placeholder-slate-400 outline-none"
              />
              <button onClick={handleVoiceInput} aria-label={t('พูดบอกจุดรับ')} className="flex h-12 w-12 shrink-0 items-center justify-center text-slate-200 active:scale-95">
                <Mic className="h-5 w-5" />
              </button>
            </div>
            <div
              onScroll={(e) => {
                const el = e.currentTarget;
                el.classList.toggle('gz-fade-right', el.scrollWidth - el.clientWidth - el.scrollLeft > 8);
              }}
              className="gz-fade-right -mx-3 flex gap-2 overflow-x-auto pl-3 pr-6 no-scrollbar"
            >
              {dynamicChips.map((chip) => {
                const isSelected = pickupNote === chip;
                return (
                  <button
                    key={chip}
                    onClick={() => setPickupNote(isSelected ? '' : chip)}
                    aria-pressed={isSelected}
                    className={`shrink-0 whitespace-nowrap rounded-full border px-4 text-sm active:scale-95 ${
                      isSelected ? 'border-[#00e58b] bg-[#00e58b] font-bold text-[#041a12]' : 'border-slate-600/70 bg-[#152632] text-slate-100'
                    }`}
                  >
                    {chip}
                  </button>
                );
              })}
              <button type="button" onClick={() => setPinMode(true)} className="shrink-0 whitespace-nowrap rounded-full border border-sky-400/40 bg-[#152632] px-4 text-sm font-bold text-sky-300">
                {t('ขยับหมุดจุดรับ')}
              </button>
              <button onClick={() => setShowPickupPickerModal(true)} className="shrink-0 whitespace-nowrap rounded-full border border-emerald-500/40 bg-[#152632] px-4 text-sm font-bold text-[#00e58b]">
                {t('เลือกจุดในพื้นที่')}
              </button>
            </div>
          </>
        )}

        <div role="group" aria-label={t('ประเภทรถ')} className="grid grid-cols-2 gap-2.5">
          {([['MOTO', MotoArt, t('วินมอเตอร์ไซค์')], ['TAXI', CarArt, t('แท็กซี่')]] as const).map(([service, Art, label]) => {
            const isSelected = selectedService === service;
            const fee = servicePricingMap[service].effectiveFeePoints;
            const facts = [
              isSelected && nearestEta !== null && `${nearestEta} ${t('นาที')}`,
              service === 'TAXI' ? t('ตามมิเตอร์') : startFare !== null && `${t('เริ่มต้น')}\u00a0฿${startFare}`,
              !pass && (fee === 0 || hasFreeRides ? t('ฟรี') : `${fee} ${t('แต้ม')}`),
            ].filter(Boolean).join(' • ');
            return (
              <button
                key={service}
                type="button"
                aria-pressed={isSelected}
                onClick={() => setSelectedService(service)}
                className={`relative flex min-h-[60px] min-w-0 items-center gap-2 rounded-2xl border px-2.5 py-2 text-left ${
                  !isSelected ? 'border-slate-700 bg-[#12222f] text-slate-400' : service === 'TAXI' ? 'border-amber-400 bg-amber-400/15 text-amber-300' : 'border-[#00e58b] bg-[#0b3327] text-[#2ee6a0]'
                }`}
              >
                <Art className="h-7 w-11 shrink-0 max-[379px]:w-9 max-[339px]:hidden" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[15px] max-[379px]:text-sm font-bold leading-tight text-white">{label}</span>
                  <span className="mt-0.5 block text-xs leading-tight text-slate-300">{facts}</span>
                </span>
                {isSelected && <span aria-hidden="true" className="absolute right-2 top-2 h-2 w-2 rounded-full bg-current" />}
              </button>
            );
          })}
        </div>

        <div className="grid grid-cols-2 gap-2">
          {[
            {
              key: 'time', Icon: Clock, label: t('เวลาเดินทาง'), chosen: bookingMode === 'SCHEDULE' && !!scheduledAt,
              value: bookingMode === 'SCHEDULE' && scheduledAt ? scheduledDisplay : t('เรียกตอนนี้'),
              open: () => setShowScheduleModal(true), clear: handleClearSchedule, clearLabel: t('ยกเลิกเวลานัด'),
            },
            {
              key: 'driver', Icon: Star, label: preferredDriver ? preferredDriver.plate || t('คนขับ') : t('คนขับ'), chosen: !!preferredDriver,
              value: preferredDriver ? preferredDriver.nickname || preferredDriver.name : t('คนไหนก็ได้'),
              open: () => setShowDriverPickerModal(true),
              clear: () => { setPreferredDriver(null); setToastMessage(t('เปลี่ยนเป็นวินทั่วไปตามคิว')); }, clearLabel: t('ยกเลิกวินประจำ'),
            },
          ].map(({ key, Icon, label, chosen, value, open, clear, clearLabel }) => (
            <div key={key} className={`flex items-center rounded-2xl border min-w-0 ${chosen ? 'border-[#00e58b] bg-[#0b3327]' : 'border-slate-700 bg-[#12222f]'}`}>
              <button type="button" onClick={open} className="flex-1 min-w-0 min-h-[52px] flex items-center gap-2 pl-3 pr-1 text-left">
                <Icon aria-hidden="true" className={`w-5 h-5 shrink-0 ${chosen ? 'text-[#00e58b]' : 'text-slate-300'}`} />
                <span className="min-w-0">
                  <span className="block text-xs text-slate-300 truncate">{label}</span>
                  <span className="block text-sm font-bold text-white truncate">{value}</span>
                </span>
              </button>
              {chosen ? (
                <button type="button" onClick={clear} aria-label={clearLabel} className="flex items-center justify-center text-slate-200 shrink-0"><X className="w-5 h-5" /></button>
              ) : (
                <ChevronDown aria-hidden="true" className="w-5 h-5 mr-2.5 text-slate-300 shrink-0" />
              )}
            </div>
          ))}
        </div>

        {selectedService === 'TAXI' && (
          <div className="pointer-events-auto w-full mb-2 bg-amber-950/40 border border-amber-500/30 rounded-xl p-2 text-xs text-amber-200 flex items-center gap-2">
            <Info className="w-4 h-4 text-amber-400 shrink-0" />
            <span>{t('โหมดทดสอบ Staging (ยังไม่เปิดให้บริการสาธารณะ • ไม่มีการเก็บค่าโดยสารจริง)')}</span>
          </div>
        )}

        {/* Flexible Dual-Mode Destination Selector for TAXI */}
        {selectedService === 'TAXI' && (
          <div className="pointer-events-auto w-full mb-2 bg-[#091b27]/95 border border-amber-500/30 rounded-2xl p-3 shadow-xl backdrop-blur-md">
            {/* Mode Header Tabs: ระบุจุดหมาย VS แจ้งเมื่อขึ้นรถ */}
            <div className="mb-2.5">
              <div className="text-sm font-bold text-amber-300 mb-1.5">{t('จุดหมายปลายทาง')}</div>
              <div className="grid grid-cols-2 bg-slate-900/90 rounded-xl p-0.5 border border-slate-800 text-sm">
                <button
                  type="button"
                  onClick={() => setTaxiDestMode('SPECIFY')}
                  className={`px-2.5 py-1 rounded-lg font-bold transition-all ${
                    taxiDestMode === 'SPECIFY'
                      ? 'bg-amber-400 text-slate-950 shadow-sm'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {t('ระบุจุดหมาย')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTaxiDestMode('SKIP');
                    setSelectedTaxiDest(null);
                    setTaxiDestQuery('');
                  }}
                  className={`px-2.5 py-1 rounded-lg font-bold transition-all ${
                    taxiDestMode === 'SKIP'
                      ? 'bg-amber-400 text-slate-950 shadow-sm'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {t('⚡ แจ้งเมื่อขึ้นรถ')}
                </button>
              </div>
            </div>

            {taxiDestMode === 'SPECIFY' ? (
              <div className="space-y-2">
                {/* Selected Destination Pill OR Search Input */}
                {selectedTaxiDest ? (
                  <div className="bg-amber-950/40 border border-amber-500/40 rounded-xl p-3 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <div className="w-8 h-8 rounded-lg bg-amber-400/20 text-amber-300 flex items-center justify-center shrink-0 text-sm">
                          🎯
                        </div>
                        <div className="min-w-0">
                          <div className="text-xs font-black text-white truncate">{selectedTaxiDest.name}</div>
                          {selectedTaxiDest.address && (
                            <div className="text-[11px] text-slate-400 truncate">{selectedTaxiDest.address}</div>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedTaxiDest(null);
                          setTaxiDestQuery('');
                        }}
                        className="text-slate-400 hover:text-red-400 p-1 text-xs shrink-0"
                        title="เปลี่ยนจุดหมาย"
                      >
                        ✕
                      </button>
                    </div>
                    {taxiFareEstimate && (
                      <div className="rounded-xl bg-slate-950/70 border border-slate-800 px-3 py-2 space-y-1">
                        <div className="flex items-center justify-between text-xs gap-2">
                          <span className="text-slate-300">ระยะทางโดยประมาณ</span>
                          <span className="font-mono font-bold text-amber-300">
                            ~{taxiFareEstimate.roadKm} กม. (~{taxiFareEstimate.durationMins} นาที)
                          </span>
                        </div>
                        <div className="flex items-center justify-between text-xs gap-2">
                          <span className="text-slate-300">ค่ามิเตอร์ ขบ. คร่าวๆ</span>
                          <span className="font-mono font-black text-emerald-400 text-sm">
                            ฿{taxiFareEstimate.minFare} – ฿{taxiFareEstimate.maxFare}
                          </span>
                        </div>
                        <div className="text-[10px] text-slate-400">
                          คำนวณเบื้องต้นตามอัตราค่าโดยสารแท็กซี่ ขบ. • ชำระตามมิเตอร์จริงกับคนขับโดยตรง (GP 0%)
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <div>
                    <div className="relative">
                      <input
                        type="text"
                        value={taxiDestQuery}
                        onChange={(e) => handleTaxiDestSearch(e.target.value)}
                        placeholder="พิมพ์ค้นหาปลายทาง (เช่น สยามพารากอน, หมอชิต, สุวรรณภูมิ...)"
                        className="w-full bg-slate-950/90 border border-slate-700 focus:border-amber-400 rounded-xl py-2 pl-8 pr-16 text-xs text-white placeholder-slate-500 outline-none transition-all"
                      />
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      {taxiDestQuery && (
                        <button
                          type="button"
                          onClick={() => {
                            setTaxiDestQuery('');
                            setTaxiDestSuggestions([]);
                          }}
                          className="absolute right-8 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white text-xs px-1"
                        >
                          ✕
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleVoiceInput}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-amber-400 hover:text-amber-300 p-1"
                        title="สั่งปลายทางด้วยเสียง"
                      >
                        <Mic className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    {/* Suggestions Dropdown */}
                    {taxiDestSuggestions.length > 0 && (
                      <div className="mt-1 bg-slate-900 border border-slate-700 rounded-xl overflow-hidden shadow-xl max-h-48 overflow-y-auto">
                        {taxiDestSuggestions.map((item, idx) => (
                          <button
                            key={idx}
                            type="button"
                            onClick={() => selectTaxiDestination(item)}
                            className="w-full text-left px-3 py-2 text-xs hover:bg-slate-800 border-b border-slate-800/60 last:border-b-0 flex items-center justify-between text-slate-200"
                          >
                            <div className="truncate min-w-0 pr-2">
                              <div className="font-bold text-white truncate">{item.name}</div>
                              {item.address && <div className="text-xs text-slate-400 truncate">{item.address}</div>}
                            </div>
                            <span className="text-xs text-amber-400 shrink-0 font-mono">{t('เลือก ➔')}</span>
                          </button>
                        ))}
                      </div>
                    )}

                    {/* Quick Landmark Chips */}
                    <div className="mt-2">
                      <div className="text-xs text-slate-400 mb-1 flex items-center gap-1">
                        <Sparkles className="w-3 h-3 text-amber-400" />
                        <span>{t('แตะเพื่อเลือกจุดหมายยอดนิยม:')}</span>
                      </div>
                      <div className="flex gap-1.5 overflow-x-auto pb-1 scrollbar-none">
                        {POPULAR_BANGKOK_DESTINATIONS.slice(0, 6).map((item, idx) => (
                          <button
                            key={idx}
                            type="button"
                            onClick={() => selectTaxiDestination(item)}
                            className="shrink-0 bg-slate-900/80 hover:bg-slate-800 border border-slate-700/80 hover:border-amber-400/50 rounded-lg px-2 py-1 text-xs text-slate-300 font-medium flex items-center gap-1 transition-all"
                          >
                            <span>{item.category?.split(' ')[0]}</span>
                            <span>{item.name}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              /* Skip Mode Notice */
              <div className="bg-amber-950/30 border border-amber-500/20 rounded-xl p-2.5 text-xs text-amber-200/90 flex items-center gap-2">
                <div className="text-xl shrink-0">⚡</div>
                <div>
                  <div className="font-bold text-white text-xs">{t('โหมดด่วน: แจ้งปลายทางเมื่อขึ้นรถ')}</div>
                  <div className="text-xs text-amber-300/80 mt-0.5">
                    {t('บอกจุดหมายกับคนขับโดยตรงเมื่อขึ้นรถ และคิดค่าโดยสารตามมิเตอร์มาตรฐานกรมการขนส่งฯ')}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Geo-Fenced Pilot Rollout Status Banner */}
        {zoneAvailability && zoneAvailability.mode === 'RESTRICTED_ZONES' && (
          <div className="pointer-events-auto w-full max-w-full">
            {zoneAvailability.available && zoneAvailability.matchedZone ? (
              <div className="flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-xs font-bold text-emerald-300">
                <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" />
                <span className="truncate">
                  เปิดให้บริการนำร่อง: {zoneAvailability.matchedZone.name}
                </span>
              </div>
            ) : !zoneAvailability.available ? (
              <div className="p-3 rounded-2xl bg-amber-950/80 border border-amber-400/35 text-xs text-amber-100 space-y-1 shadow-xl">
                <div className="font-black text-amber-300 flex items-center gap-1.5">
                  <span>{t('📍 พื้นที่ของคุณอยู่นอกเขตทดลองให้บริการ')}</span>
                </div>
                <p className="text-xs text-amber-100/90 leading-relaxed">
                  {zoneAvailability.message}
                </p>
                {zoneAvailability.activeZones && zoneAvailability.activeZones.length > 0 && (
                  <div className="flex flex-wrap gap-1 pt-1">
                    {zoneAvailability.activeZones.map((z) => (
                      <span
                        key={z.id}
                        className="px-2 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-400/30 text-xs font-bold text-emerald-300"
                      >
                        🟢 {z.name}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ) : null}
          </div>
        )}

        {/* Coupon (validated again on the server when the ride is requested) */}
        <div className="pointer-events-auto w-full max-w-full">
          {!pass && <PromoCodeInput />}
        </div>

        </div>

        {/* Main CTA Button: เรียกวิน / ยืนยันนัดหมาย */}
        {pinMode && (
          <button type="button" onClick={confirmPin} className="mb-2 min-h-14 w-full shrink-0 rounded-2xl bg-[#00e58b] text-lg font-black text-[#041a12] active:scale-[0.98]">
            {t('ยืนยันจุดรับนี้')}
          </button>
        )}
        <div className={`shrink-0 w-full ${pinMode ? 'hidden' : ''}`}>
          <button
            onClick={handleCallWin}
            disabled={isLoading || isSearching || (zoneAvailability !== null && !zoneAvailability.available)}
            className={`w-full min-h-14 px-4 rounded-2xl font-black text-lg flex items-center justify-center gap-2 hover:brightness-105 active:scale-[0.98] transition-all disabled:opacity-50 ${
              selectedService === 'TAXI'
                ? 'text-slate-950 bg-gradient-to-r from-amber-300 via-amber-400 to-yellow-500 shadow-[0_10px_25px_rgba(245,158,11,0.35)]'
                : bookingMode === 'SCHEDULE' && scheduledAt
                ? 'text-[#041a12] bg-gradient-to-r from-emerald-300 via-teal-300 to-[#00e58b] shadow-[0_10px_25px_rgba(0,229,139,0.35)]'
                : preferredDriver
                ? 'text-[#191003] bg-gradient-to-r from-amber-300 via-yellow-400 to-[#00e58b] shadow-[0_10px_25px_rgba(245,158,11,0.35)]'
                : 'text-[#041a12] bg-gradient-to-r from-[#00f293] via-[#00d075] to-[#00b865] shadow-[0_10px_25px_rgba(0,229,139,0.35)]'
            }`}
          >
            {selectedService === 'TAXI' ? (
              <Car className="w-4 h-4 sm:w-5 sm:h-5 text-slate-950 stroke-[2.5]" />
            ) : bookingMode === 'SCHEDULE' && scheduledAt ? (
              <Clock className="w-4 h-4 sm:w-5 sm:h-5 text-[#041a12] stroke-[2.5]" />
            ) : preferredDriver ? (
              <Star className="w-4 h-4 sm:w-5 sm:h-5 text-[#191003] fill-[#191003]" />
            ) : (
              <Bike className="w-4 h-4 sm:w-5 sm:h-5 text-[#041a12] stroke-[2.5]" />
            )}
            <span className="tracking-tight font-black line-clamp-2 min-w-0">
              {isLoading
                ? 'กำลังส่งคำขอ...'
                : selectedService === 'TAXI'
                ? (taxiDestMode === 'SPECIFY' && selectedTaxiDest
                    ? `${t('เรียกแท็กซี่ (ทดสอบ)')} · ${selectedTaxiDest.name}`
                    : t('เรียกแท็กซี่ (ทดสอบ)'))
                : bookingMode === 'SCHEDULE' && scheduledAt
                ? (preferredDriver ? `นัดหมายวินประจำ (${scheduledDisplay})` : `ยืนยันนัดหมายเวลา (${scheduledDisplay})`)
                : preferredDriver
                ? `เรียกพี่วินขาประจำ (${preferredDriver.nickname || preferredDriver.name})`
                : t('เรียกวินใกล้ฉัน')}
            </span>
            <ArrowRight className="w-4 h-4 sm:w-5 sm:h-5 text-current stroke-[2.5]" />
          </button>

          {/* Subtext info */}
          <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5 mt-1.5 text-xs text-slate-300 font-normal">
            <span className="inline-flex items-center gap-1">
              {selectedService === 'TAXI'
                ? (taxiDestMode === 'SPECIFY' && selectedTaxiDest && taxiFareEstimate
                    ? `ระยะทาง ~${taxiFareEstimate.roadKm} กม. · ประมาณการมิเตอร์ ฿${taxiFareEstimate.minFare} - ฿${taxiFareEstimate.maxFare}`
                    : t('โหมดด่วน: บอกจุดหมายเมื่อขึ้นรถ · ชำระตามมิเตอร์มาตรฐาน'))
                : bookingMode === 'SCHEDULE' && scheduledAt
                ? 'คนขับจะจัดเตรียมมารับตามเวลานัดหมาย · ยกเลิกได้ตลอด'
                : t('ไม่ต้องระบุจุดหมายปลายทาง · ชำระตามอัตรามาตรฐาน')}
            </span>
            <span className="text-[#00e58b] font-semibold">
              •{' '}
              {pass ? passCoverText : tripPoints === 0
                ? (activeServicePricing?.promoFreeApplied
                    ? 'โปรโมชั่นฟรีค่าบริการระบบ 0 แต้ม'
                    : activeServicePricing?.appliedSchedulePhase
                      ? `ช่วง ${activeServicePricing.appliedSchedulePhase}: ฟรี 0 แต้ม`
                      : hasFreeRides
                        ? `ใช้สิทธิ์นั่งฟรี (เหลือ ${user?.freeRidesRemaining} ครั้ง)`
                        : 'ฟรีค่าบริการระบบ 0 แต้ม')
                : `ค่าบริการระบบ ${tripPoints} แต้ม (${
                    activeServicePricing?.chargeTrigger === 'ON_TRIP_COMPLETED'
                      ? 'หักเมื่อจบทริป'
                      : 'หักเมื่อคนขับรับงาน'
                  }${activeServicePricing?.cancelRefundRule === 'NO_DEDUCTION' ? ' • ยกเลิกไม่หักแต้ม' : ''})`}
            </span>
          </div>
        </div>
      </div>

      {/* 4. MODAL: SEARCHING OVERLAY */}
      {isSearching && !activeDriver && (
        <div className="absolute inset-0 z-50 bg-[#07131d]/90 backdrop-blur-xl flex flex-col items-center justify-center p-6 text-center text-white">
          <div className="relative mb-4">
            <div className={`w-20 h-20 border-4 ${
              selectedService === 'TAXI'
                ? 'border-amber-400/20 border-t-amber-400'
                : 'border-[#00e58b]/20 border-t-[#00e58b]'
            } rounded-full animate-spin`} />
            <div className="absolute inset-0 flex items-center justify-center text-2xl">
              {selectedService === 'TAXI' ? '🚕' : '🛵'}
            </div>
          </div>
          <h3 className="text-xl font-black mb-1 tracking-tight">
            {selectedService === 'TAXI' ? 'กำลังค้นหารถแท็กซี่ใกล้คุณ...' : t('กำลังหาพี่วิน...')}
          </h3>
          <p className="text-slate-300 text-xs max-w-xs">
            {selectedService === 'TAXI'
              ? 'กำลังส่งสัญญาณค้นหาแท็กซี่ที่ว่างในรัศมีรอบตัวคุณ'
              : <>{t('กำลังแจ้งเตือนคนขับในพื้นที่')} <strong className="text-[#00e58b]">{currentAddress}</strong></>}
          </p>
          <div className="mt-3 bg-white/5 border border-white/10 rounded-2xl px-4 py-2 text-xs text-slate-300 max-w-xs">
            {selectedService === 'TAXI' ? (
              taxiDestMode === 'SPECIFY' && selectedTaxiDest ? (
                <div className="space-y-0.5">
                  <div className="text-amber-300 font-bold">🎯 ปลายทาง: {selectedTaxiDest.name}</div>
                  {taxiFareEstimate && (
                    <div className="text-xs text-emerald-400 font-medium">
                      ระยะทาง ~{taxiFareEstimate.roadKm} กม. · มิเตอร์ประมาณ ฿{taxiFareEstimate.minFare} - ฿{taxiFareEstimate.maxFare}
                    </div>
                  )}
                </div>
              ) : (
                <div className="text-amber-200">{t('⚡ โหมดด่วน: ไม่ระบุจุดหมาย · คิดตามมิเตอร์มาตรฐาน')}</div>
              )
            ) : (
              t('ไม่ต้องระบุจุดหมาย · ชำระตามมิเตอร์มาตรฐาน')
            )}
          </div>
          <button
            onClick={cancelRide}
            className="mt-5 px-6 py-2 bg-red-500/10 hover:bg-red-500/20 text-red-400 border border-red-500/30 rounded-2xl text-xs font-bold transition-all active:scale-95"
          >
            {t('ยกเลิกการค้นหา')}
          </button>
        </div>
      )}

      {/* 5. MODAL: ACTIVE DRIVER MATCHED */}
      {activeDriver && (
        <div className="absolute bottom-4 left-3 right-3 z-50 bg-[#091b27]/95 backdrop-blur-xl border border-[#00e58b]/30 rounded-3xl p-4 shadow-2xl">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2.5">
              <div className="w-10 h-10 rounded-full bg-[#00d075]/20 text-[#00d075] flex items-center justify-center text-xl border border-[#00d075]/30">
                🛵
              </div>
              <div>
                <div className="text-xs text-[#00e58b] font-bold uppercase tracking-wider">
                  {t('คนขับกำลังมารับคุณ')}
                </div>
                <div className="text-base font-black text-white">{activeDriver.name}</div>
                <div className="text-xs text-slate-400 font-medium">{activeDriver.plate}</div>
              </div>
            </div>
            <div className="text-right">
              <div className="text-amber-400 text-xs font-bold">
                ⭐ {activeDriver.rating?.toFixed(1) || '5.0'}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 pt-2 border-t border-slate-700/50">
            {activeDriver.phone && (
              <a
                href={`tel:${activeDriver.phone}`}
                className="flex-1 bg-white/5 hover:bg-white/10 border border-white/10 py-2 rounded-xl text-xs font-bold text-center text-white flex items-center justify-center gap-1.5 transition-colors"
              >
                <Phone className="w-3.5 h-3.5 text-[#00e58b]" />
                {t('โทรหาคนขับ')}
              </a>
            )}
            <button
              onClick={cancelRide}
              className="px-4 py-2 bg-red-500/10 hover:bg-red-500/20 text-red-400 border border-red-500/30 rounded-xl text-xs font-bold transition-colors"
            >
              {t('ยกเลิก')}
            </button>
          </div>
        </div>
      )}

      {/* 6. MODAL: LOCALIZED PICKUP LOCATION PICKER */}
      {showPickupPickerModal && (
        <div className="absolute inset-0 z-50 bg-black/80 backdrop-blur-md flex items-end sm:items-center justify-center p-0 sm:p-4 animate-in fade-in">
          <div className="bg-[#091b27] border-t sm:border border-[#00e58b]/30 rounded-t-3xl sm:rounded-3xl p-5 w-full max-w-sm space-y-4 shadow-2xl relative max-h-[85vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-xl bg-[#00e58b]/10 text-[#00e58b] flex items-center justify-center">
                  <MapPin className="w-4 h-4" />
                </div>
                <div>
                  <h4 className="text-sm font-bold text-white">{t('เลือกจุดรับในพื้นที่ของคุณ')}</h4>
                  <p className="text-xs text-slate-400 truncate max-w-[200px]">{currentAddress}</p>
                </div>
              </div>
              <button
                onClick={() => setShowPickupPickerModal(false)}
                aria-label={t('ปิด')} className="w-7 h-7 rounded-full bg-slate-800 flex items-center justify-center text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              {/* Category: Roads & Soi */}
              <div>
                <span className="text-xs font-bold text-slate-400 uppercase tracking-wider block mb-1.5 flex items-center gap-1">
                  <Navigation className="w-3 h-3 text-[#00e58b]" />
                  {t('จุดริมถนน / ปากซอย')}
                </span>
                <div className="grid grid-cols-1 gap-1.5">
                  {[
                    detectedRoad ? `ปาก${detectedRoad}` : 'หน้าปากซอย',
                    detectedRoad ? `กลาง${detectedRoad}` : 'หัวมุมถนน',
                    detectedRoad ? `ริม${detectedRoad}` : 'จุดกลับรถ',
                  ].map((option, idx) => (
                    <button
                      key={idx}
                      onClick={() => {
                        setPickupNote(option);
                        setShowPickupPickerModal(false);
                      }}
                      className="text-left bg-slate-800/60 hover:bg-[#00e58b]/10 hover:border-[#00e58b]/40 border border-slate-700/50 p-2.5 rounded-xl text-slate-200 transition-colors flex items-center justify-between"
                    >
                      <span>{option}</span>
                      <ChevronRight className="w-3.5 h-3.5 text-slate-500" />
                    </button>
                  ))}
                </div>
              </div>

              {/* Category: Residential */}
              <div>
                <span className="text-xs font-bold text-slate-400 uppercase tracking-wider block mb-1.5 flex items-center gap-1">
                  <Building className="w-3 h-3 text-[#00e58b]" />
                  {t('ที่พักอาศัย / อาคาร')}
                </span>
                <div className="grid grid-cols-1 gap-1.5">
                  {['หน้าคอนโด', 'หน้าทางเข้าหมู่บ้าน', 'ป้อม รปภ. ประตูหลัก', 'ล็อบบี้ใต้อาคาร'].map(
                    (option, idx) => (
                      <button
                        key={idx}
                        onClick={() => {
                          setPickupNote(option);
                          setShowPickupPickerModal(false);
                        }}
                        className="text-left bg-slate-800/60 hover:bg-[#00e58b]/10 hover:border-[#00e58b]/40 border border-slate-700/50 p-2.5 rounded-xl text-slate-200 transition-colors flex items-center justify-between"
                      >
                        <span>{option}</span>
                        <ChevronRight className="w-3.5 h-3.5 text-slate-500" />
                      </button>
                    )
                  )}
                </div>
              </div>

              {/* Category: Landmarks / Convenience */}
              <div>
                <span className="text-xs font-bold text-slate-400 uppercase tracking-wider block mb-1.5 flex items-center gap-1">
                  <Store className="w-3 h-3 text-[#00e58b]" />
                  {t('ร้านสะดวกซื้อ / จุดนัดพบ')}
                </span>
                <div className="grid grid-cols-1 gap-1.5">
                  {[
                    'หน้าร้าน 7-Eleven',
                    'หน้าร้าน CJ MORE / ซูเปอร์มาร์เก็ต',
                    detectedArea ? `หน้า${detectedArea.replace('เทศบาลตำบล', '').replace('ตำบล', '')}` : 'หน้าตลาดใกล้เคียง',
                    'ป้ายรถเมล์ / ศาลารอรถ',
                  ].map((option, idx) => (
                    <button
                      key={idx}
                      onClick={() => {
                        setPickupNote(option);
                        setShowPickupPickerModal(false);
                      }}
                      className="text-left bg-slate-800/60 hover:bg-[#00e58b]/10 hover:border-[#00e58b]/40 border border-slate-700/50 p-2.5 rounded-xl text-slate-200 transition-colors flex items-center justify-between"
                    >
                      <span>{option}</span>
                      <ChevronRight className="w-3.5 h-3.5 text-slate-500" />
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <button
              onClick={() => setShowPickupPickerModal(false)}
              className="w-full bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold py-2.5 rounded-xl text-xs mt-2"
            >
              {t('ปิดหน้าต่าง')}
            </button>
          </div>
        </div>
      )}

      {/* 7. MODAL: SAFETY GUARANTEE */}
      {showSafetyModal && (
        <div className="absolute inset-0 z-50 bg-black/75 backdrop-blur-md flex items-center justify-center p-5">
          <div className="bg-[#091b27] border border-[#00e58b]/30 rounded-3xl p-5 max-w-sm w-full space-y-3.5 shadow-2xl relative">
            <button
              onClick={() => setShowSafetyModal(false)}
              aria-label={t('ปิด')} className="absolute top-4 right-4 w-7 h-7 rounded-full bg-slate-800 flex items-center justify-center text-slate-400 hover:text-white"
            >
              <X className="w-3.5 h-3.5" />
            </button>

            <div className="flex items-center gap-2.5">
              <div className="w-10 h-10 rounded-2xl bg-[#00e58b]/10 text-[#00e58b] flex items-center justify-center">
                <ShieldCheck className="w-6 h-6" />
              </div>
              <div>
                <h4 className="text-base font-black text-white">{t('มาตรฐานความปลอดภัย')}</h4>
                <p className="text-xs text-slate-400">GoZipp Safety Guarantee</p>
              </div>
            </div>

            <div className="space-y-2 text-xs text-slate-300">
              <div className="flex items-start gap-2">
                <CheckCircle2 className="w-3.5 h-3.5 text-[#00e58b] shrink-0 mt-0.5" />
                <span>{t('คนขับทุกคนมีใบขับขี่สาธารณะและตรวจสอบประวัติ')}</span>
              </div>
              <div className="flex items-start gap-2">
                <CheckCircle2 className="w-3.5 h-3.5 text-[#00e58b] shrink-0 mt-0.5" />
                <span>{t('ติดตามตำแหน่ง GPS Real-time ตลอดการเดินทาง')}</span>
              </div>
              <div className="flex items-start gap-2">
                <CheckCircle2 className="w-3.5 h-3.5 text-[#00e58b] shrink-0 mt-0.5" />
                <span>{t('มีระบบ SOS และศูนย์ช่วยเหลือฉุกเฉินในแอป')}</span>
              </div>
            </div>

            <button
              onClick={() => setShowSafetyModal(false)}
              className="w-full bg-[#00e58b] text-[#041a12] font-black py-2.5 rounded-xl text-xs mt-3 hover:brightness-105"
            >
              {t('รับทราบ')}
            </button>
          </div>
        </div>
      )}

      {/* 8. MODAL: INSUFFICIENT POINTS & EMERGENCY USE */}
      {showInsufficientPointsModal && (
        <div className="absolute inset-0 z-50 bg-black/85 backdrop-blur-md flex items-end sm:items-center justify-center p-0 sm:p-4 animate-in fade-in">
          <div className="bg-[#091b27] border-t sm:border border-amber-500/40 rounded-t-3xl sm:rounded-3xl p-5 w-full max-w-sm space-y-4 shadow-2xl relative max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-2xl bg-amber-500/10 text-amber-400 flex items-center justify-center border border-amber-500/30">
                  <AlertTriangle className="w-5 h-5 text-amber-400 animate-pulse" />
                </div>
                <div>
                  <h4 className="text-sm font-black text-white">{t('แต้มไม่เพียงพอต่อการใช้งาน')}</h4>
                  <p className="text-xs text-slate-400">{t('เปรียบเทียบค่าบริการและแต้มคงเหลือ')}</p>
                </div>
              </div>
              <button
                onClick={() => setShowInsufficientPointsModal(false)}
                aria-label={t('ปิด')} className="w-7 h-7 rounded-full bg-slate-800 flex items-center justify-center text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Comparison Details Card */}
            <div className="bg-slate-900/80 rounded-2xl p-3.5 border border-slate-800 space-y-2 text-xs">
              <div className="flex items-center justify-between text-slate-300">
                <span>{t('ค่าบริการเที่ยวนี้:')}</span>
                <span className="font-extrabold text-[#00e58b]">{tripPoints} แต้ม ({tripPoints} บาท)</span>
              </div>
              <div className="flex items-center justify-between text-slate-300">
                <span>{t('แต้มคงเหลือของคุณ:')}</span>
                <span
                  className={`font-extrabold ${
                    (user?.pointsBalance ?? 0) < 0 ? 'text-rose-400' : 'text-slate-200'
                  }`}
                >
                  {user?.pointsBalance ?? 0} แต้ม
                </span>
              </div>
              <div className="border-t border-slate-800/80 pt-2 flex items-center justify-between text-rose-400 font-bold">
                <span>{t('แต้มที่ยังขาด:')}</span>
                <span className="text-sm">{tripPoints - (user?.pointsBalance ?? 0)} แต้ม</span>
              </div>
            </div>

            {/* Overdraft debt notice if already negative */}
            {(user?.pointsBalance ?? 0) < 0 && (
              <div className="bg-rose-950/40 border border-rose-500/30 rounded-xl p-2.5 text-xs text-rose-300 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold">มียอดค้างชำระฉุกเฉินเดิม: {user?.pointsBalance} แต้ม</p>
                  <p className="text-xs text-rose-400/80 mt-0.5">
                    {t('เมื่อเติมเงิน ระบบจะนำไป Balance หักลบยอดหนี้เดิมโดยอัตโนมัติ')}
                  </p>
                </div>
              </div>
            )}

            {/* Primary Action: Top Up Now */}
            <div className="space-y-2 pt-1">
              <button
                onClick={() => {
                  setShowInsufficientPointsModal(false);
                  setShowQuickTopupModal(true);
                }}
                className="w-full py-3 px-4 rounded-xl font-black text-xs text-[#041a12] bg-gradient-to-r from-[#00f293] to-[#00b865] hover:brightness-105 active:scale-[0.98] transition-all flex items-center justify-center gap-2 shadow-lg shadow-[#00e58b]/20"
              >
                <Plus className="w-4 h-4 stroke-[3]" />
                <span>{t('เติมแต้มทันที (PromptPay)')}</span>
              </button>

              {/* Secondary Action: Emergency Ride Overdraft */}
              {(user?.pointsBalance ?? 0) >= -emergencyLimit ? (
                <div className="bg-amber-950/30 border border-amber-500/30 rounded-xl p-3 space-y-2 text-left">
                  <div className="flex items-center gap-1.5 text-amber-400 font-bold text-xs">
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>{t('จำเป็นเร่งด่วน? ใช้สิทธิ์เดินทางฉุกเฉินได้')}</span>
                  </div>
                  <p className="text-xs text-slate-300 leading-relaxed">
                    ระบบจะอนุญาตให้คุณเดินทางได้ทันที โดยจะบันทึกเป็น{' '}
                    <span className="text-amber-300 font-bold">
                      แต้มติดลบ ({(user?.pointsBalance ?? 0) - tripPoints} แต้ม / {Math.abs((user?.pointsBalance ?? 0) - tripPoints)} บาท)
                    </span>{' '}
                    ไว้ในบัญชี และจะนำไป Balance หักลบอัตโนมัติเมื่อคุณเติมแต้มครั้งถัดไป
                  </p>
                  <button
                    onClick={handleEmergencyCall}
                    disabled={isLoading}
                    className="w-full py-2.5 px-3 bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/50 text-amber-300 font-black rounded-lg text-xs transition-colors flex items-center justify-center gap-1.5 active:scale-[0.98]"
                  >
                    <span>{t('🚨 กดยืนยันใช้งานฉุกเฉิน (ยอมรับแต้มติดลบ)')}</span>
                  </button>
                </div>
              ) : (
                <div className="bg-rose-950/50 border border-rose-500/40 rounded-xl p-3 text-xs text-rose-300 text-center">
                  ⚠️ คุณมียอดติดลบสะสมเกินวงเงินฉุกเฉิน (-{emergencyLimit} แต้ม / {emergencyLimit} บาท) กรุณาเติมแต้มก่อนใช้งานต่อ
                </div>
              )}

              <button
                onClick={() => setShowInsufficientPointsModal(false)}
                className="w-full py-2 text-slate-400 hover:text-white font-medium text-xs transition-colors"
              >
                {t('ยกเลิก')}
              </button>
            </div>
          </div>
        </div>
      )}

      {showPassModal && <PassModal initialPackageId={pickedPassId} onClose={() => { setShowPassModal(false); setPickedPassId(null); }} />}

      {/* 9. MODAL: QUICK TOP-UP (PROMPTPAY & AUTO BALANCE) */}
      {showQuickTopupModal && (
        <div className="absolute inset-0 z-50 bg-black/85 backdrop-blur-md flex items-end sm:items-center justify-center p-0 sm:p-4 animate-in fade-in">
          <div className="bg-[#091b27] border-t sm:border border-[#00e58b]/40 rounded-t-3xl sm:rounded-3xl p-5 w-full max-w-sm space-y-4 shadow-2xl relative max-h-[90vh] overflow-y-auto">
            {quickTopupStep === 'INPUT' ? (
              <>
                <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                  <div className="flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded-2xl bg-[#00e58b]/10 text-[#00e58b] flex items-center justify-center border border-[#00e58b]/30">
                      <CreditCard className="w-5 h-5" />
                    </div>
                    <div>
                      <h4 className="text-sm font-black text-white">{t('เติมแต้มกระเป๋าเงิน GoZipp')}</h4>
                      <p className="text-xs text-slate-400">{t('ชำระผ่าน PromptPay QR อัตโนมัติ')}</p>
                    </div>
                  </div>
                  <button
                    onClick={handleCloseQuickTopup}
                    aria-label={t('ปิด')} className="w-7 h-7 rounded-full bg-slate-800 flex items-center justify-center text-slate-400 hover:text-white"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {/* Current Balance & Deficit Notice */}
                <div className="bg-slate-900/90 rounded-2xl p-3.5 border border-slate-800 text-xs flex items-center justify-between">
                  <div>
                    <span className="text-slate-400 block text-xs">{t('แต้มคงเหลือปัจจุบัน')}</span>
                    <span
                      className={`text-base font-black ${
                        (user?.pointsBalance ?? 0) < 0 ? 'text-rose-400' : 'text-[#00e58b]'
                      }`}
                    >
                      {(user?.pointsBalance ?? 0).toLocaleString()} แต้ม
                    </span>
                  </div>
                  {(user?.pointsBalance ?? 0) < 0 ? (
                    <div className="text-right">
                      <span className="text-rose-400 bg-rose-950/70 border border-rose-500/40 px-2 py-0.5 rounded-full text-xs font-bold">
                        {t('มียอดค้างชำระฉุกเฉิน')}
                      </span>
                    </div>
                  ) : (user?.pointsBalance ?? 0) > 0 ? (
                    <div className="text-right">
                      <span className="text-[#00e58b] bg-[#00e58b]/10 border border-[#00e58b]/30 px-2.5 py-1 rounded-full text-xs font-bold inline-flex items-center gap-1">
                        🎁 มีแต้มพร้อมใช้ {Math.floor((user?.pointsBalance ?? 0) / (tripPoints || 2))} เที่ยว
                      </span>
                    </div>
                  ) : null}
                </div>

                {/* Amount Selection Grid */}
                <div>
                  <span className="text-xs font-bold text-slate-300 block mb-2">
                    {t('เลือกแพ็กเกจ')}
                  </span>
                  <div className="grid grid-cols-3 gap-2">
                    {topupPackages.map((pkg) => (
                      <button
                        key={pkg.id}
                        onClick={() => selectTopupPackage(pkg.id)}
                        className={`p-2.5 rounded-2xl border text-center transition-all ${
                          selectedTopupPackage?.id === pkg.id
                            ? 'border-[#00e58b] bg-[#00e58b]/15 text-white shadow-lg shadow-[#00e58b]/20 scale-[1.02]'
                            : 'border-slate-800 bg-slate-900/60 text-slate-300 hover:border-slate-700'
                        }`}
                      >
                        <div className="text-sm font-black">{pkg.amountBaht} ฿</div>
                        <div className="text-xs text-slate-400 mt-0.5">+{pkg.points + pkg.bonusPoints} แต้ม</div>
                      </button>
                    ))}
                    {topupPackagesFailed && (
                      <button onClick={reloadTopupPackages} className="col-span-3 py-3 text-xs font-bold text-rose-400">
                        {t('โหลดแพ็กเกจไม่สำเร็จ แตะเพื่อลองใหม่')}
                      </button>
                    )}
                  </div>
                </div>

                {/* Balance Projection Explainer */}
                {(user?.pointsBalance ?? 0) < 0 && selectedTopupPackage && (
                  <div className="bg-[#00e58b]/10 border border-[#00e58b]/30 rounded-xl p-2.5 text-xs text-emerald-300">
                    <span className="font-bold">{t('ระบบจะ Balance หักล้างยอดหนี้อัตโนมัติ:')}</span>
                    <div className="mt-1 text-xs text-slate-300">
                      ยอดติดลบ {user?.pointsBalance} + เติม {effectiveTopupPoints} = แต้มคงเหลือสุทธิ{' '}
                      <span className="text-[#00e58b] font-bold">
                        {(user?.pointsBalance ?? 0) + effectiveTopupPoints} แต้ม
                      </span>
                    </div>
                  </div>
                )}

                {/* Next CTA: Generate PromptPay QR */}
                <div className="space-y-2 pt-1">
                  <button
                    onClick={handleGenerateQuickQr}
                    disabled={!selectedTopupPackage || isTopupLoading}
                    className="w-full py-3.5 px-4 rounded-xl font-black text-xs text-[#041a12] bg-gradient-to-r from-[#00f293] to-[#00b865] hover:brightness-105 active:scale-[0.98] transition-all disabled:opacity-50 flex items-center justify-center gap-2 shadow-lg shadow-[#00e58b]/20"
                  >
                    {isTopupLoading ? (
                      <div className="w-4 h-4 border-2 border-[#041a12]/30 border-t-[#041a12] rounded-full animate-spin" />
                    ) : (
                      <>
                        <QrCode className="w-4 h-4" />
                        <span>สร้าง QR Code พร้อมเพย์ ({effectiveTopupAmount || 0} ฿)</span>
                      </>
                    )}
                  </button>

                  <button
                    onClick={handleCloseQuickTopup}
                    className="w-full py-2 text-slate-400 hover:text-white font-medium text-xs transition-colors"
                  >
                    {t('ปิดหน้าต่าง')}
                  </button>
                </div>
              </>
            ) : (
              /* Step 2: PromptPay QR Display & Save for Mobile Banking */
              <div className="flex flex-col items-center text-center animate-in fade-in duration-200 space-y-3">
                <div className="flex items-center justify-between w-full">
                  <button
                    onClick={() => setQuickTopupStep('INPUT')}
                    className="flex items-center gap-1 text-slate-400 hover:text-white text-xs font-bold transition-colors"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>{t('เปลี่ยนจำนวนเงิน')}</span>
                  </button>
                  <button
                    onClick={handleCloseQuickTopup}
                    aria-label={t('ปิด')} className="w-7 h-7 rounded-full bg-slate-800 flex items-center justify-center text-slate-400 hover:text-white"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {/* Thai QR / PromptPay Card Header */}
                <div className="w-full bg-[#003B70] text-white rounded-t-2xl py-2 px-3.5 flex items-center justify-between shadow-sm">
                  <div className="flex items-center gap-2">
                    <div className="bg-white text-[#003B70] font-black text-xs px-1.5 py-0.5 rounded leading-none">
                      THAI QR
                    </div>
                    <span className="text-xs font-black tracking-wide">{t('พร้อมเพย์ (PromptPay)')}</span>
                  </div>
                  <span className="text-xs text-blue-200 font-medium">{t('สแกนได้ทุกธนาคาร')}</span>
                </div>

                {/* QR Code Container */}
                <div className="bg-white border-2 border-[#003B70] border-t-0 rounded-b-2xl p-4 w-full flex flex-col items-center shadow-md -mt-3">
                  <div className="bg-white p-2 rounded-xl border border-slate-200 shadow-inner inline-block">
                    <img
                      src={quickPaymentData?.qrImageUrl}
                      alt="PromptPay QR Code"
                      className="w-44 h-44 sm:w-48 sm:h-48 object-contain"
                    />
                  </div>

                  <div className="mt-2.5 text-center">
                    <div className="text-xs text-slate-500 font-medium">{t('จำนวนเงินที่ต้องชำระ')}</div>
                    <div className="text-2xl font-black text-slate-900 tracking-tight">
                      {quickPaymentData?.amount.toFixed(2)} <span className="text-sm font-bold text-slate-600">{t('บาท')}</span>
                    </div>
                    <div className="text-xs text-emerald-600 font-bold mt-0.5">
                      ได้รับ +{quickPaymentData?.points} แต้มเมื่อยืนยันการโอนแล้ว
                    </div>
                  </div>
                </div>

                {/* Mobile Banking Instructions */}
                <div className="bg-blue-950/40 border border-blue-500/30 rounded-xl p-2.5 text-xs text-blue-200 text-left w-full flex items-start gap-2">
                  <Smartphone className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
                  <div>
                    <strong className="text-white">{t('วิธีสแกนด้วยโมบายแบงค์กิ้ง:')}</strong>
                    <div className="text-xs text-blue-300 mt-0.5 leading-relaxed">
                      {t('กดปุ่ม')} <strong>{t('"บันทึกภาพ QR Code"')}</strong> {t('แล้วเปิดแอปธนาคาร (K PLUS, SCB EASY, Krungthai NEXT ฯลฯ) กด')} <strong>{t('"สแกน"')}</strong> {t('แล้วเลือกภาพจากอัลบั้ม')}
                    </div>
                  </div>
                </div>

                {/* Action Buttons */}
                <div className="w-full space-y-2 pt-1">
                  <button
                    onClick={handleSaveQuickQrImage}
                    disabled={isSavingQrImage}
                    className="w-full py-3 px-4 rounded-xl font-bold text-xs text-slate-200 bg-slate-800 hover:bg-slate-700 border border-slate-600 transition-colors flex items-center justify-center gap-2 active:scale-98"
                  >
                    <Download className="w-4 h-4 text-[#00e58b]" />
                    <span>{isSavingQrImage ? 'กำลังดาวน์โหลด...' : t('📥 บันทึกภาพ QR Code (ลงเครื่อง)')}</span>
                  </button>

                  <button
                    onClick={handleConfirmQuickPaid}
                    disabled={isTopupLoading}
                    className="w-full py-3.5 px-4 rounded-xl font-black text-xs text-[#041a12] bg-gradient-to-r from-[#00f293] to-[#00b865] hover:brightness-105 active:scale-98 transition-all shadow-lg shadow-[#00e58b]/20 flex items-center justify-center gap-2"
                  >
                    {isTopupLoading ? (
                      <div className="w-4 h-4 border-2 border-[#041a12]/30 border-t-[#041a12] rounded-full animate-spin" />
                    ) : (
                      <>
                        <CheckCircle2 className="w-4 h-4" />
                        <span>{t('ฉันโอนเงินเรียบร้อยแล้ว')}</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* 10. SCREEN: ADVANCE RIDE APPOINTMENT (นัดหมายเวลาวินล่วงหน้า) */}
      {showScheduleModal && (
        <SchedulePicker
          scheduledAt={bookingMode === 'SCHEDULE' ? scheduledAt : null}
          onConfirm={handleSelectScheduleDate}
          onClear={handleClearSchedule}
          onClose={() => setShowScheduleModal(false)}
        />
      )}

      {/* 11. SCREEN: REGULAR / FAVORITE DRIVER PICKER (เลือกวินขาประจำ) */}
      {showDriverPickerModal && (
        <DriverPicker
          selected={preferredDriver}
          favorites={favoriteDrivers}
          suggested={suggestedDrivers}
          onSelect={(d) => {
            saveFavoriteDriver(d);
            setPreferredDriver(d);
            setShowDriverPickerModal(false);
            setToastMessage(`⭐ เลือกพี่วิน "${d.nickname || d.name}" เป็นวินประจำแล้ว!`);
          }}
          onRemove={removeFavoriteDriver}
          onUseQueue={() => {
            setPreferredDriver(null);
            setShowDriverPickerModal(false);
            setToastMessage('🛵 ใช้วินทั่วไปตามคิวมาตรฐาน');
          }}
          onClose={() => setShowDriverPickerModal(false)}
        />
      )}

      {/* 12. OVERLAY: ACTIVE SCHEDULED TRIP CONFIRMATION */}
      {rideStatus === 'SCHEDULED' && (
        <div className="absolute inset-0 z-50 bg-[#07131d]/90 backdrop-blur-xl flex flex-col items-center justify-center p-6 text-center text-white">
          <div className="w-16 h-16 rounded-full bg-emerald-500/20 border-2 border-emerald-400 text-emerald-400 flex items-center justify-center text-3xl mb-4 shadow-xl shadow-emerald-900/30 animate-bounce">
            ⏱️
          </div>
          <h3 className="text-xl font-black mb-1 tracking-tight">{t('นัดหมายเวลาล่วงหน้าสำเร็จ!')}</h3>
          <p className="text-slate-300 text-xs max-w-xs mb-4">
            {t('ระบบบันทึกเวลาและการเดินทางของคุณเรียบร้อยแล้ว คนขับจะเตรียมมารับตามเวลาที่กำหนด')}
          </p>

          <div className="bg-[#091b27] border border-emerald-500/40 rounded-2xl p-4 text-xs text-left w-full max-w-xs space-y-2.5 shadow-2xl">
            <div className="flex items-center justify-between pb-2 border-b border-slate-800">
              <span className="text-slate-400 text-xs">{t('สถานะ:')}</span>
              <span className="text-emerald-400 font-bold bg-emerald-950/80 px-2 py-0.5 rounded-full border border-emerald-500/40 text-xs">
                {t('⏱️ นัดหมายล่วงหน้า (SCHEDULED)')}
              </span>
            </div>
            {scheduledDisplay && (
              <div className="flex items-center justify-between">
                <span className="text-slate-400 text-xs">{t('เวลานัดหมาย:')}</span>
                <span className="font-extrabold text-white text-xs">{scheduledDisplay}</span>
              </div>
            )}
            <div className="flex items-center justify-between">
              <span className="text-slate-400 text-xs">{t('จุดรับ:')}</span>
              <span className="font-medium text-slate-200 text-xs truncate max-w-[170px]">{currentAddress}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-400 text-xs">{t('คนขับ:')}</span>
              <span className="font-bold text-amber-300 text-xs">
                {preferredDriver ? `${preferredDriver.name} (${preferredDriver.plate})` : t('ระบบคิวมาตรฐาน')}
              </span>
            </div>
            <div className="flex items-center justify-between pt-1 border-t border-slate-800">
              <span className="text-slate-400 text-xs">{t('ค่าบริการ:')}</span>
              <span className="font-extrabold text-[#00e58b]">{pass ? 'GOZIPP Pass' : `${tripPoints} แต้ม (${tripPoints} บาท)`}</span>
            </div>
          </div>

          <div className="flex items-center gap-2 mt-5 w-full max-w-xs">
            <button
              onClick={cancelRide}
              className="flex-1 px-4 py-2.5 bg-red-500/10 hover:bg-red-500/20 text-red-400 border border-red-500/30 rounded-2xl text-xs font-bold transition-all active:scale-95"
            >
              {t('ยกเลิกนัดหมาย')}
            </button>
            <button
              onClick={() => {
                // Keep the active scheduled booking recorded
                useRideStore.getState().setIsSearching(false);
                setToastMessage('✅ นัดหมายเวลาล่วงหน้าไว้เรียบร้อยแล้ว');
              }}
              className="flex-1 px-4 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-2xl text-xs font-bold transition-all active:scale-95 shadow-lg shadow-emerald-900/40"
            >
              {t('รับทราบ')}
            </button>
          </div>
        </div>
      )}

    </div>
  );
}
