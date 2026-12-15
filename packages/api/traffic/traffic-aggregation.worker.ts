import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { DataSource } from 'typeorm';
import Redis from 'ioredis';
import axios from 'axios';

interface TraceEdge {
  way_id?: number;
  id?: number;
  speed?: number;
  speed_limit?: number;
  length?: number; // km
  road_class?: string;
}

interface MatchedPoint {
  point_index?: number;
  edge_index?: number;
  distance_along_edge?: number; // fraction 0..1 along the edge
  type?: string;
  // Present only when requested from Valhalla; observed coords are used otherwise.
  lat?: number;
  lon?: number;
}

interface ObsPoint {
  id: string;
  driverId: string;
  lat: number;
  lng: number;
  observedAt: number; // epoch ms
  speedKph?: number | null; // GPS-reported speed (converted from m/s at ingest)
}

interface EdgeSample {
  segmentId: string;
  driverId: string;
  observedSpeedKph: number;
  referenceSpeedKph: number;
  weightKm: number;
  centerLat: number;
  centerLng: number;
  sampleTs: string;
}

/** GeoJSON shape stored in `traffic_segment_ref.geometry` (lng/lat order). */
interface SegmentGeometry {
  type: 'LineString' | 'Point';
  coordinates: number[][];
}

/** Reference row (per OSM way) used by map overlays. */
interface SegmentRef {
  segmentId: string;
  referenceSpeedKph: number;
  centerLat: number;
  centerLng: number;
  geometry: SegmentGeometry;
  pointCount: number;
}

const clamp01 = (v: number) => (isNaN(v) ? 0 : Math.max(0, Math.min(1, v)));

/** Consecutive trace points closer than this are collapsed (GPS jitter). */
const MIN_REF_POINT_SPACING_M = 5;

function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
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
 * RTP Phase 2 — Traffic aggregation worker.
 *
 * Turns raw driver GPS observations into per-road traffic samples by map-matching
 * with the Valhalla `/trace_attributes` API, then materialises
 * `traffic_segments_current` (index / level / confidence).
 *
 * - Disabled unless TRAFFIC_AGGREGATION_ENABLED=true (feature flag, safe default).
 * - Single-instance execution via Redis lock.
 * - Idempotent: processed observations get `aggregated_at` stamped.
 */
@Injectable()
export class TrafficAggregationWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TrafficAggregationWorker.name);
  private readonly redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
  });
  private timer?: NodeJS.Timeout;

  private readonly valhallaUrl = process.env.VALHALLA_URL || 'http://localhost:8002';
  private readonly windowMinutes = parseInt(process.env.TRAFFIC_WINDOW_MINUTES || '10', 10) || 10;
  private readonly maxGapSeconds = parseInt(process.env.TRAFFIC_MAX_GAP_SECONDS || '120', 10) || 120;
  private readonly maxPointsPerWindow = parseInt(process.env.TRAFFIC_MAX_POINTS_PER_WINDOW || '25', 10) || 25;
  private readonly intervalMs = parseInt(process.env.TRAFFIC_AGGREGATION_INTERVAL_MS || '90000', 10) || 90000;

  constructor(private readonly dataSource: DataSource) {}

  onModuleInit() {
    if (process.env.TRAFFIC_AGGREGATION_ENABLED !== 'true') {
      this.logger.log('Traffic aggregation disabled (set TRAFFIC_AGGREGATION_ENABLED=true to enable).');
      return;
    }
    this.timer = setInterval(() => void this.runOnce(), this.intervalMs);
    this.timer.unref?.();
    this.logger.log(`Traffic aggregation worker started (every ${this.intervalMs} ms, Valhalla ${this.valhallaUrl}).`);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.redis.disconnect();
  }

  /** Public entrypoint (also used by the admin manual trigger). */
  async runOnce(): Promise<{
    skipped: boolean;
    windows: number;
    samples: number;
    matchedObservations: number;
    error?: string;
  }> {
    const summary = {
      skipped: false,
      windows: 0,
      samples: 0,
      segmentRefs: 0,
      matchedObservations: 0,
      error: undefined as string | undefined,
    };
    let acquired = false;
    try {
      const got = await this.redis.set('lock:traffic-aggregation', '1', 'EX', 280, 'NX');
      if (!got) {
        summary.skipped = true;
        return summary;
      }
      acquired = true;

      const rows: any[] = await this.dataSource.query(
        `SELECT id, driver_id, lat, lng, speed_kph, observed_at
           FROM traffic_segment_observations
          WHERE aggregated_at IS NULL
            AND observed_at > NOW() - INTERVAL '25 hours'
          ORDER BY driver_id NULLS FIRST, observed_at ASC
          LIMIT 5000`,
      );

      if (!rows || rows.length === 0) {
        await this.recomputeCurrent();
        await this.prune();
        return summary;
      }

      // Group by driver, split into contiguous windows (bounded gap + size).
      const groups = new Map<string, ObsPoint[]>();
      for (const r of rows) {
        const key = r.driver_id || '__anon__';
        const arr = groups.get(key) || [];
        arr.push({
          id: String(r.id),
          driverId: r.driver_id ? String(r.driver_id) : '__anon__',
          lat: Number(r.lat),
          lng: Number(r.lng),
          observedAt: new Date(r.observed_at).getTime(),
          speedKph: r.speed_kph != null ? Number(r.speed_kph) : null,
        });
        groups.set(key, arr);
      }

      const allSamples: EdgeSample[] = [];
      const refById = new Map<string, SegmentRef>();
      const processedIds: string[] = [];

      for (const points of groups.values()) {
        const windows = this.splitWindows(points);
        for (const win of windows) {
          if (win.length < 2) {
            // A lone point cannot be map-matched; mark it so it is not retried forever.
            processedIds.push(...win.map((p) => p.id));
            continue;
          }
          summary.windows++;
          try {
            const { samples, refs } = await this.mapMatchWindow(win);
            allSamples.push(...samples);
            for (const ref of refs) {
              // Keep the longest polyline seen this run; runs are idempotent per way.
              const prev = refById.get(ref.segmentId);
              if (!prev || ref.pointCount >= prev.pointCount) refById.set(ref.segmentId, ref);
            }
            // Only mark processed on success; transient Valhalla failures retry next run.
            processedIds.push(...win.map((p) => p.id));
          } catch (err: any) {
            this.logger.warn(`Map-match failed for window of ${win.length} pts: ${err?.message || err}`);
          }
        }
      }

      if (allSamples.length > 0) {
        await this.insertSamples(allSamples);
        summary.samples = allSamples.length;
      }
      if (refById.size > 0) {
        await this.upsertSegmentRefs([...refById.values()]);
        summary.segmentRefs = refById.size;
      }
      summary.matchedObservations = processedIds.length;

      await this.markAggregated(processedIds);
      await this.recomputeCurrent();
      await this.prune();
    } catch (err: any) {
      summary.error = err?.message || String(err);
      this.logger.error(`Traffic aggregation run failed: ${summary.error}`);
    } finally {
      // Release the lock as soon as the pass ends; the TTL only covers crashes.
      if (acquired) {
        try {
          await this.redis.del('lock:traffic-aggregation');
        } catch (err: any) {
          this.logger.warn(`Could not release aggregation lock: ${err?.message || err}`);
        }
      }
    }
    return summary;
  }

  /** Split a driver's ordered observations into windows with bounded gap and size. */
  private splitWindows(points: ObsPoint[]): ObsPoint[][] {
    const windows: ObsPoint[][] = [];
    let current: ObsPoint[] = [];
    for (const p of points) {
      if (current.length === 0) {
        current.push(p);
        continue;
      }
      const prev = current[current.length - 1];
      const gap = (p.observedAt - prev.observedAt) / 1000;
      if (gap > this.maxGapSeconds || current.length >= this.maxPointsPerWindow) {
        windows.push(current);
        current = [p];
      } else {
        current.push(p);
      }
    }
    if (current.length > 0) windows.push(current);
    return windows;
  }

  /** Map-match one window against Valhalla and turn it into per-edge speed samples. */
  private async mapMatchWindow(
    points: ObsPoint[],
  ): Promise<{ samples: EdgeSample[]; refs: SegmentRef[] }> {
    const body = {
      shape: points.map((p) => ({ lat: p.lat, lon: p.lng })),
      costing: 'auto',
      shape_match: 'map_snap',
      filters: {
        attributes: [
          'edge.way_id',
          'edge.id',
          'edge.speed',
          'edge.speed_limit',
          'edge.length',
          'edge.road_class',
          'matched.point_index',
          'matched.edge_index',
          'matched.distance_along_edge',
        ],
        action: 'include',
      },
    };

    const resp = await axios.post(`${this.valhallaUrl}/trace_attributes`, body, { timeout: 15000 });
    const edges: TraceEdge[] = resp.data?.edges || [];
    const matched: MatchedPoint[] = resp.data?.matched_points || [];
    return {
      samples: this.computeEdgeSamples(points, edges, matched),
      refs: this.computeSegmentRefs(points, edges, matched),
    };
  }

  /**
   * Build the per-way reference geometry stored in `traffic_segment_ref`.
   *
   * Geometry is the observed trace while the vehicle was on that way (not the
   * routed edge centreline), so its resolution equals the GPS sampling rate.
   * `matched.lat/lon` is used when Valhalla returns it; otherwise the raw
   * observation coordinate is used, which needs no extra API attribute.
   */
  computeSegmentRefs(points: ObsPoint[], edges: TraceEdge[], matched: MatchedPoint[]): SegmentRef[] {
    const n = Math.min(matched.length, points.length);
    const byWay = new Map<string, { coords: number[][]; ref: number }>();

    for (let i = 0; i < n; i++) {
      const m = matched[i];
      if (!m || m.edge_index == null || m.type === 'unmatched') continue;

      const ed = edges[m.edge_index];
      const wayId = ed?.way_id;
      if (!wayId) continue;

      const ref = ed?.speed_limit && ed.speed_limit > 0 ? ed.speed_limit : Number(ed?.speed ?? 0);
      if (!ref || ref <= 0) continue;

      const lat = typeof m.lat === 'number' && isFinite(m.lat) ? m.lat : points[i].lat;
      const lng = typeof m.lon === 'number' && isFinite(m.lon) ? m.lon : points[i].lng;
      if (!isFinite(lat) || !isFinite(lng)) continue;

      const key = String(wayId);
      const entry = byWay.get(key) || { coords: [], ref };
      const last = entry.coords[entry.coords.length - 1];
      // Collapse GPS jitter so the polyline stays small and smooth.
      if (last && haversineMeters(last[1], last[0], lat, lng) < MIN_REF_POINT_SPACING_M) {
        entry.ref = ref;
        byWay.set(key, entry);
        continue;
      }
      entry.coords.push([lng, lat]);
      entry.ref = ref;
      byWay.set(key, entry);
    }

    return [...byWay.entries()].map(([segmentId, entry]) => {
      const coords = entry.coords;
      const latSum = coords.reduce((s, c) => s + c[1], 0);
      const lngSum = coords.reduce((s, c) => s + c[0], 0);
      return {
        segmentId,
        referenceSpeedKph: entry.ref,
        centerLat: latSum / coords.length,
        centerLng: lngSum / coords.length,
        geometry:
          coords.length >= 2
            ? { type: 'LineString' as const, coordinates: coords }
            : { type: 'Point' as const, coordinates: coords },
        pointCount: coords.length,
      };
    });
  }

  /**
   * Pure-ish computation: from matched edges + matched points + observation times,
   * derive per-edge observed speeds. Exposed for unit testing.
   */
  computeEdgeSamples(points: ObsPoint[], edges: TraceEdge[], matched: MatchedPoint[]): EdgeSample[] {
    const samples: EdgeSample[] = [];
    const n = Math.min(matched.length, points.length);
    const lenOf = (e: number) => {
      const v = edges[e]?.length;
      return typeof v === 'number' && v > 0 ? v : 0;
    };

    for (let i = 0; i < n - 1; i++) {
      const a = matched[i];
      const b = matched[i + 1];
      if (a?.edge_index == null || b?.edge_index == null) continue;
      if (a.type === 'unmatched' || b.type === 'unmatched') continue;

      const eA = a.edge_index;
      const eB = b.edge_index;
      const fA = clamp01(Number(a.distance_along_edge ?? 0));
      const fB = clamp01(Number(b.distance_along_edge ?? 0));
      const dt = (points[i + 1].observedAt - points[i].observedAt) / 1000;
      if (dt <= 1 || dt > this.maxGapSeconds) continue;
      // A reported speed that is physically impossible means the fix itself is bad.
      if (this.hasImplausibleSpeed(points[i], points[i + 1])) continue;

      const contributions: Array<{ e: number; len: number }> = [];
      if (eA === eB) {
        const len = fB >= fA ? fB - fA : 0;
        if (len <= 0) continue;
        contributions.push({ e: eA, len: len * lenOf(eA) });
      } else if (eA < eB) {
        contributions.push({ e: eA, len: (1 - fA) * lenOf(eA) });
        for (let e = eA + 1; e < eB; e++) contributions.push({ e, len: lenOf(e) });
        contributions.push({ e: eB, len: fB * lenOf(eB) });
      } else {
        contributions.push({ e: eA, len: fA * lenOf(eA) });
        for (let e = eA - 1; e > eB; e--) contributions.push({ e, len: lenOf(e) });
        contributions.push({ e: eB, len: (1 - fB) * lenOf(eB) });
      }

      const totalLen = contributions.reduce((s, c) => s + c.len, 0);
      if (totalLen <= 0) continue;

      const distSpeedKph = totalLen / (dt / 3600); // km / hours, fallback only
      const gpsSpeedKph = this.reportedSpeedKph(points[i], points[i + 1]);
      const speedKph = gpsSpeedKph != null ? gpsSpeedKph : distSpeedKph;
      if (!(speedKph > 0) || speedKph > 200) continue; // reject noise / teleports

      const cLat = points[i + 1].lat;
      const cLng = points[i + 1].lng;
      const sampleTs = new Date(points[i + 1].observedAt).toISOString();

      for (const c of contributions) {
        if (c.len <= 0) continue;
        const ed = edges[c.e];
        const wayId = ed?.way_id;
        if (!wayId) continue;
        const ref = ed?.speed_limit && ed.speed_limit > 0 ? ed.speed_limit : Number(ed?.speed ?? 0);
        if (!ref || ref <= 0) continue;
        samples.push({
          segmentId: String(wayId),
          driverId: points[i + 1].driverId,
          observedSpeedKph: speedKph,
          referenceSpeedKph: ref,
          weightKm: c.len,
          centerLat: cLat,
          centerLng: cLng,
          sampleTs,
        });
      }
    }
    return samples;
  }

  /**
   * GPS-reported speed for the interval, when the app supplied a plausible value
   * on both endpoints. Preferred over distance/time because urban fixes are noisy
   * and timestamp spacing is not reliable. Returns kph or null.
   */
  private reportedSpeedKph(a: ObsPoint, b: ObsPoint): number | null {
    const va = a.speedKph;
    const vb = b.speedKph;
    if (typeof va !== 'number' || typeof vb !== 'number') return null;
    if (!isFinite(va) || !isFinite(vb)) return null;
    if (va <= 0 || vb <= 0) return null; // 0 kph is ambiguous (parked vs standstill)
    if (va > 200 || vb > 200) return null;
    return (va + vb) / 2;
  }

  private hasImplausibleSpeed(a: ObsPoint, b: ObsPoint): boolean {
    return [a.speedKph, b.speedKph].some(
      (v) => typeof v === 'number' && (!isFinite(v) || v < 0 || v > 200),
    );
  }

  private async insertSamples(samples: EdgeSample[]) {
    // Chunked multi-row insert to keep parameter counts safe.
    const CHUNK = 200;
    for (let start = 0; start < samples.length; start += CHUNK) {
      const chunk = samples.slice(start, start + CHUNK);
      const placeholders: string[] = [];
      const params: any[] = [];
      let i = 1;
      for (const s of chunk) {
        placeholders.push(`($${i++}, $${i++}, $${i++}, $${i++}, $${i++}, $${i++}, $${i++}, $${i++})`);
        params.push(
          s.segmentId,
          s.driverId,
          s.observedSpeedKph,
          s.referenceSpeedKph,
          s.weightKm,
          s.centerLat,
          s.centerLng,
          s.sampleTs,
        );
      }
      await this.dataSource.query(
        `INSERT INTO traffic_edge_samples
           (segment_id, driver_id, observed_speed_kph, reference_speed_kph, weight_km, center_lat, center_lng, sample_ts)
         VALUES ${placeholders.join(', ')}`,
        params,
      );
    }
  }

  /** Upsert per-way reference rows (geometry for map overlays). */
  private async upsertSegmentRefs(refs: SegmentRef[]) {
    const CHUNK = 100;
    for (let start = 0; start < refs.length; start += CHUNK) {
      const chunk = refs.slice(start, start + CHUNK);
      const placeholders: string[] = [];
      const params: any[] = [];
      let i = 1;
      for (const r of chunk) {
        placeholders.push(`($${i++}, $${i++}, $${i++}, $${i++}, $${i++}::jsonb, NOW())`);
        params.push(
          r.segmentId,
          r.referenceSpeedKph,
          r.centerLat,
          r.centerLng,
          JSON.stringify(r.geometry),
        );
      }
      await this.dataSource.query(
        `INSERT INTO traffic_segment_ref
           (segment_id, reference_speed_kph, center_lat, center_lng, geometry, updated_at)
         VALUES ${placeholders.join(', ')}
         ON CONFLICT (segment_id) DO UPDATE SET
           reference_speed_kph = EXCLUDED.reference_speed_kph,
           center_lat = EXCLUDED.center_lat,
           center_lng = EXCLUDED.center_lng,
           geometry = EXCLUDED.geometry,
           updated_at = NOW()`,
        params,
      );
    }
  }

  private async markAggregated(ids: string[]) {    const CHUNK = 500;
    for (let start = 0; start < ids.length; start += CHUNK) {
      const chunk = ids.slice(start, start + CHUNK);
      const placeholders = chunk.map((_, idx) => `$${idx + 1}`).join(', ');
      await this.dataSource.query(
        `UPDATE traffic_segment_observations SET aggregated_at = NOW() WHERE id IN (${placeholders})`,
        chunk,
      );
    }
  }

  /** Rebuild traffic_segments_current from the rolling window of edge samples. */
  private async recomputeCurrent() {
    const windowMin = this.windowMinutes;
    await this.dataSource.query(
      `
      WITH agg AS (
        SELECT segment_id,
               AVG(observed_speed_kph) AS obs,
               AVG(reference_speed_kph) AS ref,
               COUNT(*)::int AS n,
               COUNT(DISTINCT driver_id)::int AS drivers,
               MAX(sample_ts) AS last_ts,
               AVG(center_lat) AS clat,
               AVG(center_lng) AS clng
          FROM traffic_edge_samples
         WHERE sample_ts > NOW() - ($1::int * INTERVAL '1 minute')
         GROUP BY segment_id
      )
      INSERT INTO traffic_segments_current
        (segment_id, center_lat, center_lng, index_value, traffic_level, confidence,
         sample_count, driver_count, observed_speed_kph, reference_speed_kph, updated_at)
      SELECT segment_id, clat, clng,
             CASE WHEN ref > 0 THEN obs / ref ELSE NULL END,
             CASE
               WHEN ref <= 0 THEN NULL
               WHEN obs / ref >= 0.80 THEN 'free'
               WHEN obs / ref >= 0.60 THEN 'moderate'
               WHEN obs / ref >= 0.40 THEN 'heavy'
               ELSE 'severe'
             END,
             -- k-anonymity: never publish a segment backed by fewer than 3 drivers.
             CASE
               WHEN drivers < 3 THEN 'NONE'
               WHEN n >= 10 THEN 'high'
               WHEN n >= 3 THEN 'medium'
               ELSE 'low'
             END,
             n, drivers, obs, ref, last_ts
        FROM agg
      ON CONFLICT (segment_id) DO UPDATE SET
        center_lat = EXCLUDED.center_lat,
        center_lng = EXCLUDED.center_lng,
        index_value = EXCLUDED.index_value,
        traffic_level = EXCLUDED.traffic_level,
        confidence = EXCLUDED.confidence,
        sample_count = EXCLUDED.sample_count,
        driver_count = EXCLUDED.driver_count,
        observed_speed_kph = EXCLUDED.observed_speed_kph,
        reference_speed_kph = EXCLUDED.reference_speed_kph,
        updated_at = EXCLUDED.updated_at
      `,
      [windowMin],
    );

    // Segments whose last sample is stale (or whose k-anonymity dropped) must not be shown as live.
    await this.dataSource.query(
      `UPDATE traffic_segments_current
          SET confidence = CASE
                WHEN updated_at < NOW() - INTERVAL '20 minutes' OR driver_count < 3 THEN 'NONE'
                ELSE 'low'
              END,
              traffic_level = CASE
                WHEN updated_at < NOW() - INTERVAL '20 minutes' OR driver_count < 3 THEN NULL
                ELSE traffic_level
              END
        WHERE updated_at < NOW() - ($1::int * INTERVAL '1 minute')
           OR driver_count < 3`,
      [windowMin],
    );
  }

  /** Retention: raw pings 48h (PDPA), edge samples 1h. */
  private async prune() {
    await this.dataSource.query(
      `DELETE FROM traffic_segment_observations WHERE observed_at < NOW() - INTERVAL '48 hours'`,
    );
    await this.dataSource.query(
      `DELETE FROM traffic_edge_samples WHERE sample_ts < NOW() - INTERVAL '1 hour'`,
    );
  }
}
