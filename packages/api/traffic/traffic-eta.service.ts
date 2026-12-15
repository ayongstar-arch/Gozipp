import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';

/**
 * Traffic-aware ETA (RTP Phase 2, display-only).
 *
 * HARD INVARIANT: the value produced here is for display (map, booking screen,
 * driver job card) and MUST never feed pricing, the DLT meter or the
 * `trips.fare` / `trips.credits_used` columns. Every result carries
 * `appliesToFare: false` so a caller cannot silently start charging on it.
 * The whole endpoint is gated by `TRAFFIC_INTELLIGENCE_ENABLED` (default off).
 */

/** Segments older than this are ignored (same rule as the segments API). */
const STALE_AFTER_MINUTES = 25;
/** Radius around each corridor sample point that still counts as "on route". */
const CORRIDOR_RADIUS_M = 800;
/** Number of points sampled along the origin -> destination line. */
const CORRIDOR_SAMPLES = 12;
/** Free-flow fallback speed used only to derive a base ETA when the caller has none. */
const FREE_FLOW_KPH = 25;
/** Clamp the traffic factor so a handful of bad samples cannot wreck the ETA. */
const MIN_FACTOR = 0.7;
const MAX_FACTOR = 1.6;
/** Hard cap on segments considered for one ETA request. */
const MAX_SEGMENTS = 500;

type Confidence = 'NONE' | 'LOW' | 'MEDIUM' | 'HIGH';

const CONFIDENCE_WEIGHT: Record<string, number> = { LOW: 1, MEDIUM: 2, HIGH: 3 };

export type TrafficEtaResult = {
  enabled: boolean;
  source: 'TRAFFIC' | 'FREE_FLOW';
  distanceKm: number;
  freeFlowMins: number;
  trafficMins: number;
  delayMins: number;
  factor: number;
  confidence: Confidence;
  coveredSegments: number;
  generatedAt: string;
  /** Invariant marker: traffic ETA is never allowed to price a ride. */
  appliesToFare: false;
};

@Injectable()
export class TrafficEtaService {
  private readonly logger = new Logger(TrafficEtaService.name);

  constructor(private readonly dataSource: DataSource) {}

  /** Feature flag; traffic intelligence is off unless explicitly enabled. */
  static isEnabled(): boolean {
    const raw = String(process.env.TRAFFIC_INTELLIGENCE_ENABLED || '').toLowerCase();
    return raw === '1' || raw === 'true' || raw === 'on' || raw === 'yes';
  }

  /** Evenly spaced points on the straight origin -> destination line. */
  corridorPoints(
    originLat: number,
    originLng: number,
    destLat: number,
    destLng: number,
    samples = CORRIDOR_SAMPLES,
  ): Array<{ lat: number; lng: number }> {
    const n = Math.max(2, Math.min(64, Math.floor(samples) || CORRIDOR_SAMPLES));
    const points: Array<{ lat: number; lng: number }> = [];
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      points.push({
        lat: originLat + (destLat - originLat) * t,
        lng: originLng + (destLng - originLng) * t,
      });
    }
    return points;
  }

  /** Haversine distance in km. */
  distanceKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
    const R = 6371;
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLng = ((lng2 - lng1) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos((lat1 * Math.PI) / 180) *
        Math.cos((lat2 * Math.PI) / 180) *
        Math.sin(dLng / 2) *
        Math.sin(dLng / 2);
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  /**
   * Pure combination step: segments -> ETA. Kept side-effect free so it can be
   * unit tested without a database.
   */
  computeEta(
    input: {
      originLat: number;
      originLng: number;
      destLat: number;
      destLng: number;
      freeFlowMins?: number;
      enabled?: boolean;
    },
    rows: Array<{ index_value?: any; confidence?: string }> = [],
  ): TrafficEtaResult {
    const enabled = input.enabled ?? TrafficEtaService.isEnabled();
    const distanceKm = this.distanceKm(input.originLat, input.originLng, input.destLat, input.destLng);
    const freeFlowMins =
      input.freeFlowMins != null && input.freeFlowMins > 0
        ? input.freeFlowMins
        : Math.max(1, Math.round((distanceKm / FREE_FLOW_KPH) * 60));

    let weightSum = 0;
    let indexSum = 0;
    let covered = 0;
    let confidence: Confidence = 'NONE';

    for (const row of enabled ? rows || [] : []) {
      const index = Number(row?.index_value);
      const weight = CONFIDENCE_WEIGHT[String(row?.confidence || '').toUpperCase()] || 0;
      if (!isFinite(index) || index <= 0 || weight <= 0) continue;

      weightSum += weight;
      indexSum += index * weight;
      covered += 1;

      const rowConfidence = String(row.confidence).toUpperCase() as Confidence;
      if ((CONFIDENCE_WEIGHT[rowConfidence] || 0) > (CONFIDENCE_WEIGHT[confidence] || 0)) {
        confidence = rowConfidence;
      }
    }

    const rawFactor = weightSum > 0 ? indexSum / weightSum : 1;
    const factor = Math.min(MAX_FACTOR, Math.max(MIN_FACTOR, rawFactor));
    const trafficMins = Math.max(1, Math.round(freeFlowMins * factor));

    return {
      enabled,
      source: covered > 0 ? 'TRAFFIC' : 'FREE_FLOW',
      distanceKm: Math.round(distanceKm * 100) / 100,
      freeFlowMins,
      trafficMins,
      delayMins: Math.max(0, trafficMins - freeFlowMins),
      factor: Math.round(factor * 1000) / 1000,
      confidence,
      coveredSegments: covered,
      generatedAt: new Date().toISOString(),
      appliesToFare: false,
    };
  }

  /** Traffic-aware ETA for a trip; falls back to free-flow when the flag is off. */
  async estimate(input: {
    originLat: number;
    originLng: number;
    destLat: number;
    destLng: number;
    freeFlowMins?: number;
  }): Promise<TrafficEtaResult> {
    const enabled = TrafficEtaService.isEnabled();
    if (!enabled) {
      return this.computeEta({ ...input, enabled: false }, []);
    }

    const corridor = this.corridorPoints(input.originLat, input.originLng, input.destLat, input.destLng);
    const lats = corridor.map((p) => p.lat);
    const lngs = corridor.map((p) => p.lng);

    const sql = `
      SELECT segment_id, index_value, confidence, observed_speed_kph, reference_speed_kph
      FROM traffic_segments_current s
      WHERE confidence <> 'NONE'
        AND index_value IS NOT NULL
        AND updated_at > NOW() - ($3 * INTERVAL '1 minute')
        AND center_lat IS NOT NULL
        AND center_lng IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM unnest($1::float8[], $2::float8[]) AS p(lat, lng)
          WHERE 6371000 * acos(
            LEAST(1, GREATEST(-1,
              cos(radians(p.lat)) * cos(radians(s.center_lat)) * cos(radians(s.center_lng) - radians(p.lng))
              + sin(radians(p.lat)) * sin(radians(s.center_lat))
            ))
          ) <= $4
        )
      LIMIT ${MAX_SEGMENTS}
    `;

    let rows: any[] = [];
    try {
      rows = (await this.dataSource.query(sql, [lats, lngs, STALE_AFTER_MINUTES, CORRIDOR_RADIUS_M])) || [];
    } catch (err: any) {
      // Never fail a display ETA because the traffic table is unhappy.
      this.logger.warn(`Traffic ETA fell back to free flow: ${err?.message || err}`);
      rows = [];
    }

    return this.computeEta({ ...input, enabled: true }, rows);
  }
}
