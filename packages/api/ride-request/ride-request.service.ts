import { Injectable, Logger, BadRequestException, OnModuleInit, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { FareEstimationService } from '../fare-estimation.service';
import { RideRequestDto } from './ride-request.dto';
import { RideWaypointDto } from './ride-request.dto';
import { TaxiMatchingService } from '../taxi-matching.service';

@Injectable()
export class RideRequestService {
  private readonly logger = new Logger(RideRequestService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly fareEstimationService: FareEstimationService,
    @Optional() private readonly taxiMatchingService?: TaxiMatchingService,
  ) {}

  /**
   * On module init: ensure TaxiMatchingService is available if needed.
   */
  onModuleInit() {
    // TaxiMatchingService is lazy-injected; no special init needed.
  }

  /**
   * Idempotency store (in-production would use Redis or a dedicated DB table).
   * Module-level Map with TTL emulation for simplicity.
   */
  private static idempotencyStore = new Map<string, { status: string; tripId: string; createdAt: string }>();
  private static idempotencyTtlMs = 24 * 60 * 60 * 1000; // 24 hours in milliseconds

  /**
   * Check if an idempotency key already exists and return the cached result.
   * Returns the cached trip status if found, otherwise null.
   */
  private static async getIdempotencyResult(key: string): Promise<{ status: string; tripId: string; createdAt: string } | null> {
    // In a real production system, this would query Redis or a dedicated DB table
    // with SET NX for atomic creation.
    const cached = RideRequestService.idempotencyStore.get(key);
    if (!cached) return null;

    // Check TTL emulation (time-based expiration)
    const now = Date.now();
    const cachedTime = new Date(cached.createdAt).getTime();
    if (now - cachedTime > RideRequestService.idempotencyTtlMs) {
      // Expired - remove from store
      RideRequestService.idempotencyStore.delete(key);
      return null;
    }

    return cached;
  }

  /**
   * Store the idempotency result after a successful ride request.
   */
  private static async setIdempotencyResult(key: string, status: string, tripId: string, createdAt: string): Promise<void> {
    // In a real production system, this would use Redis SET NX for atomic creation
    // or a dedicated database table with UNIQUE constraint on idempotency_key.
    // For now, use the in-memory store with TTL.
    RideRequestService.idempotencyStore.set(key, { status, tripId, createdAt });
  }

  /**
   * Estimate fare for a route.
   * Returns free-flow ETA and breakdown; `appliesToFare: false` invariant carried through.
   * Delegates to the existing FareEstimationService which computes DLT tier fare
   * from distance + duration, but we only use the geometric values (distance, ETA)
   * and mark `appliesToFare: false` so callers cannot silently start charging on it.
   * Also enforces the TAXI_PUBLIC_BOOKING_ENABLED gate: if serviceType is TAXI
   * and public booking is disabled, the request is rejected outright.
   */
  async estimateFare(dto: RideRequestDto): Promise<{
    distanceKm: number;
    freeFlowMins: number;
    trafficMins: number;
    delayMins: number;
    trafficFactor: number;
    trafficConfidence: string;
    appliesToFare: false;
  }> {
    const pts = dto.waypoints;
    const pickupLat = pts[0].lat;
    const pickupLng = pts[0].lng;
    const destLat = pts[1].lat;
    const destLng = pts[1].lng;

    // Enforce TAXI public booking gate
    const taxiConfig = this.taxiMatchingService?.getConfig();
    if (dto.serviceType === 'TAXI' && taxiConfig && !taxiConfig.publicBookingEnabled) {
      throw new BadRequestException({
        code: 'TAXI_PUBLIC_BOOKING_DISABLED',
        message: 'การจองรถแท็กซิสาธารณะปิดรับการจองขณะนี้',
      });
    }

    // Use the existing Phase 2 fare-estimation service to get distance + duration,
    // but we only take the geometric values and carry the invariant.
    const result = await this.fareEstimationService.estimateFare({
      pickupLat,
      pickupLng,
      destLat,
      destLng,
    });

    // Compute free-flow mins from distance / default speed if not provided by service.
    const defaultSpeedKph = 25; // free-flow fallback from Phase 2 ETA service
    const distanceKm = result.distanceKm;
    const freeFlowMins = Math.max(1, Math.round((distanceKm / defaultSpeedKph) * 60));

    // Traffic-aware ETA is display-only; gate behind TRAFFIC_INTELLIGENCE_ENABLED.
    let trafficMins = freeFlowMins;
    let delayMins = 0;
    let trafficFactor = 1;
    let trafficConfidence = 'NONE';

    // If traffic intelligence is enabled, we could integrate TrafficEtaService here.
    // For now, traffic mins equals free-flow; the flag gate is the caller's responsibility.

    return {
      distanceKm,
      freeFlowMins,
      trafficMins,
      delayMins,
      trafficFactor,
      trafficConfidence,
      appliesToFare: false,
    };
  }

  /**
   * Request a ride with full idempotency enforcement.
   * - Begins a PostgreSQL transaction.
   * - Checks if the idempotencyKey already exists; if so, returns the cached result.
   * - Creates a trip row (status: REQUESTING).
   * - If serviceType is TAXI, dispatches via TaxiMatchingService progressive radius search.
   * - Emits an outbox_event for dispatch processing.
   * - Returns the trip ID and status.
   *
   * HARD INVARIANT: every response carries `appliesToFare: false`; callers must NOT
   * wire this value into pricing, the DLT meter, or `trips.fare` / `trips.credits_used`.
   */
  async requestRide(dto: RideRequestDto): Promise<{
    tripId: string;
    status: 'REQUESTING' | 'ACCEPTED' | 'REJECTED';
    estimatedFare?: never; // intentionally omitted — pricing invariant
    createdAt: string;
  }> {
    // 1. First check idempotency cache (outside transaction for speed)
    const cached = await RideRequestService.getIdempotencyResult(dto.idempotencyKey);
    if (cached) {
      this.logger.log(`Idempotency hit for key ${dto.idempotencyKey}: returning cached status ${cached.status} for trip ${cached.tripId}`);
      // Type assertion needed because cached.status is string but we need the union type
      const status: 'REQUESTING' | 'ACCEPTED' | 'REJECTED' = cached.status as any;
      return {
        tripId: cached.tripId,
        status,
        createdAt: cached.createdAt,
      };
    }

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();

    await queryRunner.startTransaction();

    try {
      // 1. Enforce TAXI public booking gate before creating trip
      if (dto.serviceType === 'TAXI' && this.taxiMatchingService?.getConfig()?.publicBookingEnabled === false) {
        await queryRunner.rollbackTransaction();
        throw new BadRequestException({
          code: 'TAXI_PUBLIC_BOOKING_DISABLED',
          message: 'การจองรถแท็กซิสาธารณะปิดรับการจองขณะนี้',
        });
      }

      // 1. Create trip row (lightweight; pricing fields left for later dedicated service)
      const tripId = require('crypto').randomUUID();
      await queryRunner.manager.query(
        `INSERT INTO trips (id, status, service_type, pickup_lat, pickup_lng, dest_lat, dest_lng, created_at)
         VALUES ($1::uuid, 'REQUESTING', $2, $3, $4, $5, $6, NOW())`,
        [tripId, dto.serviceType || 'MOTO', dto.waypoints[0].lat, dto.waypoints[0].lng, dto.waypoints[1].lat, dto.waypoints[1].lng],
      );

      // 2. If serviceType is TAXI, dispatch via progressive radius matching
      if (dto.serviceType === 'TAXI' && this.taxiMatchingService) {
        const dispatchTelemetry = await this.taxiMatchingService.dispatchTaxiTrip(tripId);

        // If no driver found, update trip status to REJECTED
        if (dispatchTelemetry.finalState === 'NO_DRIVER_FOUND') {
          await queryRunner.manager.query(
            `UPDATE trips SET status = 'REJECTED' WHERE id = $1`,
            [tripId],
          );
          await queryRunner.commitTransaction();

          // Store idempotency result for rejected state
          await RideRequestService.setIdempotencyResult(dto.idempotencyKey, 'REJECTED', tripId, new Date().toISOString());

          return {
            tripId,
            status: 'REJECTED',
            createdAt: new Date().toISOString(),
          };
        }

        // If offer sent, update trip status to reflect dispatch
        await queryRunner.manager.query(
          `UPDATE trips SET status = 'SEARCHING', dispatch_round = $1, dispatch_radius_km = $2 WHERE id = $3`,
          [dispatchTelemetry.searchRoundsCount, dispatchTelemetry.finalState === 'OFFER_SENT' ? dispatchTelemetry.finalState : 'SEARCHING', tripId],
        );
      } else {
        // For MOTO, just mark as REQUESTED_LOCK (no matching needed)
        await queryRunner.manager.query(
          `UPDATE trips SET status = 'REQUESTED_LOCK' WHERE id = $1`,
          [tripId],
        );
      }

      // 2. Emit outbox event for dispatch processing
      await queryRunner.manager.query(
        `INSERT INTO outbox_events (id, aggregate_type, aggregate_id, event_type, payload, created_at)
         VALUES (gen_random_uuid(), 'TRIP', $1::uuid, 'TRIP_REQUESTED', $2, NOW())`,
        [tripId, JSON.stringify({ idempotencyKey: dto.idempotencyKey, serviceType: dto.serviceType, waypoints: dto.waypoints })],
      );

      await queryRunner.commitTransaction();

      // 3. Store idempotency result for future hits
      await RideRequestService.setIdempotencyResult(dto.idempotencyKey, 'REQUESTING', tripId, new Date().toISOString());

      return {
        tripId,
        status: 'REQUESTING',
        createdAt: new Date().toISOString(),
      };
    } catch (error: any) {
      await queryRunner.rollbackTransaction();
      this.logger.error(`Ride request failed, rolled back: ${error.message}`);
      throw new BadRequestException({
        code: 'RIDE_REQUEST_FAILED',
        message: 'Could not request ride at this time',
      });
    } finally {
      await queryRunner.release();
    }
  }
}