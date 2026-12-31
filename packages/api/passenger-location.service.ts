import {
  BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit, Optional,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import Redis from 'ioredis';
import { haversineMeters } from './route-deviation.service';
import { ServiceZoneService } from './service-zone.service';
import { ChangePickupDto } from './dtos';
import { hasOptionalConsent, setOptionalConsent } from './common/consent';

export const PICKUP_MAX_MOVE_M = 200;
export const PICKUP_MAX_CHANGES = 3;

const KEY_TTL_S = 120;
const SESSION_MAX_MS = 30 * 60_000;
const MIN_INTERVAL_MS = 3_000;
const MAX_AGE_MS = 60_000;
const MAX_ACCURACY_M = 100;
const EVENT_RETENTION_DAYS = 90;
const WAITING = ['ACCEPTED', 'DRIVER_ARRIVED'];
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export type LiveEndReason = 'STOPPED' | 'BOARDED' | 'CANCELLED' | 'COMPLETED' | 'REASSIGNED' | 'EXPIRED';
export type LiveCode =
  | 'NOT_ALLOWED' | 'CONSENT_REQUIRED' | 'STALE' | 'LOW_ACCURACY' | 'TOO_FAST' | 'ENDED' | 'DISABLED' | 'UNAVAILABLE';

export interface LiveUpdate { tripId: string; lat: number; lng: number; accuracyM: number; capturedAt: number }
/** What the assigned driver receives: a distance, never coordinates. */
export interface LiveView { tripId: string; state: 'ACTIVE' | 'PAUSED'; fromPickupM?: number; accuracyM?: number }
export interface LiveEnded { tripId: string; reason: LiveEndReason; driverId: string; passengerId: string }
export interface LiveResult { ok: boolean; code?: LiveCode; driverId?: string; view?: LiveView; ended?: LiveEnded }

interface WaitingTrip {
  id: string; passenger_id: string; driver_id: string | null; status: string; pickup_lat: number; pickup_lng: number;
}

// Compare and write in one step, so two phones or two API instances cannot store an older point over a newer one.
const UPDATE_LUA = `
local s = redis.call('HMGET', KEYS[1], 'driverId', 'startedAt', 'capturedAt', 'receivedAt')
if not s[1] then return 'ENDED' end
if s[1] ~= ARGV[1] then return 'REASSIGNED' end
local now = tonumber(ARGV[3])
local left = tonumber(s[2]) + tonumber(ARGV[7]) - now
if left <= 0 then return 'EXPIRED' end
if tonumber(ARGV[2]) <= tonumber(s[3] or '0') then return 'STALE' end
if now - tonumber(s[4] or '0') < tonumber(ARGV[8]) then return 'TOO_FAST' end
redis.call('HSET', KEYS[1], 'state', 'ACTIVE', 'capturedAt', ARGV[2], 'receivedAt', ARGV[3], 'lat', ARGV[4], 'lng', ARGV[5], 'accuracyM', ARGV[6])
redis.call('PEXPIRE', KEYS[1], math.min(left, tonumber(ARGV[9])))
return 'OK'`;

const PAUSE_LUA = `
if redis.call('HGET', KEYS[1], 'driverId') ~= ARGV[1] then return 0 end
redis.call('HSET', KEYS[1], 'state', 'PAUSED')
redis.call('HDEL', KEYS[1], 'lat', 'lng', 'accuracyM')
return 1`;

const END_LUA = `
local s = redis.call('HMGET', KEYS[1], 'driverId', 'passengerId')
if redis.call('DEL', KEYS[1]) == 0 then return false end
return s`;

/**
 * Helps an assigned driver and a waiting passenger find each other (docs/gpls/GPLS_TECHNICAL_BLUEPRINT.md).
 * The recipient is read from the database for every update, so a driver who lost the job gets nothing.
 */
@Injectable()
export class PassengerLocationService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PassengerLocationService.name);
  private readonly redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', { maxRetriesPerRequest: 2 });
  private sweep?: ReturnType<typeof setInterval>;

  constructor(
    private readonly dataSource: DataSource,
    @Optional() private readonly zones?: ServiceZoneService,
  ) {
    this.redis.on('error', (err) => this.logger.debug(`Redis: ${err.message}`));
  }

  onModuleInit() {
    this.sweep = setInterval(() => void this.deleteOldEvents(), 24 * 3600_000);
    this.sweep.unref?.();
    void this.deleteOldEvents();
  }

  onModuleDestroy() {
    if (this.sweep) clearInterval(this.sweep);
    this.redis.disconnect();
  }

  get liveEnabled() {
    return process.env.PASSENGER_LIVE_LOCATION_ENABLED === 'true';
  }

  private readonly query = (sql: string, params?: any[]) => this.dataSource.query(sql, params);

  // --- PICKUP CHANGE ---

  /** Moves the confirmed pickup a short way. Fare, distance, points and the assigned driver stay as they are. */
  async changePickup(tripId: string, passengerId: string, dto: ChangePickupDto) {
    const [trip] = UUID.test(tripId)
      ? await this.query('SELECT * FROM trips WHERE id = $1 AND passenger_id = $2', [tripId, passengerId])
      : [];
    if (!trip) throw new NotFoundException('ไม่พบการเดินทางของคุณ');
    if (trip.status !== 'ACCEPTED') {
      throw new ConflictException(
        trip.status === 'DRIVER_ARRIVED' ? 'คนขับถึงจุดรับแล้ว กรุณาแชตหรือโทรหาคนขับ' : 'เปลี่ยนจุดรับในขั้นตอนนี้ไม่ได้',
      );
    }
    if (dto.revision !== trip.pickup_revision) throw new ConflictException('จุดรับเพิ่งเปลี่ยนไป กรุณาตรวจสอบแล้วลองใหม่');
    if (trip.pickup_revision >= PICKUP_MAX_CHANGES) {
      throw new BadRequestException(`เปลี่ยนจุดรับครบ ${PICKUP_MAX_CHANGES} ครั้งแล้ว กรุณาแชตหรือโทรหาคนขับ`);
    }
    const first = trip.pickup_original || { lat: trip.pickup_lat, lng: trip.pickup_lng };
    const to = { lat: dto.lat, lng: dto.lng };
    if (haversineMeters(first, to) > PICKUP_MAX_MOVE_M) {
      throw new BadRequestException(`เลื่อนจุดรับได้ไม่เกิน ${PICKUP_MAX_MOVE_M} เมตรจากจุดเดิม`);
    }
    const zoneOf = (p: { lat: number; lng: number }) =>
      this.zones?.checkAvailability(p.lat, p.lng, trip.service_type)?.matchedZone?.id ?? null;
    if (zoneOf(first) !== zoneOf(to)) throw new BadRequestException('จุดรับใหม่อยู่นอกพื้นที่ให้บริการเดิม');

    // The database decides: a second tap, or the driver arriving at this moment, changes no row.
    const [rows] = await this.query(
      `UPDATE trips SET pickup_lat = $3, pickup_lng = $4, pickup_address = COALESCE($5, pickup_address), pickup_note = $6,
              pickup_original = COALESCE(pickup_original, jsonb_build_object('lat', pickup_lat, 'lng', pickup_lng)),
              pickup_revision = pickup_revision + 1
        WHERE id = $1 AND passenger_id = $2 AND status = 'ACCEPTED' AND pickup_revision = $7
        RETURNING driver_id, pickup_revision, pickup_lat, pickup_lng, pickup_address, pickup_note`,
      [tripId, passengerId, to.lat, to.lng, dto.address?.trim() || null, dto.note?.trim() || null, dto.revision],
    );
    const saved = rows[0];
    if (!saved) throw new ConflictException('สถานะการเดินทางเพิ่งเปลี่ยนไป กรุณาลองใหม่');

    const revision: number = saved.pickup_revision;
    const pickup = {
      lat: saved.pickup_lat, lng: saved.pickup_lng, address: saved.pickup_address, note: saved.pickup_note || null, revision,
    };
    await this.redis.hset(`trip:${tripId}`, 'pickupLat', to.lat, 'pickupLng', to.lng)
      .catch((e) => this.logger.warn(`Pickup of ${tripId} not mirrored: ${e?.message || e}`));
    await this.logEvent(tripId, passengerId, 'PICKUP_CHANGED');
    // The gateway tells the driver; a driver who misses it gets the new pickup with the restored job.
    const message = JSON.stringify({ tripId, driverId: saved.driver_id, passengerId, revision, pickup });
    const told = await this.redis.publish('ride:pickup-changed', message).then(() => true, (e) => {
      this.logger.error(`Pickup change of ${tripId} not announced: ${e?.message || e}`);
      return false;
    });
    return { success: true, pickup, revision, changesLeft: PICKUP_MAX_CHANGES - revision, driverNotified: told };
  }

  /** The driver saw the new pickup. Returns the passenger to tell, or null when this is not the current change. */
  async acknowledgePickup(tripId: string, driverId: string, revision: number): Promise<string | null> {
    if (!UUID.test(tripId) || !Number.isInteger(revision) || revision < 1) return null;
    const [trip] = await this.query(
      'SELECT passenger_id FROM trips WHERE id = $1 AND driver_id = $2 AND pickup_revision = $3', [tripId, driverId, revision],
    );
    if (!trip) return null;
    await this.redis.hset(`trip:${tripId}`, 'pickupAcked', revision).catch(() => undefined);
    return trip.passenger_id;
  }

  // --- LIVE SHARING ---

  async liveOptions(passengerId: string) {
    if (!this.liveEnabled) return { enabled: false, consented: false };
    const phone = await this.phoneOf(passengerId);
    return { enabled: true, consented: !!phone && (await hasOptionalConsent(this.query, phone, 'LIVE_LOCATION')) };
  }

  async withdrawConsent(passengerId: string): Promise<void> {
    const phone = await this.phoneOf(passengerId);
    if (!phone) throw new NotFoundException('ไม่พบบัญชีผู้ใช้');
    await setOptionalConsent(this.query, phone, 'LIVE_LOCATION', false);
    const [trip] = await this.query(
      `SELECT id FROM trips WHERE passenger_id = $1 AND status IN ('ACCEPTED', 'DRIVER_ARRIVED') LIMIT 1`, [passengerId],
    );
    const ended = trip && (await this.end(trip.id, 'STOPPED'));
    if (ended) await this.redis.publish('ride:live-ended', JSON.stringify(ended)).catch(() => undefined);
  }

  async start(tripId: string, passengerId: string, acceptConsent = false): Promise<LiveResult> {
    if (!this.liveEnabled) return { ok: false, code: 'DISABLED' };
    return this.guarded(async () => {
      const trip = await this.waitingTrip(tripId, passengerId);
      if ('code' in trip) return trip;
      const phone = await this.phoneOf(passengerId);
      if (!phone) return { ok: false, code: 'NOT_ALLOWED' };
      if (acceptConsent) await setOptionalConsent(this.query, phone, 'LIVE_LOCATION', true);
      else if (!(await hasOptionalConsent(this.query, phone, 'LIVE_LOCATION'))) return { ok: false, code: 'CONSENT_REQUIRED' };

      const key = this.key(trip.id);
      await this.redis.multi().del(key)
        .hset(key, { state: 'ACTIVE', driverId: trip.driver_id!, passengerId, startedAt: Date.now() })
        .expire(key, KEY_TTL_S).exec();
      await this.logEvent(trip.id, passengerId, 'LIVE_START');
      return { ok: true, driverId: trip.driver_id! };
    });
  }

  async update(data: LiveUpdate, passengerId: string): Promise<LiveResult> {
    if (!this.liveEnabled) return { ok: false, code: 'DISABLED' };
    const { lat, lng, accuracyM, capturedAt } = data || ({} as LiveUpdate);
    if (![lat, lng, accuracyM, capturedAt].every(Number.isFinite) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || accuracyM < 0) {
      return { ok: false, code: 'LOW_ACCURACY' };
    }
    if (accuracyM > MAX_ACCURACY_M) return { ok: false, code: 'LOW_ACCURACY' };
    if (Math.abs(Date.now() - capturedAt) > MAX_AGE_MS) return { ok: false, code: 'STALE' };
    return this.guarded(async () => {
      const trip = await this.waitingTrip(data.tripId, passengerId);
      if ('code' in trip) return trip;
      const result = await this.redis.eval(
        UPDATE_LUA, 1, this.key(trip.id),
        trip.driver_id!, capturedAt, Date.now(), lat, lng, Math.round(accuracyM), SESSION_MAX_MS, MIN_INTERVAL_MS, KEY_TTL_S * 1000,
      );
      if (result === 'REASSIGNED' || result === 'EXPIRED') {
        return { ok: false, code: 'ENDED', ended: (await this.end(trip.id, result)) || undefined };
      }
      if (result !== 'OK') return { ok: false, code: result as LiveCode };
      const metres = haversineMeters({ lat: trip.pickup_lat, lng: trip.pickup_lng }, { lat, lng });
      return {
        ok: true,
        driverId: trip.driver_id!,
        view: { tripId: trip.id, state: 'ACTIVE', fromPickupM: Math.round(metres / 5) * 5, accuracyM: Math.round(accuracyM) },
      };
    });
  }

  async pause(tripId: string, passengerId: string): Promise<LiveResult> {
    return this.guarded(async () => {
      const trip = await this.waitingTrip(tripId, passengerId);
      if ('code' in trip) return trip;
      const paused = await this.redis.eval(PAUSE_LUA, 1, this.key(trip.id), trip.driver_id!);
      return paused
        ? { ok: true, driverId: trip.driver_id!, view: { tripId: trip.id, state: 'PAUSED' } }
        : { ok: false, code: 'ENDED' };
    });
  }

  async stop(tripId: string, passengerId: string): Promise<LiveResult> {
    return this.guarded(async () => {
      const [own] = UUID.test(tripId)
        ? await this.query('SELECT id FROM trips WHERE id = $1 AND passenger_id = $2', [tripId, passengerId]) : [];
      if (!own) return { ok: false, code: 'NOT_ALLOWED' };
      return { ok: true, ended: (await this.end(tripId, 'STOPPED')) || undefined };
    });
  }

  /** Forgets the position. Returns whom to tell, or null when nothing was shared; only one caller gets an answer. */
  async end(tripId: string, reason: LiveEndReason): Promise<LiveEnded | null> {
    const ids = (await this.redis.eval(END_LUA, 1, this.key(tripId))) as [string, string] | null;
    if (!ids) return null;
    await this.logEvent(tripId, reason === 'STOPPED' ? ids[1] : null, 'LIVE_END', reason);
    return { tripId, reason, driverId: ids[0], passengerId: ids[1] };
  }

  // --- HELPERS ---

  private key(tripId: string) {
    return `trip:${tripId}:pax-live`;
  }

  private async guarded(work: () => Promise<LiveResult>): Promise<LiveResult> {
    try {
      return await work();
    } catch (err: any) {
      this.logger.warn(`Live sharing unavailable: ${err?.message || err}`);
      return { ok: false, code: 'UNAVAILABLE' };
    }
  }

  /** The passenger's own trip with a driver on the way. The answer is the same for "no such trip" and "not yours". */
  private async waitingTrip(tripId: string, passengerId: string): Promise<WaitingTrip | LiveResult & { code: LiveCode }> {
    if (typeof tripId !== 'string' || !UUID.test(tripId)) return { ok: false, code: 'NOT_ALLOWED' };
    const [trip] = await this.query(
      'SELECT id, passenger_id, driver_id, status, pickup_lat, pickup_lng FROM trips WHERE id = $1', [tripId],
    );
    if (!trip || trip.passenger_id !== passengerId) {
      if (await this.redis.set(`pax-live:denied:${passengerId}:${tripId}`, '1', 'EX', 60, 'NX')) {
        await this.logEvent(tripId, passengerId, 'ACCESS_DENIED');
      }
      return { ok: false, code: 'NOT_ALLOWED' };
    }
    if (!WAITING.includes(trip.status) || !trip.driver_id) {
      const reason: LiveEndReason =
        trip.status === 'IN_PROGRESS' ? 'BOARDED' : trip.status === 'COMPLETED' ? 'COMPLETED' : 'CANCELLED';
      return { ok: false, code: 'ENDED', ended: (await this.end(tripId, reason)) || undefined };
    }
    return trip;
  }

  private async phoneOf(passengerId: string): Promise<string | null> {
    const [row] = await this.query('SELECT phone FROM passengers WHERE id = $1', [passengerId]);
    return row?.phone || null;
  }

  /** Never holds coordinates. A failed log line must not stop the ride. */
  private async logEvent(tripId: string, actorId: string | null, event: string, reason?: string) {
    await this.query(
      'INSERT INTO trip_location_events (trip_id, actor_id, event, reason) VALUES ($1, $2, $3, $4)',
      [tripId, actorId, event, reason || null],
    ).catch((err) => this.logger.warn(`Event ${event} not recorded: ${err?.message || err}`));
  }

  async deleteOldEvents() {
    await this.query(`DELETE FROM trip_location_events WHERE created_at < NOW() - INTERVAL '${EVENT_RETENTION_DAYS} days'`)
      .catch((err) => this.logger.warn(`Old location events not deleted: ${err?.message || err}`));
  }
}
