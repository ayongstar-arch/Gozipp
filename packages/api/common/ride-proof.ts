import { haversineMeters, RoutePoint } from '../route-deviation.service';

/**
 * Decides from the driver's live GPS whether a trip was really driven, so a trip that is accepted
 * and closed on the spot earns no referral reward. Times are server times, never the phone's.
 */
export interface RideProof {
  /** Last time (ms) the driver was seen at the pickup point. */
  pickupAt: number;
  verified: boolean;
}

export const PICKUP_RADIUS_M = 300;
/** Shorter rides are never proof: GPS drift alone could cover them. */
export const MIN_RIDE_M = 500;
const MAX_SPEED_MPS = 150 / 3.6;
const RIDING = ['DRIVER_ARRIVED', 'IN_PROGRESS'];

export interface ProofTrip {
  status: string;
  pickup: RoutePoint;
  destination: RoutePoint;
}

/**
 * Verified once the driver was at the pickup and then, after arrival was reported, got at least half
 * way in straight-line distance (minimum 500 m) at a possible speed. Two pings are enough, because
 * phones stop sending GPS while the screen is off.
 */
export function stepRideProof(prev: RideProof, trip: ProofTrip, point: RoutePoint, nowMs: number): RideProof {
  if (prev.verified) return prev;
  const fromPickup = haversineMeters(trip.pickup, point);
  if (!Number.isFinite(fromPickup)) return prev;
  if (fromPickup <= PICKUP_RADIUS_M) return { pickupAt: nowMs, verified: false };
  if (!prev.pickupAt || !RIDING.includes(trip.status)) return prev;
  const needed = Math.max(MIN_RIDE_M, haversineMeters(trip.pickup, trip.destination) / 2);
  const seconds = (nowMs - prev.pickupAt) / 1000;
  const possible = fromPickup - PICKUP_RADIUS_M <= seconds * MAX_SPEED_MPS;
  // NaN (missing destination) compares false, so it never verifies.
  return fromPickup >= needed && possible ? { ...prev, verified: true } : prev;
}
