import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { DataSource } from 'typeorm';
import Redis from 'ioredis';

/**
 * Wakes advance bookings (status SCHEDULED) so they are dispatched in time.
 * Every minute, on one instance only (Redis lock):
 *  1. Activate: SCHEDULED trips due within SCHEDULED_RIDE_LEAD_MINUTES (15) -> SEARCHING and dispatch.
 *     A trip booked for a preferred driver waits until SCHEDULED_RIDE_PREFERRED_LEAD_MINUTES (5);
 *     if that driver has not accepted by then, it is opened to every driver.
 *  2. Re-dispatch: still SEARCHING scheduled trips are offered again every 2 minutes.
 *  3. Expire: still SEARCHING 10 minutes after the booked time -> TIMEOUT_NO_DRIVER.
 * SCHEDULED_RIDE_WORKER=false turns it off.
 */
@Injectable()
export class ScheduledRideWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ScheduledRideWorker.name);
  private readonly redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', { lazyConnect: true, maxRetriesPerRequest: 1 });
  private timer?: NodeJS.Timeout;

  constructor(private readonly dataSource: DataSource) {}

  onModuleInit() {
    if (process.env.SCHEDULED_RIDE_WORKER === 'false') return;
    this.timer = setInterval(() => void this.tick(), 60_000);
    this.timer.unref?.();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.redis.disconnect();
  }

  async tick(): Promise<{ activated: number; redispatched: number; expired: number }> {
    const result = { activated: 0, redispatched: 0, expired: 0 };
    try {
      const got = await this.redis.set('lock:scheduled-ride-worker', '1', 'EX', 55, 'NX');
      if (!got) return result;
      const lead = parseInt(process.env.SCHEDULED_RIDE_LEAD_MINUTES || '15', 10) || 15;
      const preferredLead = parseInt(process.env.SCHEDULED_RIDE_PREFERRED_LEAD_MINUTES || '5', 10) || 5;

      // 1. Activate due bookings (atomic status change, so two runs cannot double-dispatch).
      const activated: Array<{ id: string }> = await this.dataSource.query(
        `UPDATE trips SET status = 'SEARCHING', preferred_driver_id = NULL
          WHERE status = 'SCHEDULED' AND scheduled_at IS NOT NULL
            AND scheduled_at <= NOW() + (CASE WHEN preferred_driver_id IS NULL THEN $1::int ELSE $2::int END) * INTERVAL '1 minute'
        RETURNING id`,
        [lead, preferredLead],
      ).then(normalizeRows);
      for (const { id } of activated) {
        await this.redis.hset(`trip:${id}`, 'status', 'SEARCHING', 'preferredDriverId', '');
        await this.redis.set(`sched:redispatch:${id}`, '1', 'EX', 120);
        await this.redis.publish('ride:requested', JSON.stringify(id));
        this.logger.log(`Scheduled trip ${id} activated for dispatch`);
      }
      result.activated = activated.length;

      // 2. Offer still-unassigned scheduled trips again every 2 minutes.
      const searching: Array<{ id: string }> = await this.dataSource.query(
        `SELECT id FROM trips WHERE status = 'SEARCHING' AND scheduled_at IS NOT NULL
            AND scheduled_at > NOW() - INTERVAL '10 minutes'`,
      );
      for (const { id } of searching) {
        if (await this.redis.set(`sched:redispatch:${id}`, '1', 'EX', 120, 'NX')) {
          await this.redis.publish('ride:requested', JSON.stringify(id));
          result.redispatched++;
        }
      }

      // 3. Give up 10 minutes after the booked time.
      const expired: Array<{ id: string }> = await this.dataSource.query(
        `UPDATE trips SET status = 'TIMEOUT_NO_DRIVER'
          WHERE status = 'SEARCHING' AND scheduled_at IS NOT NULL AND scheduled_at <= NOW() - INTERVAL '10 minutes'
        RETURNING id`,
      ).then(normalizeRows);
      for (const { id } of expired) {
        await this.redis.hset(`trip:${id}`, 'status', 'TIMEOUT_NO_DRIVER');
        this.logger.warn(`Scheduled trip ${id} expired without a driver`);
      }
      result.expired = expired.length;
    } catch (err: any) {
      this.logger.error(`Scheduled ride tick failed: ${err?.message || err}`);
    }
    return result;
  }
}

/** pg returns [rows, count] for UPDATE ... RETURNING through TypeORM; SELECT returns rows. */
function normalizeRows(res: any): Array<{ id: string }> {
  if (Array.isArray(res) && Array.isArray(res[0])) return res[0];
  return Array.isArray(res) ? res : [];
}
