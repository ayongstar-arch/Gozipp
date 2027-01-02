import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { DataSource } from 'typeorm';
import { MAX_DAYS_PER_REDEEM, PASS_RULES, passengerPassEnabled } from './payments/pass-packages';

export type RideAccess = 'PASS' | 'FREE';
export type PassGrantSource = 'PURCHASE' | 'POINTS' | 'ADMIN' | 'REFERRAL' | 'SHARE';
type Runner = { query: (sql: string, params?: any[]) => Promise<any> };

/** Each passenger keeps the trial length that was in force when they signed up, whatever admins set later. */
const TRIAL_END = `(p.created_at + make_interval(days => COALESCE(
  (SELECT r.days FROM pass_trial_rules r WHERE r.effective_from <= p.created_at ORDER BY r.effective_from DESC, r.id DESC LIMIT 1),
  ${PASS_RULES.trialDays})))`;
const MONTH_START = `(date_trunc('month', NOW() AT TIME ZONE 'Asia/Bangkok') AT TIME ZONE 'Asia/Bangkok')`;
/** A ride is reserved just before its trip row is saved; a reservation whose trip never appeared lapses. */
const PENDING_SAVE = `(t.id IS NULL AND a.created_at > NOW() - INTERVAL '1 minute')`;
const FREE_USED = `SELECT COUNT(*)::int FROM passenger_ride_access a LEFT JOIN trips t ON t.id = a.trip_id
   WHERE a.passenger_id = $1 AND a.access_type = 'FREE' AND a.created_at >= ${MONTH_START}
     AND (${PENDING_SAVE} OR t.status::text NOT IN ('CANCELLED', 'TIMEOUT_NO_DRIVER'))`;

/** Serialises everything that reads or changes one passenger's pass. Must run inside a transaction. */
async function lockPass(runner: Runner, passengerId: string) {
  await runner.query(
    `INSERT INTO passenger_pass_state (passenger_id) VALUES ($1) ON CONFLICT (passenger_id) DO NOTHING`,
    [passengerId],
  );
  await runner.query(`SELECT 1 FROM passenger_pass_state WHERE passenger_id = $1 FOR UPDATE`, [passengerId]);
}

/**
 * Adds days after whatever the passenger already has (trial included). Runs in the caller's transaction,
 * so payment status and days commit together; reference_id makes a repeated call a no-op (returns false).
 */
export async function grantPassDays(
  runner: Runner,
  g: {
    passengerId: string; days: number; source: PassGrantSource; packageId?: string | null; referenceId: string;
    note?: string; actor?: string;
  },
): Promise<boolean> {
  if (!Number.isInteger(g.days) || g.days <= 0) throw new Error(`Invalid pass days for ${g.referenceId}`);
  await lockPass(runner, g.passengerId);
  const rows = await runner.query(
    `INSERT INTO passenger_pass_grants (passenger_id, source, package_id, days, reference_id, starts_at, ends_at, note, created_by)
     SELECT $1::uuid, $2, $3, $4::int, $5, b.start_at, b.start_at + make_interval(days => $4::int), $6, $7
       FROM (SELECT GREATEST(NOW(), s.expires_at, ${TRIAL_END}) AS start_at
               FROM passenger_pass_state s LEFT JOIN passengers p ON p.id = s.passenger_id
              WHERE s.passenger_id = $1::uuid) b
     ON CONFLICT (reference_id) DO NOTHING
     RETURNING ends_at`,
    [g.passengerId, g.source, g.packageId ?? null, g.days, g.referenceId, g.note ?? null, g.actor ?? null],
  );
  if (!rows.length) return false;
  await runner.query(
    `UPDATE passenger_pass_state SET expires_at = $2, updated_at = NOW() WHERE passenger_id = $1`,
    [g.passengerId, rows[0].ends_at],
  );
  return true;
}

/**
 * Takes days back from the end of the pass; the expiry never moves into the past. Runs in the caller's
 * transaction. 'repeated' = this referenceId was already applied, 'none' = there were no days left to take.
 */
export async function takeBackPassDays(
  runner: Runner,
  t: { passengerId: string; days: number; referenceId: string; note: string; actor: string },
): Promise<'taken' | 'repeated' | 'none'> {
  if (!Number.isInteger(t.days) || t.days <= 0) throw new Error(`Invalid pass days for ${t.referenceId}`);
  await lockPass(runner, t.passengerId);
  const [done] = await runner.query(`SELECT 1 FROM passenger_pass_grants WHERE reference_id = $1`, [t.referenceId]);
  if (done) return 'repeated';
  const [state] = await runner.query(
    `INSERT INTO passenger_pass_grants (passenger_id, source, days, reference_id, starts_at, ends_at, note, created_by)
     SELECT passenger_id, 'ADMIN', $2::int, $3, expires_at,
            GREATEST(NOW(), expires_at + make_interval(days => $2::int)), $4, $5
       FROM passenger_pass_state WHERE passenger_id = $1 AND expires_at > NOW()
     RETURNING ends_at`,
    [t.passengerId, -t.days, t.referenceId, t.note, t.actor],
  );
  if (!state) return 'none';
  await runner.query(
    `UPDATE passenger_pass_state SET expires_at = $2, updated_at = NOW() WHERE passenger_id = $1`,
    [t.passengerId, state.ends_at],
  );
  return 'taken';
}

export interface PassPackage {
  id: string;
  name: string;
  amountBaht: number;
  days: number;
  tagline: string;
  recommended: boolean;
  active: boolean;
  sortOrder: number;
}
export type PassPackageInput = Omit<PassPackage, 'id'>;

const PACKAGE_COLUMNS = `id, name, amount_baht AS "amountBaht", days, tagline, recommended, active, sort_order AS "sortOrder"`;

/** Packages on sale, in display order. `all` adds the ones admins have closed. */
export const readPassPackages = (runner: Runner, all = false): Promise<PassPackage[]> =>
  runner.query(
    `SELECT ${PACKAGE_COLUMNS} FROM pass_packages WHERE active OR $1::boolean ORDER BY active DESC, sort_order, amount_baht, id`,
    [all],
  );

/** Free days a passenger signing up right now gets. 0 = no trial. */
export const readTrialDays = async (runner: Runner): Promise<number> => {
  const [row] = await runner.query(
    `SELECT days FROM pass_trial_rules WHERE effective_from <= NOW() ORDER BY effective_from DESC, id DESC LIMIT 1`,
  );
  return row ? Number(row.days) : PASS_RULES.trialDays;
};

export interface PointOffer {
  name: string;
  points: number;
  days: number;
  active: boolean;
  /** Last day of the promotion (YYYY-MM-DD, Bangkok), or null for no end. */
  endsOn: string | null;
}

const readPointOffer = async (runner: Runner): Promise<(PointOffer & { running: boolean }) | null> => {
  const [row] = await runner.query(
    `SELECT name, points, days, active, to_char(ends_on, 'YYYY-MM-DD') AS "endsOn",
            active AND (ends_on IS NULL OR ends_on >= (NOW() AT TIME ZONE 'Asia/Bangkok')::date) AS running
       FROM pass_point_offer WHERE id = 1`,
  );
  return row ?? null;
};

/** The rate passengers get right now: the admin's promotion while it runs, otherwise the normal rate. */
export async function currentPointRate(runner: Runner) {
  const offer = await readPointOffer(runner);
  return offer?.running
    ? { points: offer.points, days: offer.days, promoName: offer.name, endsOn: offer.endsOn }
    : { points: PASS_RULES.pointsPerDay, days: 1, promoName: null, endsOn: null };
}

@Injectable()
export class PassengerPassService {
  private readonly logger = new Logger(PassengerPassService.name);

  constructor(private readonly dataSource: DataSource) {}

  async getStatus(passengerId: string) {
    if (!passengerPassEnabled()) return { enabled: false as const };
    const [r] = await this.dataSource.query(
      `SELECT e.expires_at, e.expires_at > NOW() AS active,
              CEIL(EXTRACT(EPOCH FROM (e.expires_at - NOW())) / 86400)::int AS days_left,
              COALESCE(s.expires_at <= NOW(), TRUE) AND COALESCE(${TRIAL_END} > NOW(), FALSE) AS on_trial,
              (${FREE_USED}) AS free_used,
              COALESCE((SELECT point_balance FROM wallet WHERE passenger_id = $1), 0) AS points
         FROM passengers p
         LEFT JOIN passenger_pass_state s ON s.passenger_id = p.id
         CROSS JOIN LATERAL (SELECT GREATEST(s.expires_at, ${TRIAL_END}) AS expires_at) e
        WHERE p.id = $1`,
      [passengerId],
    );
    return {
      enabled: true as const,
      active: Boolean(r?.active),
      onTrial: Boolean(r?.on_trial),
      expiresAt: r?.expires_at ?? null,
      daysLeft: r?.active ? Number(r.days_left) : 0,
      freeRidesLeft: Math.max(0, PASS_RULES.freeRidesPerMonth - (Number(r?.free_used) || 0)),
      freeRidesPerMonth: PASS_RULES.freeRidesPerMonth,
      points: Math.max(0, Math.floor(Number(r?.points) || 0)),
      pointRate: { ...(await currentPointRate(this.dataSource)), maxDaysPerRedeem: MAX_DAYS_PER_REDEEM },
      trialDays: await readTrialDays(this.dataSource),
      packages: await readPassPackages(this.dataSource),
    };
  }

  private async inTransaction<T>(work: (runner: Runner) => Promise<T>): Promise<T> {
    const runner = this.dataSource.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    try {
      const result = await work(runner);
      await runner.commitTransaction();
      return result;
    } catch (err) {
      await runner.rollbackTransaction();
      throw err;
    } finally {
      await runner.release();
    }
  }

  /** Reward days (referral, share). False when this referenceId was already rewarded. */
  async reward(passengerId: string, days: number, source: 'REFERRAL' | 'SHARE', referenceId: string, note: string) {
    return this.inTransaction((runner) => grantPassDays(runner, { passengerId, days, source, referenceId, note }));
  }

  /**
   * Staff add (or, with negative days, take back) days. A repeated referenceId changes nothing.
   * Trial days follow the sign-up date and cannot be taken back; an expiry never moves into the past.
   */
  async adminAdjustDays(a: { passengerId: string; days: number; reason: string; actor: string; referenceId: string }) {
    if (!passengerPassEnabled()) throw new BadRequestException('GOZIPP Pass ยังไม่เปิดให้บริการ');
    if (!Number.isInteger(a.days) || a.days === 0 || Math.abs(a.days) > 365) {
      throw new BadRequestException('จำนวนวันต้องเป็นเลขจำนวนเต็ม 1–365 (ใส่ค่าลบเพื่อหัก)');
    }
    if (!a.reason?.trim()) throw new BadRequestException('กรุณาระบุเหตุผล');
    const applied = await this.inTransaction(async (runner) => {
      const [passenger] = await runner.query(`SELECT 1 FROM passengers WHERE id = $1`, [a.passengerId]);
      if (!passenger) throw new BadRequestException('ไม่พบข้อมูลผู้โดยสาร');
      if (a.days > 0) return grantPassDays(runner, { ...a, source: 'ADMIN', note: a.reason });

      const result = await takeBackPassDays(runner, { ...a, days: -a.days, note: a.reason });
      if (result === 'none') throw new BadRequestException('ผู้โดยสารไม่มีวันใช้งานที่หักได้ (วันทดลองใช้หักไม่ได้)');
      return result === 'taken';
    });
    return { success: true, applied, pass: await this.getStatus(a.passengerId) };
  }

  /** Days left for a page of passengers in the admin directory. */
  async getSummaries(passengerIds: string[]) {
    if (!passengerPassEnabled() || !passengerIds.length) return new Map<string, any>();
    const rows = await this.dataSource.query(
      `SELECT p.id, e.expires_at, e.expires_at > NOW() AS active,
              CEIL(EXTRACT(EPOCH FROM (e.expires_at - NOW())) / 86400)::int AS days_left,
              COALESCE(s.expires_at <= NOW(), TRUE) AND ${TRIAL_END} > NOW() AS on_trial
         FROM passengers p
         LEFT JOIN passenger_pass_state s ON s.passenger_id = p.id
         CROSS JOIN LATERAL (SELECT GREATEST(s.expires_at, ${TRIAL_END}) AS expires_at) e
        WHERE p.id = ANY($1::uuid[])`,
      [passengerIds],
    );
    return new Map<string, any>(rows.map((r: any) => [r.id, {
      active: Boolean(r.active),
      onTrial: Boolean(r.on_trial),
      daysLeft: r.active ? Number(r.days_left) : 0,
      expiresAt: r.expires_at,
    }]));
  }

  /** How rides were covered, for the admin ledger. */
  async getRideAccess(tripIds: string[]) {
    if (!tripIds.length) return new Map<string, RideAccess>();
    const rows = await this.dataSource.query(
      `SELECT trip_id, access_type FROM passenger_ride_access WHERE trip_id = ANY($1::uuid[])`,
      [tripIds],
    );
    return new Map<string, RideAccess>(rows.map((r: any) => [r.trip_id, r.access_type]));
  }

  /** Money received for passes, on one Bangkok calendar day (YYYY-MM-DD) or in total. */
  async getSalesBaht(day?: string): Promise<number> {
    const [r] = await this.dataSource.query(
      `SELECT COALESCE(SUM(amount_baht), 0) AS baht FROM payment_transactions
        WHERE pass_package_id IS NOT NULL AND status = 'CONFIRMED'
          AND ($1::date IS NULL OR (COALESCE(confirmed_at, created_at) AT TIME ZONE 'Asia/Bangkok')::date = $1::date)`,
      [day ?? null],
    );
    return Number(r?.baht) || 0;
  }

  async getAdminOverview() {
    if (!passengerPassEnabled()) return { enabled: false as const };
    const [[members], [sales], byPackage, granted, allPackages] = await Promise.all([
      this.dataSource.query(
        `SELECT COUNT(*) FILTER (WHERE s.expires_at > NOW())::int AS with_pass,
                COUNT(*) FILTER (WHERE COALESCE(s.expires_at <= NOW(), TRUE) AND ${TRIAL_END} > NOW())::int AS on_trial,
                COUNT(*) FILTER (WHERE GREATEST(s.expires_at, ${TRIAL_END}) <= NOW())::int AS expired
           FROM passengers p LEFT JOIN passenger_pass_state s ON s.passenger_id = p.id`,
      ),
      this.dataSource.query(
        `SELECT COALESCE(SUM(amount_baht), 0) AS total,
                COALESCE(SUM(amount_baht) FILTER (WHERE at >= NOW() - INTERVAL '30 days'), 0) AS last30,
                COALESCE(SUM(amount_baht) FILTER (
                  WHERE (at AT TIME ZONE 'Asia/Bangkok')::date = (NOW() AT TIME ZONE 'Asia/Bangkok')::date), 0) AS today
           FROM (SELECT amount_baht, COALESCE(confirmed_at, created_at) AS at FROM payment_transactions
                  WHERE pass_package_id IS NOT NULL AND status = 'CONFIRMED') x`,
      ),
      this.dataSource.query(
        `SELECT pass_package_id AS id, COUNT(*)::int AS sold, SUM(amount_baht) AS baht FROM payment_transactions
          WHERE pass_package_id IS NOT NULL AND status = 'CONFIRMED'
            AND COALESCE(confirmed_at, created_at) >= NOW() - INTERVAL '30 days'
          GROUP BY pass_package_id`,
      ),
      this.dataSource.query(
        `SELECT source, SUM(days)::int AS days FROM passenger_pass_grants
          WHERE created_at >= NOW() - INTERVAL '30 days' GROUP BY source`,
      ),
      readPassPackages(this.dataSource, true),
    ]);
    const daysBySource = Object.fromEntries(granted.map((g: any) => [g.source, Number(g.days)]));
    return {
      enabled: true as const,
      members: { withPass: members.with_pass, onTrial: members.on_trial, expired: members.expired },
      salesBaht: { today: Number(sales.today), last30Days: Number(sales.last30), total: Number(sales.total) },
      packages: allPackages.map((p) => {
        const row = byPackage.find((b: any) => b.id === p.id);
        return { ...p, sold30Days: row?.sold ?? 0, baht30Days: Number(row?.baht) || 0 };
      }),
      days30Days: {
        purchased: daysBySource.PURCHASE ?? 0,
        converted: daysBySource.POINTS ?? 0,
        staff: daysBySource.ADMIN ?? 0,
        rewards: (daysBySource.REFERRAL ?? 0) + (daysBySource.SHARE ?? 0),
      },
      rules: { ...PASS_RULES, trialDays: await readTrialDays(this.dataSource) },
    };
  }

  /** The promotion as admins edit it, plus the rate that applies right now. */
  async getPointOffer() {
    return { offer: await readPointOffer(this.dataSource), current: await currentPointRate(this.dataSource) };
  }

  async savePointOffer(input: PointOffer, actor: string) {
    const name = input.name.trim();
    if (!name) throw new BadRequestException('กรุณาระบุชื่อโปรโมชั่น');
    return this.inTransaction(async (runner) => {
      const before = await readPointOffer(runner);
      await runner.query(
        `INSERT INTO pass_point_offer (id, name, points, days, active, ends_on, updated_by, updated_at)
         VALUES (1, $1, $2, $3, $4, $5::date, $6, NOW())
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, points = EXCLUDED.points, days = EXCLUDED.days,
           active = EXCLUDED.active, ends_on = EXCLUDED.ends_on, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
        [name, input.points, input.days, input.active, input.endsOn || null, actor],
      );
      const after = (await readPointOffer(runner))!;
      if (after.active && !after.running) throw new BadRequestException('วันสิ้นสุดโปรโมชั่นผ่านไปแล้ว');
      return { before, after };
    });
  }

  /** What is on sale. Public: it holds prices only, nothing about any passenger. */
  async getCatalog() {
    if (!passengerPassEnabled()) return { enabled: false as const };
    return { enabled: true as const, trialDays: await readTrialDays(this.dataSource), packages: await readPassPackages(this.dataSource) };
  }

  /** Applies to sign-ups from now on. Rows are only ever added, so earlier passengers' trials cannot move. */
  async saveTrialDays(days: number, actor: string) {
    return this.inTransaction(async (runner) => {
      await runner.query(`LOCK TABLE pass_trial_rules IN SHARE ROW EXCLUSIVE MODE`);
      const before = await readTrialDays(runner);
      if (before !== days) {
        await runner.query(
          `INSERT INTO pass_trial_rules (days, effective_from, updated_by) VALUES ($1, clock_timestamp(), $2)`,
          [days, actor],
        );
      }
      return { before, after: days };
    });
  }

  /**
   * Creates (id null) or edits a package. Payments keep the price and days they were created with,
   * so this only affects purchases started afterwards. Packages are closed, never deleted.
   */
  async savePackage(id: string | null, input: PassPackageInput, actor: string) {
    return this.inTransaction(async (runner) => {
      // One edit at a time, so "at least one on sale" and "one recommended" hold for parallel edits too.
      await runner.query(`LOCK TABLE pass_packages IN SHARE ROW EXCLUSIVE MODE`);
      const packages = await readPassPackages(runner, true);
      const before = id === null ? null : packages.find((p) => p.id === id);
      if (before === undefined) throw new BadRequestException('ไม่พบแพ็กเกจนี้');
      const name = input.name.trim();
      if (!name) throw new BadRequestException('กรุณาระบุชื่อแพ็กเกจ');
      const others = packages.filter((p) => p.id !== id);
      if (input.active && others.some((p) => p.active && p.name.toLowerCase() === name.toLowerCase())) {
        throw new BadRequestException('มีแพ็กเกจชื่อนี้เปิดขายอยู่แล้ว');
      }
      if (!input.active && !others.some((p) => p.active)) {
        throw new BadRequestException('ต้องมีแพ็กเกจเปิดขายอย่างน้อย 1 รายการ');
      }
      const recommended = input.recommended && input.active;
      if (recommended) await runner.query(`UPDATE pass_packages SET recommended = FALSE WHERE recommended`);
      const [after] = await runner.query(
        `INSERT INTO pass_packages (id, name, amount_baht, days, tagline, recommended, active, sort_order, updated_by, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW())
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, amount_baht = EXCLUDED.amount_baht, days = EXCLUDED.days,
           tagline = EXCLUDED.tagline, recommended = EXCLUDED.recommended, active = EXCLUDED.active,
           sort_order = EXCLUDED.sort_order, updated_by = EXCLUDED.updated_by, updated_at = NOW()
         RETURNING ${PACKAGE_COLUMNS}`,
        [id ?? `PK-${randomBytes(5).toString('hex')}`, name, input.amountBaht, input.days, input.tagline.trim(),
          recommended, input.active, input.sortOrder, actor],
      );
      return { before, after: after as PassPackage };
    });
  }

  /**
   * Decides, once, whether this passenger may request a ride now, and records how it is covered.
   * The row lock means parallel requests cannot share the last free ride or exceed the ride limits.
   */
  async authorizeRide(passengerId: string, tripId: string, isScheduled: boolean): Promise<RideAccess> {
    const runner = this.dataSource.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    try {
      await lockPass(runner, passengerId);
      const [r] = await runner.query(
        `SELECT
           COALESCE((SELECT GREATEST(s.expires_at, ${TRIAL_END}) > NOW()
                       FROM passenger_pass_state s LEFT JOIN passengers p ON p.id = s.passenger_id
                      WHERE s.passenger_id = $1), FALSE) AS has_pass,
           (${FREE_USED}) AS free_used,
           (SELECT COUNT(*)::int FROM passenger_ride_access a LEFT JOIN trips t ON t.id = a.trip_id
             WHERE a.passenger_id = $1 AND a.created_at > NOW() - INTERVAL '30 days'
               AND ((${PENDING_SAVE} AND NOT a.is_scheduled)
                 OR (t.status::text IN ('SEARCHING', 'ACCEPTED', 'DRIVER_ARRIVED', 'IN_PROGRESS')
                     AND COALESCE(t.scheduled_at, t.requested_at) > NOW() - INTERVAL '12 hours'))) AS active_rides,
           (SELECT COUNT(*)::int FROM passenger_ride_access a LEFT JOIN trips t ON t.id = a.trip_id
             WHERE a.passenger_id = $1
               AND ((${PENDING_SAVE} AND a.is_scheduled) OR t.status::text = 'SCHEDULED')) AS scheduled_rides,
           (SELECT COUNT(*)::int FROM trips t
             WHERE t.passenger_id = $1 AND t.cancel_reason = 'PASSENGER_CANCELLED'
               AND t.cancelled_at > NOW() - make_interval(mins => ${PASS_RULES.cancelWindowMinutes})) AS recent_cancels`,
        [passengerId],
      );
      if (r.recent_cancels >= PASS_RULES.cancelLimit) {
        throw new BadRequestException('คุณยกเลิกการเรียกรถหลายครั้งติดกัน กรุณารอสักครู่แล้วลองใหม่ภายใน 1 ชั่วโมง');
      }
      if (!isScheduled && r.active_rides > 0) {
        throw new BadRequestException('คุณมีการเดินทางที่กำลังดำเนินการอยู่ กรุณาจบหรือยกเลิกก่อนเรียกคันใหม่');
      }
      if (isScheduled && r.scheduled_rides >= PASS_RULES.maxScheduledRides) {
        throw new BadRequestException(`นัดหมายล่วงหน้าได้พร้อมกันไม่เกิน ${PASS_RULES.maxScheduledRides} เที่ยว`);
      }
      if (!r.has_pass && r.free_used >= PASS_RULES.freeRidesPerMonth) {
        throw new BadRequestException('วันใช้งานหมดแล้ว และใช้เที่ยวฟรีของเดือนนี้ครบแล้ว กรุณาซื้อ GOZIPP Pass เพื่อเรียกรถ');
      }
      const access: RideAccess = r.has_pass ? 'PASS' : 'FREE';
      await runner.query(
        `INSERT INTO passenger_ride_access (trip_id, passenger_id, access_type, is_scheduled) VALUES ($1, $2, $3, $4)`,
        [tripId, passengerId, access, isScheduled],
      );
      await runner.commitTransaction();
      return access;
    } catch (err: any) {
      await runner.rollbackTransaction();
      if (err instanceof BadRequestException) throw err;
      this.logger.error(`Pass check failed for ${passengerId}: ${err?.message || err}`);
      throw new BadRequestException('ตรวจสอบวันใช้งานไม่สำเร็จ กรุณาลองใหม่อีกครั้ง');
    } finally {
      await runner.release();
    }
  }

  /** Passengers whose bought days end soon; each expiry date is handed out once. */
  async claimExpiryReminders(limit = 100): Promise<{ passengerId: string; onTrial: boolean }[]> {
    if (!passengerPassEnabled()) return [];
    // The trial lives on passengers.created_at, so a passenger who never got extra days may have no state row yet.
    const rows = await this.dataSource.query(
      `WITH due AS (
         SELECT p.id, e.ends_at, COALESCE(s.expires_at <= NOW(), TRUE) AS on_trial
           FROM passengers p
           LEFT JOIN passenger_pass_state s ON s.passenger_id = p.id
           CROSS JOIN LATERAL (SELECT GREATEST(s.expires_at, ${TRIAL_END}) AS ends_at) e
          WHERE e.ends_at > NOW() AND e.ends_at <= NOW() + make_interval(hours => ${PASS_RULES.remindHoursBefore})
            AND s.reminded_for IS DISTINCT FROM e.ends_at
          ORDER BY e.ends_at LIMIT $1
       ), claimed AS (
         INSERT INTO passenger_pass_state (passenger_id, reminded_for) SELECT id, ends_at FROM due
         ON CONFLICT (passenger_id) DO UPDATE SET reminded_for = EXCLUDED.reminded_for
         RETURNING passenger_id
       ) SELECT d.id, d.on_trial FROM due d JOIN claimed c ON c.passenger_id = d.id`,
      [limit],
    );
    return rows.map((r: any) => ({ passengerId: r.id, onTrial: Boolean(r.on_trial) }));
  }
}
