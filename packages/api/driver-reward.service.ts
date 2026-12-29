import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { decryptData, encryptData, signTransaction } from './common/utils/crypto';
import type { AdminDriverRewardDto, DecideRewardClaimDto, RedeemRewardDto } from './dtos';

export const REWARD_CLAIM_STATUSES = ['PENDING', 'DELIVERED', 'REFUNDED'] as const;
export type RewardClaimStatus = (typeof REWARD_CLAIM_STATUSES)[number];

const PAGE_SIZE = 20;
const TODAY = `(NOW() AT TIME ZONE 'Asia/Bangkok')::date`;
type Runner = { query(sql: string, params?: any[]): Promise<any> };

/** Refunded claims give the item back, so they never count against the limits. */
const REWARDS = `
  SELECT r.id, r.name, r.description, r.points, r.quantity, r.per_driver_limit AS "perDriverLimit",
         r.active, r.ends_on::text AS "endsOn", (r.ends_on IS NOT NULL AND r.ends_on < ${TODAY}) AS ended,
         (SELECT COUNT(*)::int FROM driver_reward_claims c WHERE c.reward_id = r.id AND c.status <> 'REFUNDED') AS claimed
    FROM driver_rewards r`;

const maskPhone = (phone: string | null) => (phone && phone.length >= 7 ? `${phone.slice(0, 3)}-xxx-${phone.slice(-4)}` : null);

/** Rewards that admins create and drivers exchange points for. Points only move here together with a claim. */
@Injectable()
export class DriverRewardService {
  private readonly secret: string;

  constructor(private readonly dataSource: DataSource, config: ConfigService) {
    const secret = config.get<string>('WALLET_SECRET');
    if (!secret && process.env.NODE_ENV === 'production') throw new Error('WALLET_SECRET is missing in environment variables!');
    this.secret = secret || 'dev-only-wallet-secret-not-for-production';
  }

  // ---- Driver ----

  async forDriver(driverId: string) {
    const [balance, rewards, claims] = await Promise.all([
      this.balance(this.dataSource, driverId),
      this.dataSource.query(
        `SELECT x.*, (SELECT COUNT(*)::int FROM driver_reward_claims c
                       WHERE c.reward_id = x.id AND c.driver_id = $1 AND c.status <> 'REFUNDED') AS mine
           FROM (${REWARDS} WHERE r.active) x WHERE NOT x.ended ORDER BY x.points, x.name`,
        [driverId],
      ),
      this.dataSource.query(
        `SELECT id, reward_name AS "rewardName", points, status, note, created_at AS "createdAt", (code IS NOT NULL) AS "hasCode"
           FROM driver_reward_claims WHERE driver_id = $1 ORDER BY created_at DESC LIMIT 30`,
        [driverId],
      ),
    ]);
    return {
      balance,
      rewards: rewards.map((r: any) => ({
        id: r.id,
        name: r.name,
        description: r.description,
        points: r.points,
        endsOn: r.endsOn,
        remaining: r.quantity === null ? null : Math.max(0, r.quantity - r.claimed),
        limitReached: r.perDriverLimit !== null && r.mine >= r.perDriverLimit,
      })),
      claims,
    };
  }

  /** Takes the points and records the claim in one transaction. A repeated requestId changes nothing. */
  async redeem(driverId: string, rewardId: string, dto: RedeemRewardDto) {
    return this.inTransaction(async (db) => {
      // Lock order everywhere: claim, reward, driver.
      await db.query(`SELECT 1 FROM driver_rewards WHERE id = $1 FOR UPDATE`, [rewardId]);
      const [driver] = await db.query(
        `SELECT approval_status AS approval, current_status AS status FROM drivers WHERE id = $1 FOR UPDATE`, [driverId]);
      const [again] = await db.query(`SELECT id, driver_id, reward_id FROM driver_reward_claims WHERE request_id = $1`, [dto.requestId]);
      if (again) {
        if (again.driver_id !== driverId || again.reward_id !== rewardId) throw new ConflictException('คำขอนี้ถูกใช้ไปแล้ว กรุณาลองใหม่');
        return { claimId: again.id, balance: await this.balance(db, driverId) };
      }
      const allowed = (process.env.DRIVER_WORK_ALLOWED_STATUSES || 'APPROVED,ACTIVE').split(',').map((v) => v.trim());
      if (!driver || driver.status === 'SUSPENDED' || !allowed.includes(driver.approval)) {
        throw new ForbiddenException('บัญชีคนขับนี้ยังแลกแต้มไม่ได้ กรุณาติดต่อศูนย์ช่วยเหลือ');
      }
      const [reward] = await db.query(`${REWARDS} WHERE r.id = $1`, [rewardId]);
      if (!reward || !reward.active || reward.ended) throw new BadRequestException('ของรางวัลนี้ปิดแลกแล้ว');
      if (reward.points !== dto.shownPoints) throw new BadRequestException('แต้มที่ใช้แลกเปลี่ยนไปแล้ว กรุณาตรวจสอบอีกครั้ง');
      if (reward.quantity !== null && reward.claimed >= reward.quantity) throw new BadRequestException('ของรางวัลหมดแล้ว');
      if (reward.perDriverLimit !== null) {
        const [mine] = await db.query(
          `SELECT COUNT(*)::int AS n FROM driver_reward_claims WHERE reward_id = $1 AND driver_id = $2 AND status <> 'REFUNDED'`,
          [rewardId, driverId]);
        if (mine.n >= reward.perDriverLimit) throw new BadRequestException('คุณแลกของรางวัลนี้ครบจำนวนแล้ว');
      }
      if ((await this.balance(db, driverId)) < reward.points) throw new BadRequestException('แต้มไม่พอ');

      const [claim] = await db.query(
        `INSERT INTO driver_reward_claims (request_id, driver_id, reward_id, reward_name, points)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [dto.requestId, driverId, rewardId, reward.name, reward.points]);
      await this.movePoints(db, driverId, -reward.points, 'REWARD', `RWD-${claim.id}`, `แลก ${reward.name}`);
      return { claimId: claim.id, balance: await this.balance(db, driverId) };
    });
  }

  /** Only the driver who owns the claim can read its code. */
  async codeFor(driverId: string, claimId: string) {
    const [claim] = await this.dataSource.query(
      `SELECT code FROM driver_reward_claims WHERE id = $1 AND driver_id = $2 AND status = 'DELIVERED'`, [claimId, driverId]);
    if (!claim?.code) throw new NotFoundException('ไม่พบรหัสของรางวัล');
    const { encryptedData, iv, tag } = claim.code;
    return { code: decryptData(encryptedData, iv, tag, this.secret) };
  }

  // ---- Admin ----

  async list() {
    const [rewards, [totals]] = await Promise.all([
      this.dataSource.query(`${REWARDS} ORDER BY r.active DESC, r.points, r.name`),
      this.dataSource.query(
        `SELECT COUNT(*) FILTER (WHERE status = 'PENDING')::int AS pending,
                COUNT(*) FILTER (WHERE status = 'DELIVERED')::int AS delivered,
                COALESCE(SUM(points) FILTER (WHERE status <> 'REFUNDED'), 0)::int AS "pointsUsed"
           FROM driver_reward_claims`),
    ]);
    return { rewards, totals };
  }

  async save(id: string | null, dto: AdminDriverRewardDto, actor: string) {
    const values = [dto.name.trim(), dto.description?.trim() || null, dto.points, dto.quantity ?? null, dto.perDriverLimit ?? null, dto.active, dto.endsOn || null, actor];
    if (!values[0]) throw new BadRequestException('กรุณาระบุชื่อของรางวัล');
    if (!id) {
      const [row] = await this.dataSource.query(
        `INSERT INTO driver_rewards (name, description, points, quantity, per_driver_limit, active, ends_on, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`, values);
      return { id: row.id as string };
    }
    const [, changed] = await this.dataSource.query(
      `UPDATE driver_rewards SET name = $1, description = $2, points = $3, quantity = $4, per_driver_limit = $5,
              active = $6, ends_on = $7, updated_by = $8, updated_at = NOW() WHERE id = $9`, [...values, id]);
    if (!changed) throw new NotFoundException('ไม่พบของรางวัล');
    return { id };
  }

  async claims(status: RewardClaimStatus | undefined, page: number) {
    const current = Number.isInteger(page) && page > 0 ? page : 1;
    const [{ total }] = await this.dataSource.query(
      `SELECT COUNT(*)::int AS total FROM driver_reward_claims WHERE ($1::text IS NULL OR status = $1)`, [status ?? null]);
    // The oldest waiting claim is served first; everything else shows the newest first.
    const rows = await this.dataSource.query(
      `SELECT c.id, c.reward_name AS "rewardName", c.points, c.status, c.note, c.created_at AS "createdAt", c.decided_at AS "decidedAt",
              (c.code IS NOT NULL) AS "hasCode", d.name AS "driverName", d.plate, d.phone
         FROM driver_reward_claims c LEFT JOIN drivers d ON d.id = c.driver_id
        WHERE ($1::text IS NULL OR c.status = $1)
        ORDER BY (c.status = 'PENDING') DESC, CASE WHEN c.status = 'PENDING' THEN c.created_at END ASC, c.created_at DESC
        LIMIT ${PAGE_SIZE} OFFSET $2`, [status ?? null, (current - 1) * PAGE_SIZE]);
    return {
      items: rows.map(({ phone, ...r }: any) => ({ ...r, phone: maskPhone(phone) })),
      total, page: current, pageSize: PAGE_SIZE,
    };
  }

  /** Hand the reward over, or refuse and give the points back. Final either way. */
  async decide(claimId: string, dto: DecideRewardClaimDto, actor: string) {
    const code = dto.voucherCode?.trim();
    const note = dto.note?.trim();
    if (dto.decision === 'DELIVER' && !code && !note) throw new BadRequestException('กรุณาใส่รหัสบัตร หรือวิธีรับของ');
    if (dto.decision === 'REFUND' && !note) throw new BadRequestException('กรุณาระบุเหตุผลที่คืนแต้ม');
    if (dto.decision === 'REFUND' && code) throw new BadRequestException('การคืนแต้มต้องไม่มีรหัสบัตร');
    return this.inTransaction(async (db) => {
      const [claim] = await db.query(
        `SELECT driver_id, reward_id, reward_name, points, status FROM driver_reward_claims WHERE id = $1 FOR UPDATE`, [claimId]);
      if (!claim) throw new NotFoundException('ไม่พบรายการแลก');
      if (claim.status !== 'PENDING') throw new BadRequestException('รายการนี้ดำเนินการไปแล้ว');
      const deliver = dto.decision === 'DELIVER';
      if (!deliver) {
        await db.query(`SELECT 1 FROM drivers WHERE id = $1 FOR UPDATE`, [claim.driver_id]);
        await this.movePoints(db, claim.driver_id, claim.points, 'REWARD_REFUND', `RWDR-${claimId}`, `คืนแต้ม ${claim.reward_name}`);
      }
      await db.query(
        `UPDATE driver_reward_claims SET status = $2, code = $3, note = $4, decided_by = $5, decided_at = NOW() WHERE id = $1`,
        [claimId, deliver ? 'DELIVERED' : 'REFUNDED', code ? JSON.stringify(encryptData(code, this.secret)) : null, note || null, actor]);
      return { success: true };
    });
  }

  // ---- Ledger ----

  private async balance(db: Runner, driverId: string): Promise<number> {
    const [row] = await db.query(`SELECT point_balance::float AS n FROM driver_wallet WHERE driver_id = $1`, [driverId]);
    return row?.n ?? 0;
  }

  /** The caller holds the driver row lock, as CreditService.addDriverBonusPoints does. */
  private async movePoints(db: Runner, driverId: string, change: number, type: string, reference: string, note: string) {
    await db.query(`UPDATE driver_wallet SET point_balance = point_balance + $1, updated_at = NOW() WHERE driver_id = $2`, [change, driverId]);
    await db.query(`UPDATE drivers SET points_balance = COALESCE(points_balance, 0) + $1, updated_at = NOW() WHERE id = $2`, [change, driverId]);
    const signature = signTransaction({ userId: driverId, type, change, ts: Date.now() }, this.secret);
    await db.query(
      `INSERT INTO driver_wallet_transactions (driver_id, type, point_change, reference_id, status, signature, note, created_at)
       VALUES ($1, $2, $3, $4, 'SUCCESS', $5, $6, NOW())`, [driverId, type, change, reference, signature, note]);
  }

  private async inTransaction<T>(work: (db: Runner) => Promise<T>): Promise<T> {
    return this.dataSource.transaction((manager) => work(manager));
  }
}
