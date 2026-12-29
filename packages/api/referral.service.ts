import { Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import Redis from 'ioredis';
import { isDriverReferralCode, newDriverReferralCode, normalizeReferralCode, withNewReferralCode } from './common/referral-code';
import { readDriverReferralPoints } from './payments/pass-packages';

export const REFERRAL_STATUSES = ['WAITING', 'UNPROVEN', 'REVIEW', 'REWARDED', 'REJECTED'] as const;
export type ReferralStatus = (typeof REFERRAL_STATUSES)[number];
export const INVITER_TYPES = ['PASSENGER', 'DRIVER'] as const;
export type InviterType = (typeof INVITER_TYPES)[number];

const PAGE_SIZE = 20;

/** One row per invited friend, with the reward actually recorded in the day and point ledgers. */
const REFERRALS = `
  SELECT f.id, f.name, f.phone, f.created_at, f.referral_rewarded_at,
         COALESCE(i.id, d.id) AS inviter_id, COALESCE(i.name, d.name) AS inviter_name, COALESCE(i.phone, d.phone) AS inviter_phone,
         COALESCE(i.referral_code, d.referral_code) AS inviter_code, d.plate AS inviter_plate,
         CASE WHEN f.referred_by_driver_id IS NULL THEN 'PASSENGER' ELSE 'DRIVER' END AS inviter_type,
         CASE WHEN f.referral_rewarded_at IS NOT NULL THEN 'REWARDED'
              WHEN f.referral_rejected_at IS NOT NULL THEN 'REJECTED'
              WHEN f.referral_review_at IS NOT NULL THEN 'REVIEW'
              WHEN COALESCE(f.total_rides, 0) > 0 THEN 'UNPROVEN'
              ELSE 'WAITING' END AS status,
         COALESCE(g.days, 0) AS days, COALESCE(w.points, 0) + COALESCE(dw.points, 0) AS points
    FROM passengers f
    LEFT JOIN passengers i ON i.id = f.referred_by_id AND f.referred_by_driver_id IS NULL
    LEFT JOIN drivers d ON d.id = f.referred_by_driver_id
    LEFT JOIN (SELECT reference_id, SUM(days)::int AS days FROM passenger_pass_grants
                WHERE source = 'REFERRAL' GROUP BY reference_id) g ON g.reference_id = 'REF-' || f.id
    LEFT JOIN (SELECT reference_id, SUM(point_change)::float AS points FROM wallet_transactions
                WHERE reference_id LIKE 'REFP-%' AND status = 'SUCCESS' GROUP BY reference_id) w ON w.reference_id = 'REFP-' || f.id
    LEFT JOIN (SELECT reference_id, SUM(point_change)::float AS points FROM driver_wallet_transactions
                WHERE type = 'REFERRAL' AND status = 'SUCCESS' GROUP BY reference_id) dw ON dw.reference_id = 'REFD-' || f.id
   WHERE f.referred_by_id IS NOT NULL OR f.referred_by_driver_id IS NOT NULL`;

const maskPhone = (phone: string | null) => (phone && phone.length >= 7 ? `${phone.slice(0, 3)}-xxx-${phone.slice(-4)}` : null);

@Injectable()
export class ReferralService {
  private redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', { lazyConnect: true });

  constructor(private readonly dataSource: DataSource) {}

  /** Only says whether the code works and what kind it is; never whose it is. */
  async checkCode(input: unknown): Promise<{ valid: boolean; inviter?: InviterType }> {
    if (typeof input !== 'string' || !input.trim() || input.length > 50) return { valid: false };
    const code = normalizeReferralCode(input);
    const inviter: InviterType = isDriverReferralCode(code) ? 'DRIVER' : 'PASSENGER';
    const [row] = await this.dataSource.query(
      `SELECT 1 FROM ${inviter === 'DRIVER' ? 'drivers' : 'passengers'} WHERE referral_code = $1 LIMIT 1`, [code]);
    return row ? { valid: true, inviter } : { valid: false };
  }

  /** The driver's own QR code and what it has brought. The code is made on first use. */
  async forDriver(driverId: string) {
    const read = async () =>
      (await this.dataSource.query(`SELECT referral_code AS code, COALESCE(points_balance, 0)::float AS points FROM drivers WHERE id = $1`, [driverId]))[0];
    let driver = await read();
    if (!driver) throw new NotFoundException('ไม่พบข้อมูลคนขับ');
    if (!driver.code) {
      await withNewReferralCode(
        (code) => this.dataSource.query(`UPDATE drivers SET referral_code = $2 WHERE id = $1 AND referral_code IS NULL`, [driverId, code]),
        newDriverReferralCode,
      );
      driver = await read();
    }
    const [counts] = await this.dataSource.query(
      `SELECT COUNT(*)::int AS invited, COUNT(referral_rewarded_at)::int AS completed,
              COUNT(*) FILTER (WHERE referral_review_at IS NOT NULL AND referral_rewarded_at IS NULL AND referral_rejected_at IS NULL)::int AS reviewing
         FROM passengers WHERE referred_by_driver_id = $1`,
      [driverId],
    );
    return { code: driver.code as string, pointsBalance: driver.points as number, pointsPerPassenger: await readDriverReferralPoints(this.redis), ...counts };
  }

  /** Who invited whom, for admins. Search matches the name, phone or code of either side. */
  async report(q: { search?: string; status?: ReferralStatus; inviterType?: InviterType; page?: number }) {
    const page = Math.min(10000, Math.max(1, Math.trunc(Number(q.page)) || 1));
    const search = String(q.search ?? '').trim().slice(0, 100);
    const like = `%${search.replace(/[\\%_]/g, '\\$&')}%`;
    // A phone typed with dashes still matches; other text must not turn into an empty "match all".
    const digits = search.replace(/[\s-]/g, '');
    const phone = /^\d{3,}$/.test(digits) ? `%${digits}%` : null;
    const code = search ? normalizeReferralCode(search) : null;
    const params = [search ? like : null, phone, code, q.status ?? null, q.inviterType ?? null];
    const where = `($1::text IS NULL OR name ILIKE $1 OR inviter_name ILIKE $1
        OR phone LIKE $2::text OR inviter_phone LIKE $2::text OR inviter_code = $3::text)
      AND ($4::text IS NULL OR status = $4) AND ($5::text IS NULL OR inviter_type = $5)`;

    const [[summary], topInviters, [{ total }], rows] = await Promise.all([
      this.dataSource.query(
        `SELECT COUNT(*)::int AS invited, COUNT(DISTINCT inviter_id)::int AS inviters,
                COUNT(*) FILTER (WHERE status = 'REWARDED')::int AS rewarded,
                COUNT(*) FILTER (WHERE status = 'WAITING')::int AS waiting,
                COUNT(*) FILTER (WHERE status = 'UNPROVEN')::int AS unproven,
                COUNT(*) FILTER (WHERE status = 'REVIEW')::int AS review,
                COALESCE(SUM(days), 0)::int AS days, COALESCE(SUM(points), 0)::float AS points
           FROM (${REFERRALS}) r`,
      ),
      this.dataSource.query(
        `SELECT inviter_id AS id, inviter_type AS type, inviter_name AS name, inviter_code AS code, COUNT(*)::int AS invited,
                COUNT(*) FILTER (WHERE status = 'REWARDED')::int AS rewarded, SUM(days)::int AS days, SUM(points)::float AS points
           FROM (${REFERRALS}) r WHERE inviter_id IS NOT NULL
          GROUP BY inviter_id, inviter_type, inviter_name, inviter_code ORDER BY rewarded DESC, invited DESC, inviter_name LIMIT 5`,
      ),
      this.dataSource.query(`SELECT COUNT(*)::int AS total FROM (${REFERRALS}) r WHERE ${where}`, params),
      this.dataSource.query(
        `SELECT * FROM (${REFERRALS}) r WHERE ${where} ORDER BY created_at DESC, id LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`,
        params,
      ),
    ]);
    return {
      summary,
      topInviters,
      total,
      page,
      pageSize: PAGE_SIZE,
      items: rows.map((r: any) => ({
        id: r.id,
        friend: { name: r.name, phone: maskPhone(r.phone) },
        inviter: { id: r.inviter_id, type: r.inviter_type as InviterType, plate: r.inviter_plate, name: r.inviter_name, phone: maskPhone(r.inviter_phone), code: r.inviter_code },
        status: r.status as ReferralStatus,
        joinedAt: r.created_at,
        rewardedAt: r.referral_rewarded_at,
        days: r.days,
        points: r.points,
      })),
    };
  }
}
