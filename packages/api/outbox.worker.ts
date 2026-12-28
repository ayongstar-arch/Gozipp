import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { DataSource } from 'typeorm';
import Redis from 'ioredis';

/**
 * Outbox Worker (Stage 4 — Dual Mobility).
 *
 * Responsibilities:
 *   1. Poll outbox_events for TRIP_REQUESTED events (one instance only, Redis lock).
 *   2. For each event, claim a ride for an eligible driver via the P0 global active ride lock
 *      on driver_active_assignments.
 *   3. Update the trip status to ACCEPTED when a driver is assigned.
 *   4. Publish ride:requested Redis event so the driver app can pick up the new trip.
 *
 * HARD INVARIANT: the worker must never set `appliesToFare: true` or wire fare values
 * into `trips.fare` / `trips.credits_used`. All ETA/distance values are display-only.
 *
 * Redis key: `lock:outbox-worker` with TTL 55s and NX for single-instance guarantee.
 */
@Injectable()
export class OutboxWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OutboxWorker.name);
  private readonly redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
  });
  private timer?: NodeJS.Timeout;

  constructor(private readonly dataSource: DataSource) {}

  onModuleInit() {
    // Run every 5 seconds — fast enough for real-time ride assignment
    this.timer = setInterval(() => void this.tick(), 5_000);
    this.timer.unref?.();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.redis.disconnect();
  }

  async tick(): Promise<number> {
    // Single-instance guard: only one worker process should be running at a time.
    const got = await this.redis.set('lock:outbox-worker', '1', 'EX', 55, 'NX');
    if (!got) return 0; // another instance is running

    try {
      return await this.processBatch();
    } finally {
      // Always release the lock so another instance can pick it up
      await this.redis.del('lock:outbox-worker');
    }
  }

  /**
   * Process a batch of TRIP_REQUESTED events.
   * Returns the number of trips claimed/assigned.
   */
  async processBatch(): Promise<number> {
    let claimed = 0;

    // 1. Find TRIP_REQUESTED events older than 5 seconds (give a tiny window for the trip to be created)
    const events = await this.dataSource.query(`
      SELECT id, aggregate_id, payload, created_at
      FROM outbox_events
      WHERE event_type = 'TRIP_REQUESTED'
        AND created_at <= NOW() - INTERVAL '5 second'
      LIMIT 20
    `);

    for (const ev of events) {
      try {
        const payload = JSON.parse(ev.payload as string);
        const { idempotencyKey, serviceType, waypoints } = payload;

        if (!waypoints || waypoints.length < 2) {
          this.logger.warn(`TRIP_REQUESTED event ${ev.id} has invalid waypoints, skipping`);
          // mark as processed so we don't loop forever
          await this.dataSource.query(
            `UPDATE outbox_events SET processed_at = NOW() WHERE id = $1`,
            [ev.id],
          );
          continue;
        }

        // 2. Try to claim the ride for an eligible driver using the P0 global active ride lock.
        //    We pick a driver that is currently online/available.
        //    For simplicity, we pick the first available driver from a broad query.
        //    In production, this would be replaced by a proper availability service.
        const driverResult = await this.dataSource.query(
          `SELECT id, online_status, points_balance, role
           FROM drivers
           WHERE role = 'DRIVER' AND online_status = 'ONLINE'
           ORDER BY random()
           LIMIT 1`,
        );

        if (driverResult.length === 0) {
          this.logger.warn(`No online drivers available for TRIP_REQUESTED event ${ev.id}`);
          await this.dataSource.query(
            `UPDATE outbox_events SET processed_at = NOW() WHERE id = $1`,
            [ev.id],
          );
          continue;
        }

        const driver = driverResult[0];
        const driverId = driver.id;

        // 3. Claim the ride using the P0 lock (INSERT ... ON CONFLICT DO UPDATE on driver_active_assignments)
        const assignmentResult = await this.dataSource.query(
          `INSERT INTO driver_active_assignments (id, driver_id, trip_id, status, acquired_at)
           VALUES (gen_random_uuid(), $1::uuid, $2::uuid, 'ACTIVE', NOW())
           ON CONFLICT (driver_id, status = 'ACTIVE') DO UPDATE
           SET trip_id = EXCLUDED.trip_id,
               status = 'ACTIVE',
               acquired_at = NOW()
           RETURNING id`,
          [driverId, ev.aggregate_id],
        );

        if (assignmentResult.length === 0) {
          this.logger.warn(`Could not acquire ride lock for driver ${driverId} on trip ${ev.aggregate_id}`);
          await this.dataSource.query(
            `UPDATE outbox_events SET processed_at = NOW() WHERE id = $1`,
            [ev.id],
          );
          continue;
        }

        const assignmentId = assignmentResult[0].id;

        // 4. Update the trip status to ACCEPTED
        await this.dataSource.query(
          `UPDATE trips SET status = 'ACCEPTED', accepted_at = NOW() WHERE id = $1`,
          [ev.aggregate_id],
        );

        // 5. Publish ride:requested Redis event so the driver app picks up the new trip
        await this.redis.publish('ride:requested', JSON.stringify({
          tripId: ev.aggregate_id,
          assignmentId,
          driverId,
          serviceType,
        }));

        // 6. Mark the outbox event as processed
        await this.dataSource.query(
          `UPDATE outbox_events SET processed_at = NOW() WHERE id = $1`,
          [ev.id],
        );

        claimed++;
        this.logger.log(`Assigned trip ${ev.aggregate_id} to driver ${driverId} (assignment ${assignmentId})`);
      } catch (error: any) {
        this.logger.error(`Failed to process TRIP_REQUESTED event ${ev.id}: ${error.message}`);
        // Do NOT mark as processed on error — will be retried on next tick
      }
    }

    return claimed;
  }
}
