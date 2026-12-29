import { Injectable, BadRequestException, InternalServerErrorException, Logger, Optional, ServiceUnavailableException } from '@nestjs/common';
import Redis from 'ioredis';
import { DataSource } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { CreateTopupIntentDto } from './dtos';
import { PromotionService } from './promotion.service';
import { signTransaction, verifyTransaction } from './common/utils/crypto';
import { TOPUP_PACKAGES, findTopupPackage } from './payments/topup-packages';
import { MAX_DAYS_PER_REDEEM, daysForPoints, passengerPassEnabled } from './payments/pass-packages';
import { currentPointRate, grantPassDays, readPassPackages } from './passenger-pass.service';
import { PassengerPushService } from './passenger-push.service';
import { normalizePromptPayId, promptPayQrDataUrl } from './payments/promptpay';
import { omiseEnabled, createPromptPayCharge, retrieveCharge, verifyOmiseWebhookSignature, OmiseCharge } from './payments/omise';

const TABLE_WALLET = 'wallet';
const TABLE_WALLET_TXN = 'wallet_transactions';
const TABLE_PAYMENT_TXN = 'payment_transactions';
const TABLE_DRIVER_WALLET = 'driver_wallet';
const TABLE_DRIVER_WALLET_TXN = 'driver_wallet_transactions';

@Injectable()
export class CreditService {
  private readonly redis: Redis;
  private readonly logger = new Logger(CreditService.name);
  private readonly txSecret: string;
  private readonly paymentWebhookSecret: string;
  private readonly paymentProvider: string;

  constructor(
    private dataSource: DataSource,
    private promotionService: PromotionService,
    private configService: ConfigService,
    @Optional() private readonly passengerPush?: PassengerPushService,
  ) {
    this.redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
    const walletSecret = this.configService.get<string>('WALLET_SECRET');
    if (!walletSecret) {
      // Never sign wallet transactions with a value that is visible in the source code in production.
      if (process.env.NODE_ENV === 'production') {
        throw new Error('WALLET_SECRET is missing in environment variables!');
      }
      this.logger.warn('WALLET_SECRET is not set; using a development-only signing key. Do not use in production.');
    }
    this.txSecret = walletSecret || 'dev-only-wallet-secret-not-for-production';
    this.paymentWebhookSecret = this.configService.get<string>('PAYMENT_WEBHOOK_SECRET') || '';
    this.paymentProvider = (this.configService.get<string>('PAYMENT_PROVIDER') || 'PROMPTPAY').trim().toUpperCase();
  }

  private async acquireLock(passengerId: string): Promise<boolean> {
    const key = `lock:passenger:${passengerId}:credit`;
    const result = await this.redis.set(key, 'LOCKED', 'EX', 5, 'NX');
    return result === 'OK';
  }

  private async releaseLock(passengerId: string): Promise<void> {
    await this.redis.del(`lock:passenger:${passengerId}:credit`);
  }

  private createPaymentRef(): string {
    return `TP-${Date.now()}-${randomUUID().slice(0, 8).toUpperCase()}`;
  }

  private normalizeMethod(paymentMethod?: string) {
    const method = (paymentMethod || 'PROMPTPAY').trim().toUpperCase();
    return method || 'PROMPTPAY';
  }

  private isPaymentProviderReady() {
    return Boolean(this.paymentProvider) && this.paymentProvider !== 'NONE';
  }

  /** GOZIPP's own PromptPay account, or null when it is missing/invalid. There is deliberately no fallback. */
  private receivingPromptPayId(): string | null {
    return normalizePromptPayId(this.configService.get<string>('PROMPTPAY_ID'));
  }

  async getTopupStatus(passengerId: string, paymentRef: string) {
    const rows = await this.dataSource.query(
      `SELECT payment_ref, status, amount_baht, bonus_points, provider_name, payment_method, created_at, confirmed_at
       FROM ${TABLE_PAYMENT_TXN}
       WHERE passenger_id = $1 AND payment_ref = $2
       LIMIT 1`,
      [passengerId, paymentRef]
    );

    if (!rows.length) {
      throw new BadRequestException('Payment reference not found');
    }

    const row = rows[0];
    return {
      success: true,
      paymentRef: row.payment_ref,
      status: row.status,
      amount: Number(row.amount_baht),
      bonusPoints: Number(row.bonus_points),
      providerName: row.provider_name,
      paymentMethod: row.payment_method,
      createdAt: row.created_at,
      confirmedAt: row.confirmed_at,
      providerReady: this.isPaymentProviderReady(),
      providerConfiguredName: this.paymentProvider,
      message: row.status === 'CONFIRMED'
        ? 'รายการนี้ได้รับการยืนยันแล้ว'
        : 'รายการนี้ยังรอการยืนยันจากผู้ให้บริการชำระเงิน',
    };
  }

  async getBalance(passengerId: string): Promise<number> {
    const res = await this.dataSource.query(
      `SELECT point_balance FROM ${TABLE_WALLET} WHERE passenger_id = $1`,
      [passengerId]
    );
    return res.length ? parseFloat(res[0].point_balance) : 0;
  }

  async getTransactionHistory(passengerId: string, limit = 20) {
    const res = await this.dataSource.query(
      `SELECT id, type, point_change, amount_baht, reference_id, trip_id, status, note, created_at
       FROM ${TABLE_WALLET_TXN}
       WHERE passenger_id = $1
       ORDER BY created_at DESC
       LIMIT $2`,
      [passengerId, limit]
    );
    return res;
  }

  /**
   * Integrity Check: Reconcile wallet balance with transaction history
   */
  async reconcileBalance(passengerId: string): Promise<{ actual: number; calculated: number; isValid: boolean }> {
    const actualRes = await this.dataSource.query(
      `SELECT point_balance FROM ${TABLE_WALLET} WHERE passenger_id = $1`,
      [passengerId]
    );
    const actual = actualRes.length ? parseFloat(actualRes[0].point_balance) : 0;

    const calcRes = await this.dataSource.query(
      `SELECT SUM(point_change) as total FROM ${TABLE_WALLET_TXN} WHERE passenger_id = $1 AND status = 'SUCCESS'`,
      [passengerId]
    );
    const calculated = calcRes[0]?.total ? parseFloat(calcRes[0].total) : 0;

    return {
      actual,
      calculated,
      isValid: Math.abs(actual - calculated) < 0.01
    };
  }

  listTopupPackages(passengerId: string) {
    if (passengerPassEnabled()) return []; // points are no longer sold once passes are on
    return TOPUP_PACKAGES.map((p) => ({
      ...p,
      bonusPoints: this.promotionService.evaluateTopup(passengerId, p.amountBaht).bonus,
    }));
  }

  /** Best effort and only after commit: a push problem must never affect a settled payment. */
  private notifyPaymentConfirmed(payment: any, paymentRef: string, points: number) {
    const { passenger_id: passengerId, pass_days: passDays } = payment;
    void (passDays
      ? this.passengerPush?.notifyPassConfirmed(passengerId, paymentRef, Number(passDays))
      : this.passengerPush?.notifyTopupConfirmed(passengerId, paymentRef, points)
    )?.catch(() => undefined);
  }

  async requestTopup(
    passengerId: string,
    dto: CreateTopupIntentDto,
    idempotencyKey?: string,
  ) {
    if (passengerPassEnabled()) throw new BadRequestException('ปิดการขายแต้มแล้ว กรุณาเลือกซื้อ GOZIPP Pass แทน');
    const pkg = findTopupPackage(dto.packageId);
    if (!pkg) throw new BadRequestException('Unknown top-up package');
    const amount = pkg.amountBaht; // 1 baht = 1 point, plus any promotion bonus

    const paymentMethod = this.normalizeMethod(dto.paymentMethod);
    const bonus = this.promotionService.evaluateTopup(passengerId, amount).bonus;
    return this.createPayment(passengerId, { amount, bonus, paymentMethod }, idempotencyKey);
  }

  /** Same payment pipeline as a top-up; settling it grants days instead of points. */
  async requestPassPurchase(
    passengerId: string,
    packageId: string,
    idempotencyKey?: string,
    shown?: { amountBaht?: number; days?: number },
  ) {
    if (!passengerPassEnabled()) throw new BadRequestException('GOZIPP Pass ยังไม่เปิดให้บริการ');
    const pkg = (await readPassPackages(this.dataSource)).find((p) => p.id === packageId);
    if (!pkg) throw new BadRequestException('แพ็กเกจนี้ปิดขายแล้ว กรุณาเลือกแพ็กเกจอื่น');
    // Admins can edit packages at any time: never charge something other than what the passenger tapped.
    if ((shown?.amountBaht ?? pkg.amountBaht) !== pkg.amountBaht || (shown?.days ?? pkg.days) !== pkg.days) {
      throw new BadRequestException('ราคาหรือจำนวนวันเพิ่งเปลี่ยน กรุณาตรวจสอบแล้วเลือกอีกครั้ง');
    }
    const payment = await this.createPayment(
      passengerId,
      { amount: pkg.amountBaht, bonus: 0, paymentMethod: 'PROMPTPAY', pass: { packageId: pkg.id, days: pkg.days } },
      idempotencyKey,
    );
    return { ...payment, passDays: pkg.days };
  }

  /**
   * Exchanges the points a passenger chose for pass days, in one transaction. The server's current rate
   * decides the days; if it differs from what the app showed, nothing is exchanged.
   */
  async redeemPointsForDays(
    passengerId: string,
    r: { points: number; shownDays: number; requestId: string },
  ): Promise<{ pointsUsed: number; daysAdded: number }> {
    if (!passengerPassEnabled()) throw new BadRequestException('GOZIPP Pass ยังไม่เปิดให้บริการ');
    const referenceId = `CONV-${passengerId}-${r.requestId}`;
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      // This row lock also serialises repeated requests of one passenger.
      const [wallet] = await queryRunner.query(
        `SELECT point_balance FROM ${TABLE_WALLET} WHERE passenger_id = $1 FOR UPDATE`,
        [passengerId],
      );
      const [done] = await queryRunner.query(
        `SELECT g.days, -t.point_change AS points FROM passenger_pass_grants g
           JOIN ${TABLE_WALLET_TXN} t ON t.reference_id = g.reference_id WHERE g.reference_id = $1`,
        [referenceId],
      );
      if (done) {
        await queryRunner.commitTransaction();
        return { pointsUsed: Number(done.points), daysAdded: Number(done.days) };
      }

      const rate = await currentPointRate(queryRunner);
      const days = daysForPoints(r.points, rate);
      if (days === null || days !== r.shownDays) {
        throw new BadRequestException('อัตราแลกแต้มเพิ่งเปลี่ยน กรุณาตรวจสอบจำนวนวันอีกครั้ง');
      }
      if (days > MAX_DAYS_PER_REDEEM) {
        throw new BadRequestException(`แลกได้ครั้งละไม่เกิน ${MAX_DAYS_PER_REDEEM} วัน`);
      }
      if ((Number(wallet?.point_balance) || 0) < r.points) throw new BadRequestException('แต้มสะสมไม่พอ');

      await queryRunner.query(
        `UPDATE ${TABLE_WALLET} SET point_balance = point_balance - $2, updated_at = NOW() WHERE passenger_id = $1`,
        [passengerId, r.points],
      );
      await queryRunner.query(
        `UPDATE passengers SET points_balance = GREATEST(points_balance - $1, 0) WHERE id = $2`,
        [r.points, passengerId],
      );
      const signature = signTransaction(
        { userId: passengerId, type: 'DEDUCT', change: -r.points, paymentRef: referenceId },
        this.txSecret,
      );
      const note = `แลก ${r.points} แต้ม เป็นวันใช้งาน ${days} วัน${rate.promoName ? ` (${rate.promoName})` : ''}`;
      await queryRunner.query(
        `INSERT INTO ${TABLE_WALLET_TXN}
         (passenger_id, type, point_change, reference_id, status, signature, note, created_at)
         VALUES ($1, 'DEDUCT', $2, $3, 'SUCCESS', $4, $5, NOW())`,
        [passengerId, -r.points, referenceId, signature, note],
      );
      await grantPassDays(queryRunner, { passengerId, days, source: 'POINTS', referenceId, note });
      await queryRunner.commitTransaction();
      return { pointsUsed: r.points, daysAdded: days };
    } catch (err) {
      await queryRunner.rollbackTransaction();
      throw err;
    } finally {
      await queryRunner.release();
    }
  }

  private async createPayment(
    passengerId: string,
    p: { amount: number; bonus: number; paymentMethod: string; pass?: { packageId: string; days: number } },
    idempotencyKey?: string,
  ) {
    const { amount, bonus, paymentMethod, pass } = p;

    if (idempotencyKey) {
      const existing = await this.dataSource.query(
        `SELECT payment_ref, status, amount_baht, bonus_points, provider_name, payment_method, created_at
         FROM ${TABLE_PAYMENT_TXN}
         WHERE passenger_id = $1 AND idempotency_key = $2
         LIMIT 1`,
        [passengerId, idempotencyKey]
      );
      if (existing.length) {
        const row = existing[0];
        const payeeId = this.receivingPromptPayId();
        const replayQr = row.status === 'PENDING' && row.provider_name === 'PROMPTPAY' && payeeId
          ? await promptPayQrDataUrl(payeeId, Number(row.amount_baht))
          : null;
        return {
          qrImageUrl: replayQr,
          success: true,
          status: row.status,
          paymentRef: row.payment_ref,
          amount: Number(row.amount_baht),
          bonusPoints: Number(row.bonus_points),
          paymentMethod: row.payment_method,
          providerName: row.provider_name,
          balance: await this.getBalance(passengerId),
          message: row.status === 'CONFIRMED'
            ? 'รายการเติมเงินนี้ได้รับการยืนยันแล้ว'
            : 'สร้างรายการเติมเงินไว้แล้ว กรุณาชำระด้วยอ้างอิงเดิม',
        };
      }
    }

    // Refuse before recording anything if we could not tell the passenger where to pay.
    const useOmise = omiseEnabled() && paymentMethod === 'PROMPTPAY';
    const promptpayId = this.receivingPromptPayId();
    if (paymentMethod === 'PROMPTPAY' && !useOmise && !promptpayId) {
      this.logger.error('Top-up refused: PROMPTPAY_ID is missing or invalid and Omise is not enabled');
      throw new ServiceUnavailableException('ระบบเติมแต้มยังไม่เปิดให้บริการ กรุณาลองใหม่ภายหลัง');
    }

    const paymentRef = this.createPaymentRef();
    const paymentSignature = signTransaction(
      { passengerId, paymentRef, amount, bonus, paymentMethod },
      this.txSecret,
    );

    await this.dataSource.query(
      `INSERT INTO ${TABLE_PAYMENT_TXN}
        (passenger_id, payment_ref, idempotency_key, provider_name, payment_method, amount_baht, bonus_points, status, signature, pass_package_id, pass_days, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'PENDING', $8, $9, $10, NOW(), NOW())`,
      [
        passengerId,
        paymentRef,
        idempotencyKey || null,
        paymentMethod,
        paymentMethod,
        amount,
        bonus,
        paymentSignature,
        pass?.packageId ?? null,
        pass?.days ?? null,
      ]
    );

    // Omise PromptPay: create a real charge; points are credited only by the webhook / status check.
    let omise: { chargeId: string; qrImageUrl: string | null; expiresAt: string | null } | null = null;
    if (useOmise) {
      try {
        omise = await createPromptPayCharge({ amountBaht: amount, paymentRef, passengerId });
        if (!omise.qrImageUrl) throw new Error('Omise charge has no QR image');
        await this.dataSource.query(
          `UPDATE ${TABLE_PAYMENT_TXN} SET provider_name = 'OMISE', provider_payload = $2, updated_at = NOW() WHERE payment_ref = $1`,
          [paymentRef, JSON.stringify({ chargeId: omise.chargeId })],
        );
      } catch (err: any) {
        this.logger.error(`Omise charge creation failed for ${paymentRef}: ${err?.message || err}`);
        await this.markPaymentFailed(paymentRef, 'omise_create_failed');
        throw new ServiceUnavailableException('ระบบชำระเงินขัดข้องชั่วคราว กรุณาลองใหม่อีกครั้ง');
      }
    }

    let qrImageUrl = omise?.qrImageUrl ?? null;
    if (!useOmise && paymentMethod === 'PROMPTPAY' && promptpayId) {
      qrImageUrl = await promptPayQrDataUrl(promptpayId, amount);
    }

    return {
      success: true,
      status: 'PENDING',
      qrImageUrl,
      paymentRef,
      paymentMethod,
      amount,
      bonusPoints: bonus,
      omise,
      balance: await this.getBalance(passengerId),
      providerReady: this.isPaymentProviderReady(),
      providerConfiguredName: this.paymentProvider,
      promptpayId,
      message: 'สร้างรายการเติมเงินแล้ว รอการยืนยันจากช่องทางชำระเงิน',
      instructions: paymentMethod === 'PROMPTPAY'
        ? 'ชำระผ่าน PromptPay แล้วระบบจะเพิ่มแต้มเมื่อยืนยันการชำระเงินแล้ว'
        : 'รายการถูกบันทึกแล้ว รอการยืนยันจากผู้ให้บริการชำระเงิน',
    };
  }

  async processPaymentWebhook(payload: any, signature?: string) {
    const paymentRef = payload?.referenceNo || payload?.reference_id || payload?.paymentRef || payload?.transactionId;
    if (!paymentRef) {
      throw new BadRequestException('Missing payment reference');
    }

    if (!this.paymentWebhookSecret) {
      this.logger.error('PAYMENT_WEBHOOK_SECRET is not configured on server');
      throw new InternalServerErrorException('Payment processing webhook is unconfigured');
    }
    if (!signature) {
      throw new BadRequestException('Missing webhook signature');
    }
    if (!verifyTransaction(payload, signature, this.paymentWebhookSecret)) {
      throw new BadRequestException('Invalid webhook signature');
    }

    const status = String(payload?.status || '').toUpperCase();
    const amount = Number(payload?.amount ?? payload?.amount_baht ?? 0);

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      const paymentRows = await queryRunner.query(
        `SELECT * FROM ${TABLE_PAYMENT_TXN} WHERE payment_ref = $1 FOR UPDATE`,
        [paymentRef]
      );
      if (!paymentRows.length) {
        throw new BadRequestException('Unknown payment reference');
      }

      const payment = paymentRows[0];
      if (payment.status === 'CONFIRMED') {
        await queryRunner.commitTransaction();
        return {
          success: true,
          status: 'CONFIRMED',
          paymentRef,
          providerReady: this.isPaymentProviderReady(),
          balance: await this.getBalance(payment.passenger_id),
        };
      }

      if (status && status !== 'SUCCESS' && status !== 'PAID' && status !== 'CONFIRMED') {
        await queryRunner.query(
          `UPDATE ${TABLE_PAYMENT_TXN}
           SET status = 'FAILED', provider_payload = $2, signature = $3, updated_at = NOW()
           WHERE payment_ref = $1`,
          [paymentRef, JSON.stringify(payload), signature || null]
        );
        await queryRunner.commitTransaction();
        return {
          success: true,
          status: 'FAILED',
          paymentRef,
        };
      }

      const expectedAmount = Number(payment.amount_baht);
      if (payment.pass_days && !(amount > 0)) throw new BadRequestException('Payment amount is missing');
      if (expectedAmount > 0 && amount > 0 && Math.abs(expectedAmount - amount) > 0.01) {
        throw new BadRequestException('Payment amount mismatch');
      }

      const totalPoints = await this.settlePayment(
        queryRunner,
        payment,
        expectedAmount,
        Number(payment.bonus_points || 0),
        paymentRef,
        payment.payment_method,
        payload,
        signature || null,
      );

      await queryRunner.query(
        `UPDATE ${TABLE_PAYMENT_TXN}
         SET status = 'CONFIRMED', provider_payload = $2, signature = $3, confirmed_at = NOW(), updated_at = NOW()
         WHERE payment_ref = $1`,
        [paymentRef, JSON.stringify(payload), signature || null]
      );

      await queryRunner.commitTransaction();
      this.notifyPaymentConfirmed(payment, paymentRef, totalPoints);
      const balance = await this.getBalance(payment.passenger_id);
      return {
        success: true,
        status: 'CONFIRMED',
        paymentRef,
        pointsAdded: totalPoints,
        providerReady: this.isPaymentProviderReady(),
        balance,
      };
    } catch (err) {
      await queryRunner.rollbackTransaction();
      if (err instanceof BadRequestException) throw err;
      this.logger.error(`Webhook processing failed for ${paymentRef}: ${err.message}`);
      throw new InternalServerErrorException('ไม่สามารถประมวลผลการชำระเงินได้');
    } finally {
      await queryRunner.release();
    }
  }

  /**
   * Passenger "I have paid" / status refresh. It NEVER credits points on the passenger's word.
   * With Omise it asks Omise for the charge status and settles only a successful charge;
   * otherwise the top-up stays PENDING until finance approves it in the admin console.
   */
  async confirmTopup(passengerId: string, paymentRef: string) {
    if (!paymentRef) throw new BadRequestException('กรุณาระบุรหัสอ้างอิงการชำระเงิน');
    const rows = await this.dataSource.query(
      `SELECT payment_ref, status, provider_name, provider_payload FROM ${TABLE_PAYMENT_TXN}
        WHERE payment_ref = $1 AND passenger_id = $2 LIMIT 1`,
      [paymentRef, passengerId],
    );
    if (!rows.length) throw new BadRequestException('ไม่พบรหัสอ้างอิงการชำระเงินนี้');
    const row = rows[0];

    if (row.status === 'PENDING' && row.provider_name === 'OMISE' && omiseEnabled()) {
      try {
        await this.syncOmiseTopup(row);
      } catch (err: any) {
        this.logger.warn(`Omise status check failed for ${paymentRef}: ${err?.message || err}`);
      }
    }

    const fresh = await this.getTopupStatus(passengerId, paymentRef);
    if (fresh?.status !== 'CONFIRMED' && fresh?.status !== 'FAILED') {
      return { ...fresh, message: 'ยังไม่ได้รับการยืนยันการชำระเงิน ระบบจะเติมแต้มให้อัตโนมัติเมื่อธนาคารยืนยัน' };
    }
    return fresh;
  }

  /** Applies the charge state held by Omise to one pending top-up. Returns true when points were credited. */
  private async syncOmiseTopup(row: { payment_ref: string; provider_payload: any }): Promise<boolean> {
    const chargeId = this.omiseChargeIdOf(row);
    if (!chargeId) return false;
    const charge = await retrieveCharge(chargeId);
    if (charge.status === 'successful' && charge.paid) {
      const result: any = await this.settleOmiseCharge(charge);
      return !result.alreadyConfirmed;
    }
    if (charge.status === 'failed' || charge.status === 'expired') {
      await this.markPaymentFailed(row.payment_ref, charge.status);
    }
    return false;
  }

  /** Recovers top-ups whose webhook never arrived. QR codes live 24 h at most, so 3 days is ample. */
  async reconcilePendingOmiseTopups(limit = 50): Promise<{ checked: number; settled: number }> {
    if (!omiseEnabled()) return { checked: 0, settled: 0 };
    const rows: any[] = await this.dataSource.query(
      `SELECT payment_ref, provider_payload FROM ${TABLE_PAYMENT_TXN}
        WHERE status = 'PENDING' AND provider_name = 'OMISE'
          AND created_at < NOW() - INTERVAL '2 minutes'
          AND created_at > NOW() - INTERVAL '3 days'
        ORDER BY updated_at ASC
        LIMIT $1`,
      [limit],
    );
    let settled = 0;
    for (const row of rows) {
      try {
        if (await this.syncOmiseTopup(row)) settled++;
      } catch (err: any) {
        this.logger.error(`Top-up ${row.payment_ref} could not be reconciled: ${err?.message || err}`);
      }
      // Move it to the back of the queue so one stuck row cannot starve the others.
      await this.dataSource.query(
        `UPDATE ${TABLE_PAYMENT_TXN} SET updated_at = NOW() WHERE payment_ref = $1 AND status = 'PENDING'`,
        [row.payment_ref],
      );
    }
    return { checked: rows.length, settled };
  }

  private omiseChargeIdOf(row: any): string | null {
    try {
      const p = typeof row.provider_payload === 'string' ? JSON.parse(row.provider_payload) : row.provider_payload;
      return p?.chargeId || null;
    } catch {
      return null;
    }
  }

  private async markPaymentFailed(paymentRef: string, reason: string) {
    await this.dataSource.query(
      `UPDATE ${TABLE_PAYMENT_TXN} SET status = 'FAILED', updated_at = NOW() WHERE payment_ref = $1 AND status = 'PENDING'`,
      [paymentRef],
    );
    this.logger.warn(`Top-up ${paymentRef} marked FAILED (${reason})`);
  }

  /** Credits the wallet for a successful Omise charge. Idempotent and amount-checked. */
  async settleOmiseCharge(charge: OmiseCharge) {
    const paymentRef = charge.metadata?.payment_ref;
    if (!paymentRef) throw new BadRequestException('Omise charge has no payment_ref');
    if (!(charge.status === 'successful' && charge.paid) || (charge.currency || '').toLowerCase() !== 'thb') {
      throw new BadRequestException('Omise charge is not a successful THB payment');
    }
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      const rows = await queryRunner.query(`SELECT * FROM ${TABLE_PAYMENT_TXN} WHERE payment_ref = $1 FOR UPDATE`, [paymentRef]);
      if (!rows.length) throw new BadRequestException(`Unknown payment_ref ${paymentRef}`);
      const payment = rows[0];
      if (payment.status === 'CONFIRMED') {
        await queryRunner.commitTransaction();
        return { success: true, alreadyConfirmed: true, paymentRef };
      }
      if (this.omiseChargeIdOf(payment) !== charge.id) {
        throw new BadRequestException(`Charge ${charge.id} does not belong to ${paymentRef}`);
      }
      const amount = Number(payment.amount_baht);
      if (Math.round(amount * 100) !== charge.amount) {
        this.logger.error(`OMISE_AMOUNT_MISMATCH ${paymentRef} expected=${amount} got=${charge.amount / 100}`);
        throw new BadRequestException('Paid amount does not match the top-up');
      }
      const bonus = Number(payment.bonus_points || 0);
      const totalPoints = await this.settlePayment(
        queryRunner, payment, amount, bonus, paymentRef, 'PROMPTPAY',
        { provider: 'OMISE', chargeId: charge.id, settledAt: new Date().toISOString() }, null,
      );
      await queryRunner.query(
        `UPDATE ${TABLE_PAYMENT_TXN} SET status = 'CONFIRMED', confirmed_at = NOW(), updated_at = NOW() WHERE payment_ref = $1`,
        [paymentRef],
      );
      await queryRunner.commitTransaction();
      this.notifyPaymentConfirmed(payment, paymentRef, totalPoints);
      this.logger.log(`Top-up ${paymentRef} settled via Omise ${charge.id} (+${totalPoints} pts)`);
      return { success: true, paymentRef, totalPoints };
    } catch (err) {
      await queryRunner.rollbackTransaction();
      throw err;
    } finally {
      await queryRunner.release();
    }
  }

  /** POST /credit/webhook/omise: signature-checked, then re-fetched from Omise before acting. */
  async handleOmiseWebhook(rawBody: Buffer | undefined, signature?: string, timestamp?: string) {
    if (!verifyOmiseWebhookSignature(rawBody, signature, timestamp)) {
      throw new BadRequestException('Invalid Omise webhook signature');
    }
    let event: any;
    try {
      event = JSON.parse((rawBody as Buffer).toString('utf8'));
    } catch {
      throw new BadRequestException('Invalid webhook body');
    }
    const chargeId = event?.data?.object === 'charge' ? event.data.id : null;
    if (!chargeId || !['charge.complete', 'charge.expire', 'charge.update'].includes(event?.key)) {
      return { received: true, ignored: event?.key || 'unknown' };
    }
    const charge = await retrieveCharge(chargeId); // authoritative state, not the webhook body
    if (charge.status === 'successful' && charge.paid) {
      await this.settleOmiseCharge(charge);
    } else if ((charge.status === 'failed' || charge.status === 'expired') && charge.metadata?.payment_ref) {
      await this.markPaymentFailed(charge.metadata.payment_ref, charge.status);
    }
    return { received: true, status: charge.status };
  }

  /** Delivers what was paid for: pass days when the payment row says so, otherwise wallet points. */
  private async settlePayment(
    queryRunner: any,
    payment: { passenger_id: string; pass_package_id?: string | null; pass_days?: number | null },
    amount: number,
    bonus: number,
    paymentRef: string,
    paymentMethod: string,
    payload: any,
    signature: string | null,
  ): Promise<number> {
    if (!payment.pass_days) {
      return this.creditWalletFromPayment(
        queryRunner, payment.passenger_id, amount, bonus, paymentRef, paymentMethod, payload, signature,
      );
    }
    await grantPassDays(queryRunner, {
      passengerId: payment.passenger_id,
      days: Number(payment.pass_days),
      source: 'PURCHASE',
      packageId: payment.pass_package_id,
      referenceId: paymentRef,
    });
    if (payload) {
      await queryRunner.query(
        `UPDATE ${TABLE_PAYMENT_TXN}
         SET provider_payload = $2, signature = COALESCE($3, signature), updated_at = NOW()
         WHERE payment_ref = $1`,
        [paymentRef, JSON.stringify(payload), signature],
      );
    }
    return 0;
  }

  private async creditWalletFromPayment(
    queryRunner: any,
    passengerId: string,
    amount: number,
    bonus: number,
    paymentRef: string,
    paymentMethod: string,
    payload: any,
    signature: string | null,
  ): Promise<number> {
    const totalPoints = amount + bonus;
    const txPayload = {
      userId: passengerId,
      type: 'TOPUP',
      change: totalPoints,
      paymentRef,
    };
    const walletSignature = signTransaction(txPayload, this.txSecret);

    await queryRunner.query(
      `INSERT INTO ${TABLE_WALLET} (passenger_id, point_balance, updated_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (passenger_id)
       DO UPDATE SET point_balance = ${TABLE_WALLET}.point_balance + EXCLUDED.point_balance,
                     updated_at = NOW()`,
      [passengerId, totalPoints]
    );

    await queryRunner.query(
      `UPDATE passengers SET points_balance = points_balance + $1 WHERE id = $2`,
      [totalPoints, passengerId]
    );

    await queryRunner.query(
      `INSERT INTO ${TABLE_WALLET_TXN}
       (passenger_id, type, point_change, amount_baht, reference_id, status, signature, note, created_at)
       VALUES ($1, 'TOPUP', $2, $3, $4, 'SUCCESS', $5, $6, NOW())`,
      [
        passengerId,
        totalPoints,
        amount,
        paymentRef,
        walletSignature,
        `Top-up via ${paymentMethod}${signature ? ' / webhook verified' : ''}`,
      ]
    );

    if (payload) {
      await queryRunner.query(
        `UPDATE ${TABLE_PAYMENT_TXN}
         SET provider_payload = $2, signature = COALESCE($3, signature), updated_at = NOW()
         WHERE payment_ref = $1`,
        [paymentRef, JSON.stringify(payload), signature]
      );
    }

    return totalPoints;
  }

  /** True for rides requested under GOZIPP Pass, even if the feature is switched off mid-trip. */
  private async isPassRide(tripId: string): Promise<boolean> {
    try {
      const rows = await this.dataSource.query(
        `SELECT TRUE AS is_pass_ride FROM passenger_ride_access WHERE trip_id = $1`,
        [tripId],
      );
      return rows?.[0]?.is_pass_ride === true;
    } catch (err: any) {
      this.logger.warn(`Pass lookup failed for trip ${tripId}: ${err?.message || err}`);
      return false;
    }
  }

  async deductForRide(passengerId: string, tripId: string, amount: number, allowOverdraft = false): Promise<boolean> {
    if (amount <= 0) return true;
    if (await this.isPassRide(tripId)) return true; // covered by days, never by points

    const locked = await this.acquireLock(passengerId);
    if (!locked) return false;

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      const rows = await queryRunner.query(
        `SELECT passenger_id, point_balance
         FROM ${TABLE_WALLET}
         WHERE passenger_id = $1
         FOR UPDATE`,
        [passengerId]
      );

      if (!rows.length) {
        throw new BadRequestException('Wallet not found');
      }

      const currentBalance = Number(rows[0].point_balance);
      if (!allowOverdraft && currentBalance < amount) {
        throw new BadRequestException('ยอดเงินคงเหลือไม่เพียงพอ');
      }

      const newBalance = currentBalance - amount;
      await queryRunner.query(
        `UPDATE ${TABLE_WALLET}
         SET point_balance = $1, updated_at = NOW()
         WHERE passenger_id = $2`,
        [newBalance, passengerId]
      );

      await queryRunner.query(
        `UPDATE passengers
         SET points_balance = $1
         WHERE id = $2`,
        [newBalance, passengerId]
      );

      const txPayload = { userId: passengerId, type: 'DEDUCT', change: -amount, tripId };
      const signature = signTransaction(txPayload, this.txSecret);

      await queryRunner.query(
        `INSERT INTO ${TABLE_WALLET_TXN}
         (passenger_id, type, point_change, reference_id, trip_id, status, signature, note, created_at)
         VALUES ($1, 'DEDUCT', $2, $3, $4, 'SUCCESS', $5, $6, NOW())`,
        [passengerId, -amount, tripId, tripId, signature, allowOverdraft && currentBalance < amount ? 'Emergency ride overdraft' : 'Ride charge']
      );

      await queryRunner.commitTransaction();
      return true;
    } catch (err) {
      await queryRunner.rollbackTransaction();
      return false;
    } finally {
      await queryRunner.release();
      await this.releaseLock(passengerId);
    }
  }

  async refundForRide(passengerId: string, tripId: string, amount: number, note = 'Ride cancellation refund'): Promise<boolean> {
    if (amount <= 0) return true;
    if (await this.isPassRide(tripId)) return true; // no points were taken, so none go back

    const locked = await this.acquireLock(passengerId);
    if (!locked) return false;

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      // Idempotency: guarantee a cancelled trip can never receive duplicate refunds under race conditions
      const existingRefund = await queryRunner.query(
        `SELECT id FROM ${TABLE_WALLET_TXN}
         WHERE (trip_id = $1 OR reference_id = $1) AND type = 'REFUND' AND status = 'SUCCESS'
         LIMIT 1
         FOR UPDATE`,
        [tripId],
      );
      if (existingRefund && existingRefund.length > 0) {
        await queryRunner.rollbackTransaction();
        this.logger.warn(`Duplicate refund suppressed for trip ${tripId}`);
        return true;
      }

      const txPayload = { userId: passengerId, type: 'REFUND', change: amount, tripId };
      const signature = signTransaction(txPayload, this.txSecret);

      await queryRunner.query(
        `INSERT INTO ${TABLE_WALLET}
         (passenger_id, point_balance, updated_at)
         VALUES ($1, $2, NOW())
         ON CONFLICT (passenger_id)
         DO UPDATE SET point_balance = ${TABLE_WALLET}.point_balance + EXCLUDED.point_balance,
                       updated_at = NOW()`,
        [passengerId, amount]
      );

      // Keep legacy/read-model passengers.points_balance synchronized with wallet.point_balance
      await queryRunner.query(
        `UPDATE passengers
         SET points_balance = COALESCE(points_balance, 0) + $2, updated_at = NOW()
         WHERE id = $1`,
        [passengerId, amount],
      );

      await queryRunner.query(
        `INSERT INTO ${TABLE_WALLET_TXN}
         (passenger_id, type, point_change, reference_id, trip_id, status, signature, note, created_at)
         VALUES ($1, 'REFUND', $2, $3, $4, 'SUCCESS', $5, $6, NOW())`,
        [passengerId, amount, tripId, tripId, signature, note]
      );

      await queryRunner.commitTransaction();
      return true;
    } catch (err) {
      await queryRunner.rollbackTransaction();
      this.logger.error(`Refund failed for passenger ${passengerId}: ${err.message}`);
      return false;
    } finally {
      await queryRunner.release();
      await this.releaseLock(passengerId);
    }
  }

  async consumeFreeRide(passengerId: string, tripId: string): Promise<boolean> {
    const result = await this.dataSource.query(
      `UPDATE passengers
       SET free_rides_remaining = GREATEST(free_rides_remaining - 1, 0),
           updated_at = NOW()
       WHERE id = $1 AND free_rides_remaining > 0
       RETURNING free_rides_remaining`,
      [passengerId]
    );

    if (!result.length) {
      this.logger.warn(`Free ride was not available for passenger ${passengerId} on trip ${tripId}`);
      return false;
    }

    return true;
  }

  /** With a referenceId the same bonus is never paid twice. */
  async addBonusPoints(passengerId: string, points: number, note: string = 'Referral Bonus', referenceId?: string): Promise<void> {
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      await queryRunner.query(
        `INSERT INTO ${TABLE_WALLET} (passenger_id, point_balance, updated_at)
         VALUES ($1, $2, NOW())
         ON CONFLICT (passenger_id)
         DO UPDATE SET point_balance = ${TABLE_WALLET}.point_balance + EXCLUDED.point_balance,
                       updated_at = NOW()`,
        [passengerId, points]
      );
      // The wallet row is locked by the write above, so a parallel repeat waits and then finds this reference.
      if (referenceId) {
        const [paid] = await queryRunner.query(`SELECT 1 FROM ${TABLE_WALLET_TXN} WHERE reference_id = $1 LIMIT 1`, [referenceId]);
        if (paid) {
          await queryRunner.rollbackTransaction();
          return;
        }
      }

      await queryRunner.query(
        `UPDATE passengers SET points_balance = points_balance + $1 WHERE id = $2`,
        [points, passengerId]
      );

      const txPayload = { userId: passengerId, type: 'BONUS', change: points, ts: Date.now() };
      const signature = signTransaction(txPayload, this.txSecret);

      await queryRunner.query(
        `INSERT INTO ${TABLE_WALLET_TXN}
         (passenger_id, type, point_change, reference_id, status, signature, note, created_at)
         VALUES ($1, 'BONUS', $2, $3, 'SUCCESS', $4, $5, NOW())`,
        [passengerId, points, referenceId ?? `REF-${Date.now()}`, signature, note]
      );

      await queryRunner.commitTransaction();
      this.logger.log(`Wallet Bonus Points Success: User ${passengerId} +${points} pts`);
    } catch (err) {
      await queryRunner.rollbackTransaction();
      this.logger.error(`Bonus points failed for User ${passengerId}: ${err.message}`);
      throw err;
    } finally {
      await queryRunner.release();
    }
  }

  // ===================================================================
  // DRIVER POINTS WALLET (RECRUIT / share awards — points only, no payouts)
  // ===================================================================

  /** Current points balance of a driver (read model on `drivers.points_balance`). */
  async getDriverBalance(driverId: string): Promise<number> {
    const rows = await this.dataSource.query(
      `SELECT COALESCE(points_balance, 0) AS bal FROM drivers WHERE id = $1`,
      [driverId],
    );
    return rows.length ? Number(rows[0].bal) || 0 : 0;
  }

  /**
   * Award points to a driver wallet (driver recruit / share bonus).
   *
   * Same guarantees as the passenger ledger: Redis lock per driver, one DB
   * transaction, `drivers.points_balance` kept in sync as a read model, and a
   * signed `driver_wallet_transactions` row. Points only — no cash withdrawal.
   */
  async addDriverBonusPoints(
    driverId: string,
    points: number,
    note = 'Driver bonus',
    referenceId?: string,
    type = 'BONUS',
  ): Promise<{ success: boolean; newBalance: number }> {
    if (!(points > 0)) {
      throw new BadRequestException('points must be a positive number');
    }

    const lockKey = `lock:driver:${driverId}:credit`;
    const locked = await this.redis.set(lockKey, 'LOCKED', 'EX', 5, 'NX');
    if (locked !== 'OK') {
      throw new ServiceUnavailableException('Driver wallet is busy, please retry');
    }

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      const found = await queryRunner.query(`SELECT id FROM drivers WHERE id = $1 FOR UPDATE`, [driverId]);
      if (!found.length) {
        throw new BadRequestException('Driver not found');
      }

      // A referral is paid once per new passenger. (Share awards reuse one reference, so only this type.)
      if (type === 'REFERRAL') {
        const [paid] = await queryRunner.query(
          `SELECT 1 FROM ${TABLE_DRIVER_WALLET_TXN} WHERE reference_id = $1 AND type = 'REFERRAL' LIMIT 1`,
          [referenceId],
        );
        if (paid) {
          await queryRunner.rollbackTransaction();
          return { success: true, newBalance: await this.getDriverBalance(driverId) };
        }
      }

      await queryRunner.query(
        `INSERT INTO ${TABLE_DRIVER_WALLET} (driver_id, point_balance, updated_at)
         VALUES ($1, $2, NOW())
         ON CONFLICT (driver_id)
         DO UPDATE SET point_balance = ${TABLE_DRIVER_WALLET}.point_balance + EXCLUDED.point_balance,
                       updated_at = NOW()`,
        [driverId, points],
      );

      await queryRunner.query(
        `UPDATE drivers SET points_balance = COALESCE(points_balance, 0) + $1, updated_at = NOW()
          WHERE id = $2`,
        [points, driverId],
      );

      // Read the balance back through the ledger row, so concurrent awards
      // cannot return a stale value.
      const balanceRow = await queryRunner.query(
        `SELECT point_balance FROM ${TABLE_DRIVER_WALLET} WHERE driver_id = $1`,
        [driverId],
      );

      const txPayload = { userId: driverId, type, change: points, ts: Date.now() };
      const signature = signTransaction(txPayload, this.txSecret);

      await queryRunner.query(
        `INSERT INTO ${TABLE_DRIVER_WALLET_TXN}
           (driver_id, type, point_change, reference_id, status, signature, note, created_at)
         VALUES ($1, $2, $3, $4, 'SUCCESS', $5, $6, NOW())`,
        [driverId, type, points, referenceId || `REF-${Date.now()}`, signature, note],
      );

      await queryRunner.commitTransaction();
      const newBalance = Number(balanceRow?.[0]?.point_balance ?? 0) || 0;
      this.logger.log(`Driver wallet bonus: Driver ${driverId} +${points} pts (${type})`);
      return { success: true, newBalance };
    } catch (err: any) {
      await queryRunner.rollbackTransaction();
      this.logger.error(`Driver bonus points failed for Driver ${driverId}: ${err?.message || err}`);
      throw err;
    } finally {
      await queryRunner.release();
      await this.redis.del(lockKey).catch(() => undefined);
    }
  }

  // ===================================================================
  // PHASE 3: ENTERPRISE ADMIN FINANCE, TOP-UPS, REFUNDS & RECONCILIATION
  // ===================================================================

  async listAdminTopups(status?: string, limit = 50) {
    const safeLimit = Math.min(200, Math.max(1, Number(limit) || 50));
    try {
      const params: any[] = [];
      let whereClause = '';
      if (status && status !== 'ALL') {
        params.push(status.toUpperCase());
        whereClause = `WHERE pt.status = $1`;
      }
      params.push(safeLimit);

      const rows = await this.dataSource.query(
        `SELECT pt.payment_ref, pt.passenger_id, p.name AS passenger_name, p.phone AS passenger_phone,
                pt.provider_name, pt.payment_method, pt.amount_baht, pt.bonus_points, pt.pass_package_id, pt.pass_days, pt.status,
                pt.created_at, pt.confirmed_at
         FROM ${TABLE_PAYMENT_TXN} pt
         LEFT JOIN passengers p ON p.id = pt.passenger_id
         ${whereClause}
         ORDER BY pt.created_at DESC
         LIMIT $${params.length}`,
        params,
      );

      return rows.map((r: any) => ({
        paymentRef: r.payment_ref,
        passengerId: r.passenger_id,
        passengerName: r.passenger_name || 'ผู้โดยสาร',
        passengerPhone: r.passenger_phone || '-',
        providerName: r.provider_name,
        paymentMethod: r.payment_method,
        amountBaht: Number(r.amount_baht) || 0,
        bonusPoints: Number(r.bonus_points) || 0,
        passPackageId: r.pass_package_id ?? null,
        passDays: Number(r.pass_days) || 0,
        status: r.status,
        createdAt: r.created_at,
        confirmedAt: r.confirmed_at,
      }));
    } catch {
      return [];
    }
  }

  async adminVerifyTopup(paymentRef: string, adminActor: string, note?: string) {
    if (!paymentRef) throw new BadRequestException('กรุณาระบุรหัสอ้างอิงรายการเติมเงิน');
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      const rows = await queryRunner.query(
        `SELECT * FROM ${TABLE_PAYMENT_TXN} WHERE payment_ref = $1 FOR UPDATE`,
        [paymentRef],
      );
      if (!rows.length) {
        throw new BadRequestException(`ไม่พบรายการเติมเงินรหัส ${paymentRef}`);
      }
      const payment = rows[0];
      if (payment.status === 'CONFIRMED') {
        await queryRunner.commitTransaction();
        return {
          success: true,
          alreadyConfirmed: true,
          paymentRef,
          balance: await this.getBalance(payment.passenger_id),
          message: 'รายการนี้ได้รับการยืนยันไปแล้วก่อนหน้านี้',
        };
      }

      const amount = Number(payment.amount_baht) || 0;
      const bonus = Number(payment.bonus_points) || 0;
      const totalPoints = await this.settlePayment(
        queryRunner,
        payment,
        amount,
        bonus,
        paymentRef,
        payment.payment_method || 'ADMIN_SLIP_VERIFY',
        { verifiedByAdmin: adminActor, note: note || 'อนุมัติสลิปโดยฝ่ายการเงิน', verifiedAt: new Date().toISOString() },
        null,
      );

      await queryRunner.query(
        `UPDATE ${TABLE_PAYMENT_TXN}
         SET status = 'CONFIRMED', confirmed_at = NOW(), updated_at = NOW()
         WHERE payment_ref = $1`,
        [paymentRef],
      );

      await queryRunner.commitTransaction();
      this.notifyPaymentConfirmed(payment, paymentRef, totalPoints);
      return {
        success: true,
        paymentRef,
        pointsAdded: totalPoints,
        balance: await this.getBalance(payment.passenger_id),
        message: payment.pass_package_id
          ? `อนุมัติการซื้อ GOZIPP Pass ${paymentRef} (+${payment.pass_days} วัน) สำเร็จ`
          : `อนุมัติรายการเติมเงิน ${paymentRef} (+${totalPoints} แต้ม) สำเร็จ`,
      };
    } catch (err) {
      await queryRunner.rollbackTransaction();
      throw err;
    } finally {
      await queryRunner.release();
    }
  }

  async adminRejectTopup(paymentRef: string, adminActor: string, reason: string) {
    if (!paymentRef) throw new BadRequestException('กรุณาระบุรหัสอ้างอิงรายการเติมเงิน');
    const rows = await this.dataSource.query(
      `UPDATE ${TABLE_PAYMENT_TXN}
       SET status = 'FAILED',
           provider_payload = COALESCE(provider_payload, '{}'::jsonb) || $2::jsonb, -- keep chargeId: a late payment must still settle
           updated_at = NOW()
       WHERE payment_ref = $1 AND status = 'PENDING'
       RETURNING payment_ref`,
      [paymentRef, JSON.stringify({ rejectedBy: adminActor, reason: reason || 'สลิปไม่ถูกต้อง', rejectedAt: new Date().toISOString() })],
    );
    if (!rows.length) {
      throw new BadRequestException('ไม่พบรายการที่รอดำเนินการ (PENDING) หรือรายการถูกตัดสินไปแล้ว');
    }
    return { success: true, paymentRef, status: 'FAILED', message: `ปฏิเสธรายการเติมเงิน ${paymentRef} เรียบร้อยแล้ว` };
  }

  async adminAdjustPoints(passengerId: string, pointsDelta: number, reason: string, adminActor = 'ADMIN') {
    if (passengerPassEnabled()) throw new BadRequestException('ระบบแต้มปิดแล้ว กรุณาปรับเป็นวันใช้งานแทน');
    if (!passengerId) throw new BadRequestException('กรุณาระบุผู้โดยสาร');
    const delta = Number(pointsDelta);
    if (!Number.isFinite(delta) || delta === 0) {
      throw new BadRequestException('จำนวนแต้มที่ปรับปรุงต้องไม่เป็น 0');
    }

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      const paxRows = await queryRunner.query(
        `SELECT id, points_balance FROM passengers WHERE id = $1 FOR UPDATE`,
        [passengerId],
      );
      if (!paxRows.length) throw new BadRequestException('ไม่พบข้อมูลผู้โดยสาร');

      // Ensure wallet row exists and stays 100% synced with passengers.points_balance
      await queryRunner.query(
        `INSERT INTO ${TABLE_WALLET} (passenger_id, point_balance, updated_at)
         VALUES ($1, $2, NOW())
         ON CONFLICT (passenger_id) DO NOTHING`,
        [passengerId, Number(paxRows[0].points_balance) || 0],
      );

      const walletRows = await queryRunner.query(
        `SELECT point_balance FROM ${TABLE_WALLET} WHERE passenger_id = $1 FOR UPDATE`,
        [passengerId],
      );
      const current = Number(walletRows[0]?.point_balance ?? paxRows[0].points_balance ?? 0);
      const newBalance = Math.max(0, current + delta);
      const actualDelta = newBalance - current;

      await queryRunner.query(
        `UPDATE ${TABLE_WALLET} SET point_balance = $1, updated_at = NOW() WHERE passenger_id = $2`,
        [newBalance, passengerId],
      );
      await queryRunner.query(
        `UPDATE passengers SET points_balance = $1, updated_at = NOW() WHERE id = $2`,
        [newBalance, passengerId],
      );

      const refId = `ADM-ADJ-${Date.now()}`;
      const sig = signTransaction({ userId: passengerId, type: 'ADMIN_ADJUST', change: actualDelta, refId }, this.txSecret);

      await queryRunner.query(
        `INSERT INTO ${TABLE_WALLET_TXN}
         (passenger_id, type, point_change, amount_baht, reference_id, status, signature, note, created_at)
         VALUES ($1, 'ADMIN_ADJUST', $2, 0, $3, 'SUCCESS', $4, $5, NOW())`,
        [passengerId, actualDelta, refId, sig, `[${adminActor}] ${reason || 'ปรับปรุงแต้มโดยแอดมิน'}`],
      );

      await queryRunner.commitTransaction();
      return {
        success: true,
        newBalance,
        actualDelta,
        referenceId: refId,
        message: `ปรับปรุงแต้มสำเร็จ (ยอดคงเหลือใหม่: ${newBalance} แต้ม • บันทึกบัญชีคู่แล้ว)`,
      };
    } catch (err) {
      await queryRunner.rollbackTransaction();
      throw err;
    } finally {
      await queryRunner.release();
    }
  }

  async adminRefundPoints(params: {
    passengerId: string;
    tripId?: string;
    points: number;
    reason: string;
    adminActor: string;
  }) {
    if (passengerPassEnabled()) throw new BadRequestException('ระบบแต้มปิดแล้ว กรุณาชดเชยเป็นวันใช้งานแทน');
    const pts = Number(params.points);
    if (!params.passengerId || !Number.isFinite(pts) || pts <= 0) {
      throw new BadRequestException('กรุณาระบุรหัสผู้โดยสารและจำนวนแต้มที่ต้องการคืน (> 0)');
    }
    if (!params.reason || !params.reason.trim()) {
      throw new BadRequestException('กรุณาระบุเหตุผลในการคืนแต้ม (Refund Reason)');
    }

    const refId = params.tripId ? `REFUND-TRIP-${params.tripId}` : `REFUND-${Date.now()}`;

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      if (params.tripId) {
        const dup = await queryRunner.query(
          `SELECT id FROM ${TABLE_WALLET_TXN} WHERE reference_id = $1 AND status = 'SUCCESS' LIMIT 1`,
          [refId],
        );
        if (dup.length > 0) {
          throw new BadRequestException('ทริปนี้ได้รับการคืนแต้ม (Refund) ไปเรียบร้อยแล้ว ไม่สามารถคืนซ้ำได้');
        }
      }

      const paxRows = await queryRunner.query(
        `SELECT id, points_balance FROM passengers WHERE id = $1 FOR UPDATE`,
        [params.passengerId],
      );
      if (!paxRows.length) throw new BadRequestException('ไม่พบข้อมูลผู้โดยสาร');

      await queryRunner.query(
        `INSERT INTO ${TABLE_WALLET} (passenger_id, point_balance, updated_at)
         VALUES ($1, $2, NOW())
         ON CONFLICT (passenger_id) DO UPDATE SET point_balance = ${TABLE_WALLET}.point_balance + $3, updated_at = NOW()`,
        [params.passengerId, (Number(paxRows[0].points_balance) || 0) + pts, pts],
      );

      const updatedPax = await queryRunner.query(
        `UPDATE passengers SET points_balance = COALESCE(points_balance, 0) + $1, updated_at = NOW()
         WHERE id = $2 RETURNING points_balance`,
        [pts, params.passengerId],
      );
      const newBalance = Number(updatedPax[0]?.points_balance) || pts;

      const sig = signTransaction({ userId: params.passengerId, type: 'REFUND', change: pts, refId }, this.txSecret);

      await queryRunner.query(
        `INSERT INTO ${TABLE_WALLET_TXN}
         (passenger_id, type, point_change, amount_baht, reference_id, trip_id, status, signature, note, created_at)
         VALUES ($1, 'REFUND', $2, 0, $3, $4, 'SUCCESS', $5, $6, NOW())`,
        [
          params.passengerId,
          pts,
          refId,
          params.tripId || null,
          sig,
          `[REFUND โดย ${params.adminActor}] ${params.reason.trim()}`,
        ],
      );

      await queryRunner.commitTransaction();
      return {
        success: true,
        referenceId: refId,
        refundedPoints: pts,
        newBalance,
        message: `คืนแต้มจำนวน ${pts} แต้มสำเร็จ (ยอดใหม่: ${newBalance} แต้ม)`,
      };
    } catch (err) {
      await queryRunner.rollbackTransaction();
      throw err;
    } finally {
      await queryRunner.release();
    }
  }

  async reconcileAllWallets(autoHeal = false) {
    try {
      const rows = await this.dataSource.query(
        `SELECT p.id AS passenger_id, p.name, p.phone,
                COALESCE(p.points_balance, 0) AS passenger_balance,
                w.point_balance AS wallet_balance,
                COALESCE((SELECT SUM(wt.point_change) FROM ${TABLE_WALLET_TXN} wt WHERE wt.passenger_id = p.id AND wt.status = 'SUCCESS'), 0) AS ledger_sum,
                (SELECT COUNT(*) FROM ${TABLE_WALLET_TXN} wt WHERE wt.passenger_id = p.id) AS txn_count
         FROM passengers p
         LEFT JOIN ${TABLE_WALLET} w ON w.passenger_id = p.id
         LIMIT 500`,
      );

      const discrepancies: any[] = [];
      let healedCount = 0;

      for (const r of rows) {
        const paxBal = Number(r.passenger_balance) || 0;
        const walBal = r.wallet_balance !== null && r.wallet_balance !== undefined ? Number(r.wallet_balance) : null;
        const txnCount = Number(r.txn_count) || 0;
        const ledgerSum = Number(r.ledger_sum) || 0;

        const hasWalletMismatch = walBal !== null && Math.abs(paxBal - walBal) >= 0.01;
        const hasLedgerMismatch = txnCount > 0 && walBal !== null && Math.abs(walBal - ledgerSum) >= 0.01;

        if (hasWalletMismatch || hasLedgerMismatch) {
          const authoritative = walBal !== null ? walBal : paxBal;
          discrepancies.push({
            passengerId: r.passenger_id,
            name: r.name,
            phone: r.phone,
            passengerBalance: paxBal,
            walletBalance: walBal,
            ledgerSum,
          });

          if (autoHeal) {
            await this.dataSource.query(
              `INSERT INTO ${TABLE_WALLET} (passenger_id, point_balance, updated_at)
               VALUES ($1, $2, NOW())
               ON CONFLICT (passenger_id) DO UPDATE SET point_balance = $2, updated_at = NOW()`,
              [r.passenger_id, authoritative],
            );
            await this.dataSource.query(
              `UPDATE passengers SET points_balance = $1, updated_at = NOW() WHERE id = $2`,
              [authoritative, r.passenger_id],
            );
            healedCount++;
          }
        }
      }

      return {
        checkedCount: rows.length,
        isHealthy: discrepancies.length === 0,
        discrepanciesCount: discrepancies.length,
        healedCount,
        discrepancies: discrepancies.slice(0, 50),
        checkedAt: new Date().toISOString(),
      };
    } catch (err: any) {
      return {
        checkedCount: 0,
        isHealthy: true,
        discrepanciesCount: 0,
        healedCount: 0,
        discrepancies: [],
        note: err?.message,
        checkedAt: new Date().toISOString(),
      };
    }
  }
}
