import { Injectable, Logger, Optional, ServiceUnavailableException } from '@nestjs/common';
import axios from 'axios';
import { TrafficEtaService } from '../traffic/traffic-eta.service';
import { RouteRequestDto } from './routing.dto';

/**
 * Routing + display-only ETA (RTP Phase 3).
 *
 * Wraps Valhalla `/route` behind one internal API so apps never call a public
 * routing demo server. HARD INVARIANT: the output here is for map display
 * (polyline, distance, ETA). It must NEVER feed fare estimation, the DLT meter
 * or pricing — every response carries `appliesToFare: false`.
 */

const UPSTREAM_TIMEOUT_MS = 3500;
const SIMPLIFY_TOLERANCE_M = 5;
const MAX_CACHE_ENTRIES = 500;
const ROUND_DECIMALS = 4;

export type RouteGeometry = { type: 'LineString'; coordinates: Array<[number, number]> };

export type RouteResult = {
  source: 'VALHALLA';
  distanceKm: number;
  freeFlowMins: number;
  durationMins: number;
  trafficMins: number;
  delayMins: number;
  trafficFactor: number;
  trafficConfidence: string;
  appliesToFare: false;
  geometry: RouteGeometry;
  fromCache: boolean;
  generatedAt: string;
};

/** Map GOZIPP service types to Valhalla costing models. */
export function costingForServiceType(serviceType?: string): 'motorcycle' | 'auto' {
  return String(serviceType || '').toUpperCase() === 'MOTO' ? 'motorcycle' : 'auto';
}

/**
 * Decode a Valhalla polyline6 shape into GeoJSON-ordered [lng, lat] pairs.
 */
export function decodePolyline6(encoded: string): Array<[number, number]> {
  const coords: Array<[number, number]> = [];
  if (!encoded) return coords;
  let index = 0;
  let lat = 0;
  let lng = 0;
  while (index < encoded.length) {
    let b: number;
    let shift = 0;
    let result = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20 && index < encoded.length);
    lat += result & 1 ? ~(result >> 1) : result >> 1;

    shift = 0;
    result = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20 && index < encoded.length);
    lng += result & 1 ? ~(result >> 1) : result >> 1;

    coords.push([lng / 1e6, lat / 1e6]);
  }
  return coords;
}

const toMeters = (p: [number, number], refLat: number): [number, number] => [
  p[0] * Math.cos((refLat * Math.PI) / 180) * 111320,
  p[1] * 110540,
];

const perpDistance = (p: [number, number], a: [number, number], b: [number, number]): number => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  let t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
};

/**
 * Douglas-Peucker simplification in local metres. Keeps endpoints and removes
 * points within `toleranceMeters` of the chord. Input/output are [lng, lat].
 */
export function simplifyLineString(
  points: Array<[number, number]>,
  toleranceMeters = SIMPLIFY_TOLERANCE_M,
): Array<[number, number]> {
  if (points.length <= 2) return points.slice();
  const refLat = points.reduce((sum, p) => sum + p[1], 0) / points.length;
  const projected = points.map((p) => toMeters(p, refLat));
  const keep = new Array<boolean>(points.length).fill(false);
  keep[0] = true;
  keep[points.length - 1] = true;
  const stack: Array<[number, number]> = [[0, points.length - 1]];

  while (stack.length > 0) {
    const [start, end] = stack.pop() as [number, number];
    let maxDist = -1;
    let maxIdx = -1;
    for (let i = start + 1; i < end; i++) {
      const d = perpDistance(projected[i], projected[start], projected[end]);
      if (d > maxDist) {
        maxDist = d;
        maxIdx = i;
      }
    }
    if (maxIdx !== -1 && maxDist > toleranceMeters) {
      keep[maxIdx] = true;
      stack.push([start, maxIdx], [maxIdx, end]);
    }
  }

  return points.filter((_, i) => keep[i]);
}

@Injectable()
export class RoutingService {
  private readonly logger = new Logger(RoutingService.name);
  private readonly cache = new Map<string, { expiresAt: number; value: RouteResult }>();
  private readonly valhallaUrl = process.env.VALHALLA_URL || 'http://localhost:8002';
  private readonly cacheTtlMs = this.resolveCacheTtlMs();

  constructor(@Optional() private readonly trafficEtaService?: TrafficEtaService) {}

  private resolveCacheTtlMs(): number {
    const raw = process.env.ROUTING_CACHE_TTL_SECONDS;
    if (raw === undefined || raw === '') return 30_000;
    const n = parseInt(raw, 10);
    if (!Number.isFinite(n) || n < 0) return 30_000;
    return n * 1000;
  }

  private cacheKey(costing: string, dto: RouteRequestDto): string {
    const pts = dto.waypoints
      .map((w) => `${Number(w.lat).toFixed(ROUND_DECIMALS)},${Number(w.lng).toFixed(ROUND_DECIMALS)}`)
      .join(';');
    const traffic = dto.includeTraffic === false ? '0' : '1';
    return `${costing}|${pts}|${traffic}`;
  }

  async getRoute(dto: RouteRequestDto): Promise<RouteResult> {
    const costing = costingForServiceType(dto.serviceType);
    const key = this.cacheKey(costing, dto);

    if (this.cacheTtlMs > 0) {
      const hit = this.cache.get(key);
      if (hit && hit.expiresAt > Date.now()) {
        return { ...hit.value, fromCache: true };
      }
      if (hit) this.cache.delete(key);
    }

    const fresh = await this.fetchRoute(dto, costing);
    if (this.cacheTtlMs > 0) {
      if (this.cache.size >= MAX_CACHE_ENTRIES) {
        const oldest = this.cache.keys().next().value as string | undefined;
        if (oldest !== undefined) this.cache.delete(oldest);
      }
      this.cache.set(key, { expiresAt: Date.now() + this.cacheTtlMs, value: fresh });
    }
    return fresh;
  }

  private async fetchRoute(dto: RouteRequestDto, costing: 'motorcycle' | 'auto'): Promise<RouteResult> {
    const locations = dto.waypoints.map((w) => ({ lat: Number(w.lat), lon: Number(w.lng) }));
    const started = Date.now();
    let data: any;
    try {
      const resp = await axios.post(
        `${this.valhallaUrl}/route`,
        { locations, costing, directions_type: 'none' },
        { timeout: UPSTREAM_TIMEOUT_MS },
      );
      data = resp?.data;
    } catch (error: any) {
      this.logger.warn(
        `Valhalla /route failed (${costing}, ${locations.length} pts, ${Date.now() - started}ms): ${error?.message || error}`,
      );
      throw new ServiceUnavailableException({
        code: 'ROUTING_UNAVAILABLE',
        message: 'Routing service unavailable',
      });
    }

    const trip = data?.trip;
    const summary = trip?.summary;
    if (!trip || !summary || !Array.isArray(trip.legs)) {
      this.logger.warn(`Valhalla /route returned an invalid payload (${costing})`);
      throw new ServiceUnavailableException({
        code: 'ROUTING_UNAVAILABLE',
        message: 'Routing service returned an invalid response',
      });
    }

    const coords: Array<[number, number]> = [];
    for (const leg of trip.legs) {
      if (!leg?.shape) continue;
      for (const c of decodePolyline6(String(leg.shape))) {
        const last = coords[coords.length - 1];
        if (!last || last[0] !== c[0] || last[1] !== c[1]) coords.push(c);
      }
    }
    if (coords.length < 2) {
      this.logger.warn(`Valhalla /route returned no usable geometry (${costing})`);
      throw new ServiceUnavailableException({
        code: 'ROUTING_UNAVAILABLE',
        message: 'Routing service returned no geometry',
      });
    }

    const geometry: RouteGeometry = {
      type: 'LineString',
      coordinates: simplifyLineString(coords, SIMPLIFY_TOLERANCE_M),
    };
    const distanceKm = Math.round((Number(summary.length) || 0) * 100) / 100;
    const timeSec = Number(summary.time) || 0;
    const freeFlowMins = Math.max(1, Math.ceil(timeSec / 60));

    // Traffic-aware ETA is display-only and stays behind TRAFFIC_INTELLIGENCE_ENABLED.
    let trafficMins = freeFlowMins;
    let delayMins = 0;
    let trafficFactor = 1;
    let trafficConfidence = 'NONE';

    const wantsTraffic =
      dto.includeTraffic !== false && TrafficEtaService.isEnabled() && !!this.trafficEtaService;
    if (wantsTraffic) {
      const first = dto.waypoints[0];
      const last = dto.waypoints[dto.waypoints.length - 1];
      try {
        const eta = await this.trafficEtaService.estimate({
          originLat: Number(first.lat),
          originLng: Number(first.lng),
          destLat: Number(last.lat),
          destLng: Number(last.lng),
          freeFlowMins,
        });
        if (eta) {
          trafficMins = eta.trafficMins;
          delayMins = Math.max(0, eta.trafficMins - freeFlowMins);
          trafficFactor = eta.factor;
          trafficConfidence = eta.confidence;
        }
      } catch (error: any) {
        this.logger.warn(`Traffic ETA failed; falling back to free-flow: ${error?.message || error}`);
      }
    }

    return {
      source: 'VALHALLA',
      distanceKm,
      freeFlowMins,
      durationMins: freeFlowMins,
      trafficMins,
      delayMins,
      trafficFactor,
      trafficConfidence,
      appliesToFare: false,
      geometry,
      fromCache: false,
      generatedAt: new Date().toISOString(),
    };
  }
}
