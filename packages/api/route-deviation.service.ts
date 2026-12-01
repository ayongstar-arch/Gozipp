import { Injectable, Logger, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import Redis from 'ioredis';

export interface RoutePoint {
  lat: number;
  lng: number;
}

export interface OffRouteConfig {
  /** Minimum corridor width in metres (short trips). */
  baseMeters: number;
  /** Hard cap for the adaptive corridor (long trips). */
  maxMeters: number;
  /** Consecutive pings outside the corridor before alerting. */
  minConsecutive: number;
  /** Seconds outside the corridor before alerting. */
  minSeconds: number;
  /** Minimum gap between repeated OFF_ROUTE alerts. */
  cooldownSec: number;
}

export interface DeviationSample {
  distanceM: number;
  thresholdM: number;
  progress: number;
  eligible: boolean;
  deviating: boolean;
}

export interface DeviationState {
  count: number;
  firstAt: number;
  alerted: boolean;
  alertedAt: number;
}

export type DeviationEvent = 'OFF_ROUTE' | 'BACK_ON_ROUTE' | null;

export interface RouteDeviationResult {
  event: DeviationEvent;
  distanceM: number;
  thresholdM: number;
  progress: number;
}

const EARTH_RADIUS_M = 6_371_000;
const STATE_TTL_SEC = 2 * 60 * 60;
const toRad = (deg: number) => (deg * Math.PI) / 180;

export const EMPTY_DEVIATION_STATE: DeviationState = {
  count: 0,
  firstAt: 0,
  alerted: false,
  alertedAt: 0,
};

/** Great-circle distance in metres. */
export function haversineMeters(a: RoutePoint, b: RoutePoint): number {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Perpendicular distance (metres) from `point` to the pickup→destination
 * segment, with the closest point clamped to the segment. Good enough for a
 * city-scale corridor check and free of external routing APIs.
 */
export function projectOnSegment(
  point: RoutePoint,
  start: RoutePoint,
  end: RoutePoint,
): { distanceM: number; progress: number } {
  const latRef = toRad((start.lat + end.lat) / 2);
  const mx = (lng: number) => toRad(lng) * EARTH_RADIUS_M * Math.cos(latRef);
  const my = (lat: number) => toRad(lat) * EARTH_RADIUS_M;

  const ax = mx(start.lng);
  const ay = my(start.lat);
  const bx = mx(end.lng);
  const by = my(end.lat);
  const px = mx(point.lng);
  const py = my(point.lat);

  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const rawT = len2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / len2;
  const t = Math.max(0, Math.min(1, rawT));
  const cx = ax + t * dx;
  const cy = ay + t * dy;

  return { distanceM: Math.hypot(px - cx, py - cy), progress: t };
}

export function resolveConfig(env: NodeJS.ProcessEnv = process.env): OffRouteConfig {
  const num = (key: string, fallback: number, min: number, max: number) => {
    const value = Number(env[key]);
    return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
  };
  const baseMeters = num('OFF_ROUTE_BASE_METERS', 700, 100, 5000);
  return {
    baseMeters,
    // Long trips need a wider corridor: 10% of trip length, capped.
    maxMeters: Math.max(baseMeters, num('OFF_ROUTE_MAX_METERS', 2500, 500, 10_000)),
    minConsecutive: Math.round(num('OFF_ROUTE_MIN_PINGS', 3, 1, 20)),
    minSeconds: num('OFF_ROUTE_MIN_SECONDS', 15, 0, 300),
    cooldownSec: num('OFF_ROUTE_COOLDOWN_SEC', 120, 30, 3600),
  };
}

/**
 * Corridor check. The corridor widens with trip length so a 20 km ride across
 * a curved road does not produce false alarms, while short rides stay tight.
 * Points near the very start/end are ignored (pickup and arrival manoeuvres).
 */
export function computeDeviation(
  point: RoutePoint,
  pickup: RoutePoint,
  destination: RoutePoint,
  config: OffRouteConfig,
): DeviationSample {
  const tripM = haversineMeters(pickup, destination);
  const thresholdM = Math.min(
    config.maxMeters,
    Math.max(config.baseMeters, tripM * 0.1),
  );
  const { distanceM, progress } = projectOnSegment(point, pickup, destination);
  const eligible = tripM >= 300 && progress >= 0.02 && progress <= 0.98;
  return {
    distanceM,
    thresholdM,
    progress,
    eligible,
    deviating: eligible && distanceM > thresholdM,
  };
}

/**
 * State machine for sustained deviation. Requires `minConsecutive` pings over
 * at least `minSeconds` before raising OFF_ROUTE, and emits BACK_ON_ROUTE once
 * when the driver returns to the corridor.
 */
export function stepDeviation(
  prev: DeviationState,
  sample: DeviationSample,
  nowMs: number,
  config: OffRouteConfig,
): { state: DeviationState; event: DeviationEvent } {
  if (!sample.deviating) {
    return {
      state: { ...EMPTY_DEVIATION_STATE },
      event: prev.alerted ? 'BACK_ON_ROUTE' : null,
    };
  }

  const count = prev.count + 1;
  const firstAt = prev.firstAt || nowMs;
  const sustained =
    count >= config.minConsecutive &&
    nowMs - firstAt >= config.minSeconds * 1000;
  const cooldownOk =
    !prev.alertedAt || nowMs - prev.alertedAt >= config.cooldownSec * 1000;

  if (sustained && cooldownOk) {
    return {
      state: { count, firstAt, alerted: true, alertedAt: nowMs },
      event: 'OFF_ROUTE',
    };
  }

  return {
    state: { count, firstAt, alerted: prev.alerted, alertedAt: prev.alertedAt },
    event: null,
  };
}

interface ActiveTripLike {
  id: string;
  status: string;
  passengerId?: string;
  pickup?: { lat: number; lng: number };
  destination?: { lat: number; lng: number };
}

function isFinitePoint(point?: { lat: number; lng: number } | null): point is RoutePoint {
  return (
    !!point &&
    Number.isFinite(Number(point.lat)) &&
    Number.isFinite(Number(point.lng))
  );
}

@Injectable()
export class RouteDeviationService {
  private readonly logger = new Logger(RouteDeviationService.name);
  private readonly redis = new Redis(
    process.env.REDIS_URL || 'redis://localhost:6379',
  );
  private readonly config = resolveConfig();

  constructor(@Optional() private readonly dataSource?: DataSource) {}

  private stateKey(tripId: string) {
    return `route:deviation:${tripId}`;
  }

  private async readState(tripId: string): Promise<DeviationState> {
    const raw = await this.redis.hgetall(this.stateKey(tripId));
    if (!raw || !raw.count) return { ...EMPTY_DEVIATION_STATE };
    return {
      count: Number(raw.count) || 0,
      firstAt: Number(raw.firstAt) || 0,
      alerted: raw.alerted === '1',
      alertedAt: Number(raw.alertedAt) || 0,
    };
  }

  private async writeState(tripId: string, state: DeviationState) {
    await this.redis
      .multi()
      .hset(this.stateKey(tripId), {
        count: String(state.count),
        firstAt: String(state.firstAt),
        alerted: state.alerted ? '1' : '0',
        alertedAt: String(state.alertedAt),
      })
      .expire(this.stateKey(tripId), STATE_TTL_SEC)
      .exec();
  }

  private async recordEvent(
    tripId: string,
    driverId: string,
    event: Exclude<DeviationEvent, null>,
    sample: DeviationSample,
    lat: number,
    lng: number,
  ) {
    if (!this.dataSource) return;
    try {
      await this.dataSource.query(
        `INSERT INTO trip_route_events
           (trip_id, driver_id, event_type, distance_m, lat, lng)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [tripId, driverId, event, Math.round(sample.distanceM), lat, lng],
      );
    } catch (error: any) {
      // Never let an audit write break live tracking.
      this.logger.warn(
        `route event insert failed for trip ${tripId}: ${error?.message || error}`,
      );
    }
  }

  /**
   * Evaluate a driver location ping. Returns null when the trip is not in
   * progress, coordinates are unusable, or Redis is unavailable.
   */
  async evaluate(
    trip: ActiveTripLike | null,
    driverId: string,
    lat: number,
    lng: number,
  ): Promise<RouteDeviationResult | null> {
    if (!trip || trip.status !== 'IN_PROGRESS') return null;
    if (!isFinitePoint(trip.pickup) || !isFinitePoint(trip.destination)) return null;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

    const sample = computeDeviation(
      { lat, lng },
      trip.pickup,
      trip.destination,
      this.config,
    );
    if (!sample.eligible) return null;

    try {
      const prev = await this.readState(trip.id);
      const { state, event } = stepDeviation(prev, sample, Date.now(), this.config);
      await this.writeState(trip.id, state);
      if (event) {
        await this.recordEvent(trip.id, driverId, event, sample, lat, lng);
        this.logger.log(
          `${event} trip=${trip.id} driver=${driverId} ` +
            `distance=${Math.round(sample.distanceM)}m threshold=${Math.round(sample.thresholdM)}m`,
        );
      }
      return {
        event,
        distanceM: sample.distanceM,
        thresholdM: sample.thresholdM,
        progress: sample.progress,
      };
    } catch (error: any) {
      this.logger.warn(
        `route deviation check failed for trip ${trip.id}: ${error?.message || error}`,
      );
      return null;
    }
  }

  /** Recent route events for audit / admin support views. */
  async getRecentEvents(tripId: string, limit = 20) {
    if (!this.dataSource) return [];
    return this.dataSource.query(
      `SELECT event_type, distance_m, lat, lng, created_at
         FROM trip_route_events
        WHERE trip_id = $1
        ORDER BY created_at DESC
        LIMIT $2`,
      [tripId, Math.min(100, Math.max(1, limit))],
    );
  }
}
