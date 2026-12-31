import { create } from 'zustand';
import { Location } from '@/types';

interface Driver {
  id: string;
  name: string;
  plate: string;
  province?: string;
  brand?: string;
  model?: string;
  color?: string;
  vehicleCategory?: 'MOTORCYCLE' | 'PUBLIC_TAXI' | 'PRIVATE_CAR_FOR_HIRE';
  serviceType?: 'MOTO' | 'TAXI';
  profilePicUrl?: string;
  phone: string;
  /** Missing until a passenger has rated this driver. */
  rating?: number;
  vestNumber?: string | null;
  /** GOZIPP staff approved this driver. */
  approved?: boolean;
}

interface RideEstimate {
  tripId: string;
  fare: number;
  distance: string;
  eta: string;
  creditsUsed?: number;
  pointsChargeStatus?: string;
  pricingSnapshot?: {
    policyScope?: string;
    versionNo?: number;
    baseFeePoints?: number;
    netFeePoints?: number;
    promoFreeApplied?: boolean;
    chargeTrigger?: string;
    cancelRefundRule?: string;
    appliedSchedulePhase?: string | null;
    appliedReason?: string;
  };
}

interface DriverLocation {
  lat: number;
  lng: number;
  heading?: number;
}

/** The confirmed pickup, the only place the driver is guided to. */
export interface RidePickup {
  lat: number;
  lng: number;
  address?: string | null;
  note?: string | null;
  /** How many times it was moved after the driver accepted. */
  revision: number;
  original?: { lat: number; lng: number };
  /** The driver confirmed seeing the latest change. */
  acked?: boolean;
}

export interface OffRouteAlert {
  active: boolean;
  distanceM?: number;
  thresholdM?: number;
  at?: string;
}

interface RideState {
  isSearching: boolean;
  activeDriver: Driver | null;
  stationId: string;
  myLocation: Location | null;
  currentTripId: string | null;
  rideStatus: string | null;
  estimate: RideEstimate | null;
  driverLocation: DriverLocation | null;
  offRouteAlert: OffRouteAlert | null;
  pickup: RidePickup | null;
  /** Said to the driver before getting on; known only while the driver waits at the pickup. */
  boardingCode: string | null;

  setIsSearching: (isSearching: boolean) => void;
  setActiveDriver: (driver: Driver | null) => void;
  setStationId: (id: string) => void;
  setMyLocation: (loc: Location | null) => void;
  setCurrentTripId: (id: string | null) => void;
  setRideStatus: (status: string | null) => void;
  setEstimate: (estimate: RideEstimate | null) => void;
  setDriverLocation: (location: DriverLocation | null) => void;
  setOffRouteAlert: (alert: OffRouteAlert | null) => void;
  setPickup: (pickup: RidePickup | null) => void;
  setBoardingCode: (code: string | null) => void;
  resetRide: () => void;
}

export const useRideStore = create<RideState>((set) => ({
  isSearching: false,
  activeDriver: null,
  stationId: '',
  myLocation: null,
  currentTripId: null,
  rideStatus: null,
  estimate: null,
  driverLocation: null,
  offRouteAlert: null,
  pickup: null,
  boardingCode: null,

  setIsSearching: (isSearching) => set({ isSearching }),
  setActiveDriver: (activeDriver) => set({ activeDriver }),
  setStationId: (stationId) => set({ stationId }),
  setMyLocation: (myLocation) => set({ myLocation }),
  setCurrentTripId: (currentTripId) => set({ currentTripId }),
  setRideStatus: (rideStatus) => set({ rideStatus }),
  setEstimate: (estimate) => set({ estimate }),
  setDriverLocation: (driverLocation) => set({ driverLocation }),
  setOffRouteAlert: (offRouteAlert) => set({ offRouteAlert }),
  setPickup: (pickup) => set({ pickup }),
  setBoardingCode: (boardingCode) => set({ boardingCode }),
  resetRide: () =>
    set({
      isSearching: false,
      activeDriver: null,
      currentTripId: null,
      rideStatus: null,
      estimate: null,
      driverLocation: null,
      offRouteAlert: null,
      pickup: null,
      boardingCode: null,
    }),
}));
