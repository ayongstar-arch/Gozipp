import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { LocationBatchDto } from './traffic.dto';

/** Reject pings with reported accuracy worse than this (helpers.traffic aggregation). */
const MAX_ACCURACY_M = 200;
/** Reject client timestamps more than 2 minutes in the future. */
const MAX_FUTURE_MS = 2 * 60 * 1000;
/** Reject client timestamps older than 24 hours. */
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** Default search radius for the segments endpoint. */
const DEFAULT_RADIUS_M = 3000;
/** Hard cap on rows returned by the segments endpoint. */
const MAX_SEGMENTS = 500;
/** Never serve a segment whose data is older than this, even if confidence allows. */
const STALE_AFTER_MINUTES = 25;

@Injectable()
export class TrafficService {
  private readonly logger = new Logger(TrafficService.name);

  constructor(private readonly dataSource: DataSource) {}

  /**
   * Ingest a batch of driver GPS points.
   *
   * Validates each point (coords, timestamp window, accuracy) and stores accepted
   * points into `traffic_segment_observations`. Idempotent on (batch_id, seq):
   * re-sending the same batch inserts nothing twice and still returns 200.
   */
  async ingestBatch(driverId: string, dto: LocationBatchDto) {
    const now = Date.now();
    const points = Array.isArray(dto.points) ? dto.points : [];
    const rejected: Array<{ seq: number; reason: string }> = [];
    const rows: any[][] = [];

    for (const p of points) {
      if (typeof p.lat !== 'number' || typeof p.lng !== 'number' || isNaN(p.lat) || isNaN(p.lng)) {
        rejected.push({ seq: p.seq, reason: 'invalid_coords' });
        continue;
      }
      const ts = Date.parse(p.timestamp);
      if (isNaN(ts)) {
        rejected.push({ seq: p.seq, reason: 'invalid_timestamp' });
        continue;
      }
      if (ts > now + MAX_FUTURE_MS) {
        rejected.push({ seq: p.seq, reason: 'future_timestamp' });
        continue;
      }
      if (ts < now - MAX_AGE_MS) {
        rejected.push({ seq: p.seq, reason: 'stale_timestamp' });
        continue;
      }
      if (typeof p.accuracy === 'number' && p.accuracy > MAX_ACCURACY_M) {
        rejected.push({ seq: p.seq, reason: 'low_accuracy' });
        continue;
      }

      const speedKph = typeof p.speed === 'number' ? p.speed * 3.6 : null;
      rows.push([
        driverId,
        dto.batchId,
        p.seq,
        p.lat,
        p.lng,
        speedKph,
        typeof p.accuracy === 'number' ? p.accuracy : null,
        typeof p.heading === 'number' ? p.heading : null,
        new Date(ts).toISOString(),
      ]);
    }

    let inserted = 0;
    if (rows.length > 0) {
      const placeholders: string[] = [];
      const params: any[] = [];
      let i = 1;
      for (const row of rows) {
        placeholders.push(
          `($${i++}, $${i++}, $${i++}, $${i++}, $${i++}, $${i++}, $${i++}, $${i++}, $${i++})`,
        );
        params.push(...row);
      }
      const sql = `
        INSERT INTO traffic_segment_observations
          (driver_id, batch_id, seq, lat, lng, speed_kph, accuracy_m, heading, observed_at)
        VALUES ${placeholders.join(', ')}
        ON CONFLICT (batch_id, seq) DO NOTHING
        RETURNING 1
      `;
      try {
        const result = await this.dataSource.query(sql, params);
        inserted = result?.length ?? 0;
      } catch (err: any) {
        this.logger.error(`Traffic ingest failed: ${err?.message || err}`);
        throw err;
      }
    }

    return {
      batchId: dto.batchId,
      received: points.length,
      accepted: inserted,
      duplicates: rows.length - inserted,
      rejected: rejected.length,
      rejectedDetails: rejected,
      serverTime: new Date().toISOString(),
    };
  }

  /**
   * Return nearby traffic segments whose data is fresh enough to display.
   * Uses a Haversine filter over the materialised `traffic_segments_current` table.
   */
  async getSegments(rawLat: number, rawLng: number, rawRadius?: number) {
    const lat = Number(rawLat);
    const lng = Number(rawLng);
    const radius = Number(rawRadius) > 0 ? Number(rawRadius) : DEFAULT_RADIUS_M;

    const sql = `
      SELECT segment_id, center_lat, center_lng, index_value, traffic_level, confidence,
             sample_count, observed_speed_kph, reference_speed_kph, updated_at
      FROM traffic_segments_current
      WHERE confidence <> 'NONE'
        AND updated_at > NOW() - (${STALE_AFTER_MINUTES} * INTERVAL '1 minute')
        AND center_lat IS NOT NULL
        AND center_lng IS NOT NULL
        AND 6371000 * acos(
          LEAST(1, GREATEST(-1,
            cos(radians($1)) * cos(radians(center_lat)) * cos(radians(center_lng) - radians($2))
            + sin(radians($1)) * sin(radians(center_lat))
          ))
        ) <= $3
      ORDER BY updated_at DESC
      LIMIT ${MAX_SEGMENTS}
    `;

    const rows = await this.dataSource.query(sql, [lat, lng, radius]);
    const segments = (rows || []).map((r: any) => ({
      segmentId: r.segment_id,
      trafficLevel: r.traffic_level ?? null,
      confidence: r.confidence,
      index: r.index_value != null ? Number(r.index_value) : null,
      observedSpeedKph: r.observed_speed_kph != null ? Number(r.observed_speed_kph) : null,
      referenceSpeedKph: r.reference_speed_kph != null ? Number(r.reference_speed_kph) : null,
      sampleCount: r.sample_count != null ? Number(r.sample_count) : 0,
      ageMinutes: r.updated_at
        ? Math.max(0, Math.round((Date.now() - new Date(r.updated_at).getTime()) / 60000))
        : null,
      center:
        r.center_lat != null && r.center_lng != null
          ? { lat: Number(r.center_lat), lng: Number(r.center_lng) }
          : null,
    }));

    return {
      segments,
      count: segments.length,
      coverage: segments.length > 0 ? 1 : 0,
      radius,
      generatedAt: new Date().toISOString(),
    };
  }
}
