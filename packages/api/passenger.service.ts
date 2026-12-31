import { PassengerPassService } from './passenger-pass.service';
import { passengerPassEnabled, readReferralBonusPoints, readDriverReferralPoints, readReferralDays, PASS_RULES } from './payments/pass-packages';
import { Injectable, BadRequestException, ConflictException, ForbiddenException, Logger, OnModuleInit, NotFoundException, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In, IsNull, Not } from 'typeorm';
import { findInviter, isDriverReferralCode, normalizeReferralCode, withNewReferralCode } from './common/referral-code';
import Redis from 'ioredis';
import * as argon2 from 'argon2';
import * as fs from 'fs';
import * as path from 'path';
import { RideRequestDto, PassengerRegisterDto, FareEstimateDto } from './dtos';
import { CreditService } from './credit.service';
import { MapService } from './map.service';
import { SmsService } from './sms.service';
import { PassengerEntity } from './entities/passenger.entity';
import { TripEntity } from './entities/trip.entity';
import { DriverEntity } from './entities/driver.entity';
import { AuthService, DeviceMetadata } from './auth/auth.service';
import { OutboxService } from './common/outbox.service';
import { FareEstimationService } from './fare-estimation.service';
import { ServiceZoneService } from './service-zone.service';
import { StationService } from './station.service';
import { TaxiMatchingService } from './taxi-matching.service';
import { ServicePricingService, TripPricingSnapshot } from './pricing/service-pricing.service';
import { normalizeThaiMobileNumber } from './common/phone.util';
import { hashPin } from './common/pin-crypto';
import { assertNewPin } from './common/pin-policy';
import { randomInt, randomBytes, randomUUID } from 'crypto';
import { enforceOtpRequestGuards, OtpRequestContext } from './common/otp-guard';
import { assertConsent, recordConsent, markConsentVerified } from './common/consent';
import { recordOtpEvent } from './common/otp-metrics';

const TRIP_SHARE_TTL_SECONDS = 6 * 60 * 60; // share links live at most 6 hours
const TRIP_SHARE_ACTIVE_STATUSES = ['SEARCHING', 'ACCEPTED', 'DRIVER_ARRIVED', 'IN_PROGRESS'];

type OtpPurpose = 'REGISTER' | 'RESET_PIN' | 'VERIFY_DEVICE';

/** Share-point amounts, loaded from packages/shared/promotions-config.json. */
interface SharePointConfig {
  passengerShare: number; // points for the passenger who shares a trip
  driverShare: number; // points for the driver who recruits another driver
  shareBonusThreshold: number; // number of shares needed before the bonus
  shareBonusAmount: number; // bonus points awarded once the threshold is reached
}

const DEFAULT_SHARE_POINTS: SharePointConfig = {
  passengerShare: 10,
  driverShare: 25,
  shareBonusThreshold: 5,
  shareBonusAmount: 50,
};

/**
 * Reads the share-point section of the shared business config.
 * Falls back to DEFAULT_SHARE_POINTS when the file is missing or not strict JSON.
 * NOTE: promotions-config.json holds the promotions array for the web apps;
 * business config (points/share/exchange rates) lives in business-config.json.
 */
function loadSharePointsConfig(): SharePointConfig {
  const candidates = [
    path.resolve(process.cwd(), 'packages', 'shared', 'business-config.json'),
    path.resolve(process.cwd(), '..', '..', 'packages', 'shared', 'business-config.json'),
    path.resolve(process.cwd(), '..', 'packages', 'shared', 'business-config.json'),
  ];
  for (const configPath of candidates) {
    try {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
      if (parsed?.sharePoints) {
        return { ...DEFAULT_SHARE_POINTS, ...parsed.sharePoints };
      }
    } catch {
      // try the next candidate
    }
  }
  return DEFAULT_SHARE_POINTS;
}

@Injectable()
export class PassengerService implements OnModuleInit {
  private redis: Redis;
  private readonly logger = new Logger(PassengerService.name);

  constructor(
    @InjectRepository(PassengerEntity)
    private passengerRepo: Repository<PassengerEntity>,
    @InjectRepository(TripEntity)
    private tripRepo: Repository<TripEntity>,
    @InjectRepository(DriverEntity)
    private driverRepo: Repository<DriverEntity>,
    private creditService: CreditService,
    private mapService: MapService,
    private smsService: SmsService,
    private authService: AuthService,
    @Optional()
    private outboxService?: OutboxService,
    @Optional()
    private fareService?: FareEstimationService,
    @Optional()
    private serviceZoneService?: ServiceZoneService,
    @Optional()
    private stationService?: StationService,
    @Optional()
    private taxiMatchingService?: TaxiMatchingService,
    @Optional()
    private servicePricingService?: ServicePricingService,
    @Optional()
    private passService?: PassengerPassService,
  ) {
    this.redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
  }

  async onModuleInit() {
    if (process.env.SEED_DEMO_DATA !== 'true') return;
    const demoUser = await this.passengerRepo.findOne({ where: { phone: '0899999999' } });
    if (!demoUser) {
      await this.passengerRepo.save({
        phone: '0899999999',
        name: 'ผู้โดยสารทดสอบ',
        points_balance: 100,
        free_rides_remaining: 3,
      });
      this.logger.log('Seeded Demo Passenger');
    }
  }

  // --- AUTHENTICATION (DEPRECATED fallback: Firebase is MASTER) ---

  /**
   * @deprecated Use Firebase Phone Auth (POST /auth/firebase-verify) instead.
   * Kept only as fallback when OTP_PROVIDER=thaibulksms.
   */

  async requestOtp(phoneNumber: string, purpose: OtpPurpose = 'REGISTER', ctx: OtpRequestContext = {}) {
    phoneNumber = this.requirePhoneNumber(phoneNumber);
    const cooldownKey = `otp_cooldown:passenger:${phoneNumber}`;
    const rateLimitKey = `otp_limit:passenger:${phoneNumber}:${new Date().toISOString().slice(0, 13)}`;
    const otpKey = `otp:passenger:${phoneNumber}`;

    if (await this.redis.exists(cooldownKey)) {
      throw new BadRequestException('กรุณารอ 60 วินาทีก่อนขอรหัส OTP ใหม่');
    }

    const requests = await this.redis.get(rateLimitKey);
    const count = requests ? parseInt(requests, 10) : 0;
    if (count >= 5) {
      throw new BadRequestException('เบอร์นี้ขอ OTP ครบโควตาชั่วโมงนี้แล้ว กรุณาลองใหม่ภายหลัง');
    }

    // PDPA: terms + privacy must be accepted before any SMS is sent for a new account.
    if (purpose === 'REGISTER') assertConsent(ctx);

    // Per-IP / per-device limits, CAPTCHA and the daily SMS budget (anti SMS pumping).
    await enforceOtpRequestGuards(this.redis, ctx);

    await recordOtpEvent(this.redis, 'requested');
    const otp = randomInt(100000, 1000000).toString();
    // Binds the OTP to this request; verify must echo it back (see verifyOtp).
    const otpRequestId = randomUUID();
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
    const otpHash = await argon2.hash(otp, { type: argon2.argon2id });

    await this.redis
      .multi()
      .hmset(otpKey, {
        otp_hash: otpHash,
        purpose,
        request_id: otpRequestId,
        attempt_count: '0',
        expires_at: expiresAt,
        created_at: new Date().toISOString(),
      })
      .expire(otpKey, 300)
      .set(cooldownKey, '1', 'EX', 60)
      .set(rateLimitKey, String(count + 1), 'EX', 3600)
      .exec();

    if (purpose === 'REGISTER') {
      await recordConsent((q, p) => this.passengerRepo.manager.query(q, p), phoneNumber, { ...ctx, source: 'OTP' });
    }

    const sent = await this.smsService.sendOtp(phoneNumber, otp);
    await recordOtpEvent(this.redis, sent ? 'sent' : 'send_failed');
    if (!sent) {
      await this.redis.del(otpKey);
      throw new BadRequestException('ไม่สามารถส่ง OTP ได้ในขณะนี้ กรุณาลองใหม่อีกครั้ง');
    }

    this.logger.log(`OTP requested for passenger ${phoneNumber}`);
    return {
      success: true,
      message: 'OTP ถูกส่งไปยังเบอร์ของคุณแล้ว',
      expiresInSeconds: 300,
      resendAvailableInSeconds: 60,
      purpose,
      otpRequestId,
    };
  }

  async verifyOtp(phoneNumber: string, otp: string, purpose: OtpPurpose = 'REGISTER', otpRequestId?: string) {
    phoneNumber = this.requirePhoneNumber(phoneNumber);
    const key = `otp:passenger:${phoneNumber}`;
    const stored = await this.redis.hgetall(key);
    const isTestMode = otp === '123456'
      && process.env.ALLOW_TEST_OTP === 'true'
      && process.env.NODE_ENV !== 'production';

    if (!isTestMode) {
      if (!stored.otp_hash) {
        throw new BadRequestException('รหัส OTP หมดอายุหรือไม่ถูกต้อง');
      }
      if (stored.purpose && stored.purpose !== purpose) {
        throw new BadRequestException('OTP นี้ยังไม่ตรงกับขั้นตอนที่คุณใช้งาน');
      }

      // Request binding: when the client sends otpRequestId it must match the issued one.
      // OTP_REQUIRE_REQUEST_ID=true makes it mandatory once all clients send it.
      if (!otpRequestId && process.env.OTP_REQUIRE_REQUEST_ID === 'true') {
        throw new BadRequestException('กรุณาขอรหัส OTP ใหม่');
      }
      if (otpRequestId && stored.request_id && otpRequestId !== stored.request_id) {
        throw new BadRequestException('รหัส OTP นี้ไม่ตรงกับคำขอล่าสุด กรุณาใช้รหัสล่าสุด');
      }

      // Count the attempt atomically BEFORE checking, so parallel guesses cannot exceed the limit.
      const attempts = await this.redis.hincrby(key, 'attempt_count', 1);
      if (attempts > 5) {
        await this.redis.del(key);
        throw new BadRequestException('กรอกรหัส OTP ผิดครบจำนวนครั้งแล้ว กรุณาขอรหัสใหม่');
      }

      const isValid = await argon2.verify(stored.otp_hash, otp);
      await recordOtpEvent(this.redis, isValid ? 'verified' : 'verify_failed');
      if (!isValid) {
        if (attempts >= 5) {
          await this.redis.del(key);
          throw new BadRequestException('กรอกรหัส OTP ผิดเกินกำหนด กรุณาขอรหัสใหม่');
        }
        throw new BadRequestException('รหัส OTP ไม่ถูกต้อง');
      }
      // Delete after successful use
      await this.redis.del(key);
    }

    if (purpose === 'REGISTER' && this.passengerRepo) {
      await markConsentVerified((q, p) => this.passengerRepo.manager.query(q, p), phoneNumber);
    }
    
    return { success: true };
  }

  async login(phoneNumber: string, otp: string, deviceMeta: DeviceMetadata = {}) {
    phoneNumber = this.requirePhoneNumber(phoneNumber);
    throw new BadRequestException('การเข้าสู่ระบบผู้โดยสารใช้ PIN เท่านั้น');
  }

  async register(dto: PassengerRegisterDto, deviceMeta: DeviceMetadata = {}) {
    dto.phoneNumber = this.requirePhoneNumber(dto.phoneNumber);
    dto.name = dto.name.trim();

    const existing = await this.passengerRepo.findOne({ where: { phone: dto.phoneNumber } });
    if (existing?.pin_hash) {
      throw new BadRequestException('หมายเลขนี้มีบัญชีที่ตั้ง PIN แล้ว กรุณาเข้าสู่ระบบด้วย PIN');
    }

    const allowRegistrationWithoutOtp = process.env.NODE_ENV !== 'production'
      && process.env.ALLOW_REGISTRATION_WITHOUT_OTP === 'true';

    if (!allowRegistrationWithoutOtp) {
      if (!dto.otp) throw new BadRequestException('กรุณายืนยัน OTP สำหรับการสมัครครั้งแรก');
      await this.verifyOtp(dto.phoneNumber, dto.otp, 'REGISTER', (dto as any).otpRequestId);
    } else {
      this.logger.warn(`OTP bypass used for passenger registration ${dto.phoneNumber}`);
    }

    const inviter = dto.referralCode
      ? await findInviter(dto.referralCode, dto.phoneNumber, this.passengerRepo, this.driverRepo)
      : {};

    let passenger = existing;
    if (passenger) {
      passenger.name = dto.name || passenger.name;
      await this.passengerRepo.save(passenger);
    } else {
      passenger = await withNewReferralCode((code) => this.passengerRepo.save(this.passengerRepo.create({
        phone: dto.phoneNumber,
        name: dto.name,
        points_balance: 0,
        free_rides_remaining: 3,
        referral_code: code,
        ...inviter,
      })));
    }

    const tokens = await this.authService.issueTokens(passenger.id, 'PASSENGER', deviceMeta);

    this.logger.log(`Passenger signup completed: ${passenger.id}`);

    return {
      success: true,
      message: 'ลงทะเบียนสำเร็จ กรุณาตั้ง PIN เพื่อใช้งานครั้งถัดไป',
      ...tokens,
      passengerId: passenger.id,
      name: passenger.name,
      freeRidesRemaining: passenger.free_rides_remaining,
    };
  }

  /**
   * Rewards whoever invited this passenger, once their first real ride is completed (never at sign-up,
   * so fake accounts earn nothing). referral_rewarded_at is claimed first so only one ride pays; if
   * paying fails the claim is given back and the next ride tries again (references stop a double pay).
   * A ride driven by the inviting driver pays nothing by itself: it waits for an admin, because a
   * driver could sign up a second phone and drive it around. A ride with anybody else still pays.
   */
  async rewardInviterOf(newPassengerId: string, rideDriverId?: string): Promise<void> {
    let claimed = false;
    try {
      const passenger = await this.passengerRepo.findOne({ where: { id: newPassengerId } });
      const driverId = passenger?.referred_by_driver_id;
      const inviterId = driverId || passenger?.referred_by_id;
      if (!inviterId || inviterId === newPassengerId) return;
      const open = { id: newPassengerId, referral_rewarded_at: IsNull(), referral_rejected_at: IsNull() };
      if (driverId && rideDriverId === driverId) {
        await this.passengerRepo.update({ ...open, referral_review_at: IsNull() }, { referral_review_at: new Date() });
        return;
      }
      const claim = await this.passengerRepo.update(open, { referral_rewarded_at: new Date() });
      if (!claim.affected) return;
      claimed = true;
      if (driverId) {
        const points = await readDriverReferralPoints(this.redis);
        if (points > 0) {
          await this.creditService.addDriverBonusPoints(driverId, points, 'ผู้โดยสารที่ชวนนั่งเที่ยวแรก', `REFD-${newPassengerId}`, 'REFERRAL');
        }
      } else if (passengerPassEnabled()) {
        await this.rewardReferral(inviterId, newPassengerId);
      } else {
        const referralPoints = parseInt(await this.redis.get('config:referral_points') || '50');
        await this.creditService.addBonusPoints(inviterId, referralPoints, 'Referral Bonus', `REFP-${newPassengerId}`);
      }
    } catch (err: any) {
      this.logger.error(`Referral reward failed: new=${newPassengerId}: ${err?.message || err}`);
      if (claimed) {
        await this.passengerRepo
          .update({ id: newPassengerId }, { referral_rewarded_at: null })
          .catch((e: any) => this.logger.error(`Referral claim not released: new=${newPassengerId}: ${e?.message || e}`));
      }
    }
  }

  /** An admin's decision on a first ride that was driven by the inviting driver. Decided once. */
  async decideReferral(newPassengerId: string, approve: boolean): Promise<void> {
    const waiting = {
      id: newPassengerId, referral_review_at: Not(IsNull()), referral_rewarded_at: IsNull(), referral_rejected_at: IsNull(),
    };
    if (!(await this.passengerRepo.findOne({ where: waiting }))) throw new BadRequestException('รายการนี้ไม่ได้รอตรวจ หรือตัดสินไปแล้ว');
    if (!approve) {
      const res = await this.passengerRepo.update(waiting, { referral_rejected_at: new Date() });
      if (!res.affected) throw new BadRequestException('รายการนี้ตัดสินไปแล้ว');
      return;
    }
    await this.rewardInviterOf(newPassengerId);
    const after = await this.passengerRepo.findOne({ where: { id: newPassengerId } });
    if (!after?.referral_rewarded_at) throw new BadRequestException('จ่ายแต้มไม่สำเร็จ กรุณาลองใหม่');
  }

  /** Accounts made by social login or older versions have no code yet; give them one on first use. */
  private async ensureReferralCode(passenger: PassengerEntity): Promise<string | null> {
    if (passenger.referral_code) return passenger.referral_code;
    try {
      const saved = await withNewReferralCode(async (code) => {
        const res = await this.passengerRepo.update({ id: passenger.id, referral_code: IsNull() }, { referral_code: code });
        return res.affected ? code : null;
      });
      if (saved) return saved;
      return (await this.passengerRepo.findOne({ where: { id: passenger.id } }))?.referral_code ?? null;
    } catch (err: any) {
      this.logger.warn(`Referral code creation failed for ${passenger.id}: ${err?.message || err}`);
      return null;
    }
  }

  private async rewardReferral(inviterId: string, newPassengerId: string) {
    const days = await readReferralDays(this.redis);
    if (days > 0) await this.passService!.reward(inviterId, days, 'REFERRAL', `REF-${newPassengerId}`, 'เพื่อนที่ชวนนั่งเที่ยวแรก');
    const points = await readReferralBonusPoints(this.redis);
    if (points > 0) await this.creditService.addBonusPoints(inviterId, points, 'เพื่อนที่ชวนนั่งเที่ยวแรก', `REFP-${newPassengerId}`);
  }

  private async findAccountForPinReset(phone: string, role: 'PASSENGER' | 'DRIVER') {
    const account = role === 'DRIVER'
      ? await this.driverRepo.findOne({ where: { phone } })
      : await this.passengerRepo.findOne({ where: { phone } });
    if (!account) throw new BadRequestException(role === 'DRIVER' ? 'ไม่พบบัญชีคนขับนี้' : 'ไม่พบบัญชีผู้โดยสารนี้');
    return account;
  }

  async requestPinResetOtp(phoneNumber: string, ctx: OtpRequestContext = {}, role: 'PASSENGER' | 'DRIVER' = 'PASSENGER') {
    phoneNumber = this.requirePhoneNumber(phoneNumber);
    await this.findAccountForPinReset(phoneNumber, role);
    return this.requestOtp(phoneNumber, 'RESET_PIN', ctx);
  }

  async resetPinWithOtp(phoneNumber: string, otp: string, newPin: string, deviceMeta: DeviceMetadata = {}, opts: { role?: 'PASSENGER' | 'DRIVER'; idToken?: string } = {}) {
    phoneNumber = this.requirePhoneNumber(phoneNumber);
    const role = opts.role || 'PASSENGER';
    const existing = await this.findAccountForPinReset(phoneNumber, role);

    assertNewPin(newPin); // before the OTP is used up
    // Firebase sends its own SMS; its token proves the same phone number.
    if (opts.idToken) await this.authService.assertFirebasePhone(opts.idToken, phoneNumber);
    else await this.verifyOtp(phoneNumber, otp, 'RESET_PIN');

    // SIM-swap / recycled-number protection: a dormant account cannot be taken over by OTP alone.
    // PIN_RESET_DORMANT_DAYS (default 180); such users go through the staff-approved pin-reset flow.
    const dormantDays = parseInt(process.env.PIN_RESET_DORMANT_DAYS || '180', 10);
    const lastActive = (await this.authService.lastActivityAt(existing.id).catch(() => null)) || existing.updated_at;
    if (lastActive && Date.now() - new Date(lastActive).getTime() > dormantDays * 86400000) {
      this.logger.warn(`PIN_RESET_BLOCKED_DORMANT ${role}=${existing.id}`);
      throw new ForbiddenException('บัญชีนี้ไม่ได้ใช้งานเป็นเวลานาน เพื่อความปลอดภัยกรุณาติดต่อเจ้าหน้าที่เพื่อยืนยันตัวตนก่อนรีเซ็ต PIN');
    }

    const hash = await hashPin(newPin);
    if (role === 'DRIVER') await this.driverRepo.update(existing.id, { pin_hash: hash });
    else await this.passengerRepo.update(existing.id, { pin_hash: hash });
    // Sign out every existing session so a device in the wrong hands loses access after the reset.
    await this.authService.revokeOtherSessions(existing.id)
      .catch((e: any) => this.logger.warn(`Session revoke after PIN reset failed: ${e?.message || e}`));
    this.logger.log(`PIN_RESET_SELF_SERVICE ${role}=${existing.id}`);
    const tokens = await this.authService.issueTokens(existing.id, role, deviceMeta);

    if (role === 'DRIVER') {
      return {
        success: true,
        message: 'รีเซ็ต PIN สำเร็จ',
        ...tokens,
        user: { id: existing.id, name: existing.name, phone: existing.phone },
      };
    }

    return {
      success: true,
      message: 'รีเซ็ต PIN สำเร็จ',
      ...tokens,
      passengerId: existing.id,
      name: existing.name,
      freeRidesRemaining: (existing as PassengerEntity).free_rides_remaining,
    };
  }

  /**
   * Award points for sharing a trip (TRIP) or recruiting a driver (RECRUIT).
   *
   * Both recipients are ledger-backed via CreditService:
   *  - passenger -> wallet / wallet_transactions + passengers.points_balance
   *  - driver    -> driver_wallet / driver_wallet_transactions + drivers.points_balance
   * Points only; drivers still cannot withdraw cash (product rule unchanged).
   */
  async addSharePoints(
    sharerId: string,
    shareeId: string,
    shareeRole: 'PASSENGER' | 'DRIVER',
    shareType: 'TRIP' | 'RECRUIT',
  ): Promise<{
    success: boolean;
    newPoints: number;
    recipient?: 'PASSENGER' | 'DRIVER';
    bonusAwarded?: boolean;
    bonusPoints?: number;
    bonusThreshold?: number;
    daysAwarded?: number;
  }> {
    try {
      const config = loadSharePointsConfig();

      const shareKey = `share:count:${sharerId}:${shareType}`;
      const todayKey = `share:today:${sharerId}:${shareType}:${new Date().toISOString().slice(0, 10)}`;

      await this.redis.incr(todayKey);
      await this.redis.expire(todayKey, TRIP_SHARE_TTL_SECONDS);

      // INCR keeps the counter atomic; GET + SET could lose concurrent shares.
      const totalCount = await this.redis.incr(shareKey);
      await this.redis.expire(shareKey, 365 * 24 * 60 * 60);

      // A share that is not awarded must not consume a count, otherwise the
      // threshold bonus can be skipped for a real share.
      const rollbackCounters = async () => {
        await this.redis.decr(shareKey).catch(() => undefined);
        await this.redis.decr(todayKey).catch(() => undefined);
      };

      const pointsAwarded = shareType === 'TRIP' ? config.passengerShare : config.driverShare;
      if (!(pointsAwarded > 0)) {
        await rollbackCounters();
        return { success: false, newPoints: 0 };
      }

      // One bonus, awarded exactly when the counter reaches the threshold.
      const isBonus = totalCount === config.shareBonusThreshold;
      const bonusPoints = isBonus ? config.shareBonusAmount : 0;
      const amount = pointsAwarded + bonusPoints;
      const ledgerNote = `Share ${shareType}${isBonus ? ` + threshold bonus (${config.shareBonusThreshold})` : ''}`;

      const passenger = await this.passengerRepo.findOne({ where: { id: sharerId } });
      if (passenger && passengerPassEnabled() && this.passService) {
        const daysAwarded = Math.max(1, Math.floor(amount / PASS_RULES.pointsPerDay));
        await this.passService.reward(passenger.id, daysAwarded, 'SHARE', `SHARE-${randomUUID()}`, ledgerNote);
        return { success: true, newPoints: 0, daysAwarded, recipient: 'PASSENGER' };
      }
      if (passenger) {
        await this.creditService.addBonusPoints(passenger.id, amount, ledgerNote);
        // Read the balance back from the ledger instead of the stale snapshot.
        let newPoints: number;
        try {
          newPoints = await this.creditService.getBalance(passenger.id);
        } catch {
          newPoints = Number(passenger.points_balance || 0) + amount;
        }
        return isBonus
          ? {
              success: true,
              newPoints,
              recipient: 'PASSENGER',
              bonusAwarded: true,
              bonusPoints,
              bonusThreshold: config.shareBonusThreshold,
            }
          : { success: true, newPoints, recipient: 'PASSENGER' };
      }

      const driver = await this.driverRepo.findOne({ where: { id: sharerId } });
      if (driver) {
        const res = await this.creditService.addDriverBonusPoints(
          driver.id,
          amount,
          ledgerNote,
          shareKey,
          shareType === 'RECRUIT' ? 'RECRUIT_BONUS' : 'SHARE_BONUS',
        );
        return isBonus
          ? {
              success: true,
              newPoints: res.newBalance,
              recipient: 'DRIVER',
              bonusAwarded: true,
              bonusPoints,
              bonusThreshold: config.shareBonusThreshold,
            }
          : { success: true, newPoints: res.newBalance, recipient: 'DRIVER' };
      }

      this.logger.warn(`addSharePoints: sharer ${sharerId} is neither a passenger nor a driver.`);
      await rollbackCounters();
      return { success: false, newPoints: 0 };
    } catch (err: any) {
      this.logger.error(`Add share points error: ${err?.message || err}`);
      return { success: false, newPoints: 0 };
    }
  }

  private requirePhoneNumber(value: string): string {
    const normalized = normalizeThaiMobileNumber(value);
    if (!normalized) {
      throw new BadRequestException('กรุณากรอกเบอร์โทรศัพท์มือถือไทยให้ถูกต้อง');
    }
    return normalized;
  }

  private getWelcomePromotionPoints(): number {
    if (passengerPassEnabled()) return 0; // new passengers get trial days instead
    try {
      const fs = require('fs');
      const path = require('path');
      const candidates = [
        path.resolve(process.cwd(), 'packages', 'shared', 'promotions-config.json'),
        path.resolve(process.cwd(), '..', '..', 'packages', 'shared', 'promotions-config.json'),
        path.resolve(process.cwd(), '..', 'packages', 'shared', 'promotions-config.json'),
        'c:/Users/acer/Videos/Project/Gozipp/packages/shared/promotions-config.json',
      ];
      for (const c of candidates) {
        if (fs.existsSync(c)) {
          const parsed = JSON.parse(fs.readFileSync(c, 'utf8'));
          const promo = parsed.find((p: any) => p.type === 'NEW_PASSENGER' && p.isActive);
          if (promo && typeof promo.points === 'number') {
            return promo.points;
          }
        }
      }
    } catch {}
    return 60;
  }

  async getProfile(passengerId: string) {
    const passenger = await this.passengerRepo.findOne({ where: { id: passengerId } });
    if (!passenger) throw new NotFoundException('ไม่พบข้อมูลผู้โดยสาร');

    let points = Number(passenger.points_balance) || 0;
    const totalRides = Number(passenger.total_rides) || 0;

    // Retroactive Welcome Credit Catch-up:
    // If passenger is new (0 rides) and points balance is 0, award welcome promotion points
    if (points <= 0 && totalRides === 0) {
      const welcomePts = this.getWelcomePromotionPoints();
      if (welcomePts > 0) {
        points = welcomePts;
        try {
          await this.passengerRepo.update(passenger.id, { points_balance: welcomePts });
        } catch (e: any) {
          this.logger.warn(`Failed to persist welcome points catchup: ${e?.message}`);
        }
      }
    }

    return {
      id: passenger.id,
      name: passenger.name,
      phone: passenger.phone,
      email: passenger.email,
      pointsBalance: points,
      totalRides: passenger.total_rides,
      freeRidesRemaining: passenger.free_rides_remaining,
      avatarUrl: passenger.avatar_url,
      referralCode: await this.ensureReferralCode(passenger),
      hasPin: Boolean(passenger.pin_hash),
    };
  }

  // --- RIDE HISTORY (Paginated) ---

  async getPassengerTrips(passengerId: string, page = 1, limit = 10) {
    const [trips, total] = await this.tripRepo.findAndCount({
      where: { passenger_id: passengerId },
      order: { requested_at: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });

    const driverIds = Array.from(new Set(trips.map(t => t.driver_id).filter(Boolean)));
    const drivers = driverIds.length > 0
      ? await this.driverRepo.find({ where: { id: In(driverIds) } })
      : [];
    const driverMap = new Map(drivers.map(d => [d.id, d]));

    return {
      trips: trips.map(t => {
        const d = t.driver_id ? driverMap.get(t.driver_id) : null;
        return {
          id: t.id,
          status: t.status,
          fare: Number(t.fare) || 0,
          credits_used: Number(t.credits_used) || 0,
          distance_km: Number(t.distance_km) || 0,
          pickup_address: t.pickup_address,
          dest_address: t.dest_address,
          driver_name: d?.name || 'พาร์ทเนอร์คนขับ',
          driver_plate: d?.plate || '',
          driver_rating: d?.rating ? Number(d.rating) : 5.0,
          requested_at: t.requested_at,
          completed_at: t.completed_at,
          passenger_rating: t.passenger_rating,
        };
      }),
      total,
      page,
      pages: Math.ceil(total / limit),
    };
  }

  async getPricingConfig(zoneId?: string) {
    const legacy = this.fareService
      ? this.fareService.getPolicy()
      : await (async () => {
          const baseFare = await this.redis.get('config:trip_base_fare_points');
          const taxiFee = await this.redis.get('config:taxi_fee_points');
          const overdraftLimit = await this.redis.get('config:emergency_overdraft_limit');
          return {
            commissionModel: 'ZERO_COMMISSION_GP0',
            driverCommissionPct: 0,
            baseFarePoints: baseFare ? parseInt(baseFare, 10) : 2,
            motoFeePoints: baseFare ? parseInt(baseFare, 10) : 2,
            taxiFeePoints: taxiFee ? parseInt(taxiFee, 10) : 5,
            emergencyOverdraftLimit: overdraftLimit ? parseInt(overdraftLimit, 10) : 5,
            motoBase2KmThb: 25,
            motoKm2To5RateThb: 5,
            motoOver5KmRateThb: 10,
            surgeMultiplier: 1.0,
          };
        })();

    const cleanZone = zoneId?.trim() || null;
    const motoResolved = this.servicePricingService
      ? this.servicePricingService.resolveEffectiveSync('MOTO_PRICING', { zoneId: cleanZone })
      : null;
    const taxiResolved = this.servicePricingService
      ? this.servicePricingService.resolveEffectiveSync('TAXI_PRICING', { zoneId: cleanZone })
      : null;
    const publicResolved = this.servicePricingService
      ? this.servicePricingService.resolveEffectiveSync('PUBLIC_PRICING')
      : null;

    const motoPoints = motoResolved ? motoResolved.effectiveFeePoints : legacy.motoFeePoints;
    const taxiPoints = taxiResolved ? taxiResolved.effectiveFeePoints : legacy.taxiFeePoints;

    return {
      ...legacy,
      baseFarePoints: motoPoints,
      motoFeePoints: motoPoints,
      taxiFeePoints: taxiPoints,
      driverCommissionPct: motoResolved ? motoResolved.driverCommissionPct : legacy.driverCommissionPct,
      zoneId: cleanZone,
      services: {
        MOTO: motoResolved || {
          policyScope: 'MOTO_PRICING',
          effectiveFeePoints: motoPoints,
          baseFeePoints: motoPoints,
          pointUnitLabel: 'Points',
          driverCommissionPct: legacy.driverCommissionPct,
          promoFreeApplied: false,
          feeCollectionEnabled: true,
          chargeTrigger: 'ON_DRIVER_ACCEPT',
          cancelRefundRule: 'REFUND_BEFORE_ARRIVAL',
          appliedSchedulePhase: null,
          appliedReason: 'ACTIVE_POLICY',
          readOnly: false,
        },
        TAXI: taxiResolved || {
          policyScope: 'TAXI_PRICING',
          effectiveFeePoints: taxiPoints,
          baseFeePoints: taxiPoints,
          pointUnitLabel: 'Points',
          driverCommissionPct: 0,
          promoFreeApplied: false,
          feeCollectionEnabled: true,
          chargeTrigger: 'ON_DRIVER_ACCEPT',
          cancelRefundRule: 'REFUND_BEFORE_ARRIVAL',
          appliedSchedulePhase: null,
          appliedReason: 'ACTIVE_POLICY',
          readOnly: false,
        },
        PUBLIC: publicResolved || {
          policyScope: 'PUBLIC_PRICING',
          effectiveFeePoints: 0,
          baseFeePoints: 0,
          pointUnitLabel: 'Points',
          driverCommissionPct: 0,
          promoFreeApplied: false,
          feeCollectionEnabled: false,
          chargeTrigger: 'NEVER_CITIZEN_FREE',
          cancelRefundRule: 'NO_DEDUCTION',
          appliedSchedulePhase: null,
          appliedReason: 'PUBLIC_SPONSORED_FREE',
          readOnly: true,
        },
      },
    };
  }

  async getActiveStations() {
    if (this.stationService) {
      return this.stationService.getStations(true);
    }
    return [];
  }

  // --- RIDE OPERATIONS ---

  async requestRide(dto: RideRequestDto) {
    try {
      // 0. Idempotency Check (Stage 4)
      if (dto.idempotencyKey) {
        try {
          const existing = await this.tripRepo.findOne({ where: { idempotency_key: dto.idempotencyKey } });
          if (existing) {
            this.logger.log(`Idempotent request returning existing trip ${existing.id}`);
            return {
              tripId: existing.id,
              status: existing.status,
              fare: Number(existing.fare),
              isFreeRide: Number(existing.fare) === 0,
              distance: `${existing.distance_km || 0} กม.`,
              eta: `${existing.duration_mins || 5} นาที`,
              scheduledAt: existing.scheduled_at ? existing.scheduled_at.toISOString() : undefined,
              preferredDriverId: existing.preferred_driver_id || undefined,
              isDuplicate: true,
              correlationId: `corr-${existing.id}`,
            };
          }
        } catch (e: any) {
          this.logger.debug(`Idempotency check warning: ${e?.message || e}`);
        }
      }

      // 1. Resolve & normalize passenger entity
      let passengerId = dto.passengerId;
      const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(passengerId || '');

      let passenger: PassengerEntity | null = null;
      if (isUUID) {
        try {
          passenger = await this.passengerRepo.findOne({ where: { id: passengerId } });
        } catch (e: any) {
          this.logger.warn(`Failed finding passenger by UUID: ${e?.message || e}`);
        }
      } else if (passengerId) {
        try {
          passenger = await this.passengerRepo.findOne({
            where: [{ phone: passengerId }, { provider_id: passengerId }],
          });
          if (passenger) passengerId = passenger.id;
        } catch (e: any) {
          this.logger.warn(`Failed finding passenger by phone/provider_id: ${e?.message || e}`);
        }
      }

      // If still not found, check or provision passenger
      if (!passenger) {
        try {
          const newId = isUUID && passengerId ? passengerId : crypto.randomUUID();
          passenger = await this.passengerRepo.save({
            id: newId,
            name: 'ผู้โดยสาร',
            points_balance: passengerPassEnabled() ? 0 : 60,
            free_rides_remaining: 3,
          });
          passengerId = passenger.id;
        } catch (e: any) {
          this.logger.warn(`Failed auto-provisioning passenger: ${e?.message || e}`);
        }
      }

      if (passenger && ((passenger as any).account_status === 'BANNED' || (passenger as any).account_status === 'SUSPENDED')) {
        throw new BadRequestException(`บัญชีของคุณถูกระงับการใช้งานชั่วคราว${(passenger as any).suspension_reason ? `: ${(passenger as any).suspension_reason}` : ''}`);
      }

      dto.passengerId = passengerId || (passenger ? passenger.id : crypto.randomUUID());

      // 2. Map route
      const route = await this.mapService.getRoutingInfo(
        dto.pickupLat, dto.pickupLng,
        dto.destLat, dto.destLng
      );

      const serviceType = (dto.serviceType || 'MOTO').toUpperCase();

      // Geo-Fenced Rollout Check (evaluated before pricing so zone-specific pricing overrides apply)
      let matchedZoneId: string | null = null;
      if (this.serviceZoneService) {
        const geoCheck = this.serviceZoneService.checkAvailability(dto.pickupLat, dto.pickupLng, serviceType);
        matchedZoneId = geoCheck?.matchedZone?.id || null;
        if (!geoCheck.available) {
          await this.serviceZoneService.recordOutOfZoneDemand(
            dto.pickupLat,
            dto.pickupLng,
            serviceType,
            dto.pickupAddress,
          );
          throw new BadRequestException(geoCheck.message);
        }
      }

      // 3. Pricing & Balance (reads isolated ServicePricingService when wired, else legacy policy)
      const pricing = await this.getPricingConfig();
      const promoDiscountPts = Math.max(0, Number((dto as any).promoDiscountPoints) || 0);
      const hasFreeRides = (passenger?.free_rides_remaining ?? 0) > 0;
      const pricingSnapshot: TripPricingSnapshot | null = this.servicePricingService
        ? this.servicePricingService.buildTripPricingSnapshot(serviceType, {
            zoneId: matchedZoneId,
            promoDiscountPoints: promoDiscountPts,
            hasFreeRides,
          })
        : null;

      const pointsRequired = pricingSnapshot
        ? pricingSnapshot.baseFeePoints
        : serviceType === 'TAXI'
          ? (pricing.taxiFeePoints ?? pricing.baseFarePoints)
          : (pricing.motoFeePoints ?? pricing.baseFarePoints);

      // With GOZIPP Pass on, rides are covered by days; points, promo points and overdraft play no part.
      const usePass = passengerPassEnabled() && Boolean(this.passService);

      let balance = 0;
      if (!usePass) try {
        balance = await this.creditService.getBalance(dto.passengerId);
      } catch (err: any) {
        this.logger.warn(`Could not fetch balance from credit service: ${err?.message || err}`);
        balance = passenger ? Number(passenger.points_balance) : 60;
      }

      const canAfford = usePass || hasFreeRides || pointsRequired === 0 || balance >= pointsRequired;

      if (!canAfford) {
        if (dto.isEmergency) {
          if (balance < -pricing.emergencyOverdraftLimit) {
            throw new BadRequestException(`ยอดแต้มติดลบฉุกเฉินสะสมเกินกำหนด (-${pricing.emergencyOverdraftLimit} แต้ม) กรุณาเติมแต้มก่อนใช้งานต่อ`);
          }
        } else {
          throw new BadRequestException('แต้มไม่เพียงพอ กรุณาเติมแต้ม หรือเลือกใช้งานฉุกเฉิน');
        }
      }

      // 4. Determine if advance ride scheduling
      let tripStatus = 'SEARCHING';
      let scheduledDate: Date | null = null;
      if (dto.scheduledAt) {
        const parsed = new Date(dto.scheduledAt);
        if (isNaN(parsed.getTime()) || parsed.getTime() <= Date.now()) {
          throw new BadRequestException('เวลานัดหมายล่วงหน้าต้องเป็นเวลาในอนาคต');
        }
        scheduledDate = parsed;
        tripStatus = 'SCHEDULED';
      }

      const tripId = crypto.randomUUID();

      // Feature Flag Check: Staging isolation — public TAXI booking blocked if disabled
      if (serviceType === 'TAXI') {
        const publicBooking = this.taxiMatchingService
          ? this.taxiMatchingService.getConfig().publicBookingEnabled
          : process.env.TAXI_PUBLIC_BOOKING_ENABLED === 'true';
        if (!publicBooking) {
          throw new BadRequestException('บริการ GOZIPP TAXI ยังไม่เปิดให้บริการสาธารณะในขณะนี้ (สามารถเปิดได้จากศูนย์ควบคุม Admin)');
        }
      }

      const estimatedRide = this.fareService
        ? this.fareService.estimateFare({
          pickupLat: dto.pickupLat,
          pickupLng: dto.pickupLng,
          destLat: dto.destLat,
          destLng: dto.destLng,
          serviceType,
          distanceKm: route.distanceKm,
        })
        : null;
      const tripFare = estimatedRide
        ? estimatedRide.estimatedFare
        : serviceType === 'TAXI'
          ? 60
          : 25;
      // promoDiscountPoints is set by the controller after server-side coupon validation, never by the client.
      const creditsUsed = usePass
        ? 0
        : pricingSnapshot
        ? pricingSnapshot.netFeePoints
        : hasFreeRides
          ? 0
          : Math.max(0, pointsRequired - promoDiscountPts);

      // Last gate before the trip is saved. A ride allowed now stays covered even if the days run out on the way.
      const rideAccess = usePass
        ? await this.passService!.authorizeRide(dto.passengerId, tripId, tripStatus === 'SCHEDULED')
        : null;
      if (rideAccess && pricingSnapshot) {
        Object.assign(pricingSnapshot, {
          netFeePoints: 0,
          promoCodeDiscountPoints: 0,
          chargeTrigger: 'ON_TRIP_COMPLETED', // nothing is taken on accept, and the completion charge is 0
          appliedReason: rideAccess === 'PASS' ? 'PASSENGER_PASS' : 'PASSENGER_MONTHLY_FREE_RIDE',
        });
      }

      const correlationId = `corr-${tripId}-${Date.now()}`;

      // 5. Save to DB with resilience
      try {
        await this.tripRepo.save({
          id: tripId,
          passenger_id: dto.passengerId,
          service_type: serviceType,
          pickup_lat: dto.pickupLat,
          pickup_lng: dto.pickupLng,
          pickup_address: dto.pickupAddress,
          pickup_note: dto.pickupNote?.trim() || undefined,
          dest_lat: dto.destLat,
          dest_lng: dto.destLng,
          dest_address: dto.destAddress,
          distance_km: route.distanceKm,
          fare: tripFare,
          credits_used: creditsUsed,
          status: tripStatus,
          scheduled_at: scheduledDate || undefined,
          preferred_driver_id: dto.preferredDriverId || undefined,
          idempotency_key: dto.idempotencyKey || undefined,
          arrival_verified: false,
          arrival_verification_status: 'UNVERIFIED',
          ...(pricingSnapshot
            ? {
                pricing_policy_id: pricingSnapshot.policyId,
                pricing_policy_version: pricingSnapshot.versionNo,
                pricing_snapshot: pricingSnapshot,
                points_charge_status: creditsUsed === 0 ? 'WAIVED' : 'PENDING',
              }
            : {}),
        });
      } catch (dbErr: any) {
        this.logger.warn(`tripRepo.save encountered error (${dbErr.message}), attempting fallback insert`);
        try {
          await this.tripRepo.query(
            `INSERT INTO trips (id, passenger_id, service_type, pickup_address, dest_address, distance_km, fare, credits_used, status, scheduled_at, preferred_driver_id, idempotency_key, arrival_verified, arrival_verification_status)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
            [tripId, dto.passengerId, serviceType, dto.pickupAddress, dto.destAddress, route.distanceKm, tripFare, creditsUsed, tripStatus, scheduledDate || null, dto.preferredDriverId || null, dto.idempotencyKey || null, false, 'UNVERIFIED']
          );
        } catch (fbErr: any) {
          this.logger.error(`Fallback trip insert failed: ${fbErr.message}`);
        }
      }

      // Record in Outbox table (Stage 4 Transactional Reliability)
      if (this.outboxService) {
        try {
          await this.outboxService.recordEvent(
            'TRIP',
            tripId,
            tripStatus === 'SEARCHING' ? 'RIDE_REQUESTED' : 'RIDE_SCHEDULED',
            {
              tripId,
              serviceType,
              passengerId: dto.passengerId,
              pickupLat: dto.pickupLat,
              pickupLng: dto.pickupLng,
              destLat: dto.destLat,
              destLng: dto.destLng,
              fare: tripFare,
              scheduledAt: scheduledDate ? scheduledDate.toISOString() : null,
              preferredDriverId: dto.preferredDriverId || null,
            },
            correlationId
          );
        } catch (outboxErr: any) {
          this.logger.error(`Failed recording outbox event for trip ${tripId}: ${outboxErr.message}`);
        }
      }

      // 6. Cache in Redis for real-time operations
      try {
        await this.redis.hset(`trip:${tripId}`, {
          id: tripId,
          passengerId: dto.passengerId,
          serviceType: serviceType,
          status: tripStatus,
          fare: tripFare,
          pickupLat: dto.pickupLat,
          pickupLng: dto.pickupLng,
          destLat: dto.destLat,
          destLng: dto.destLng,
          requestedAt: Date.now(),
          distanceKm: route.distanceKm,
          isEmergency: dto.isEmergency ? 'true' : 'false',
          scheduledAt: scheduledDate ? scheduledDate.toISOString() : '',
          preferredDriverId: dto.preferredDriverId || '',
          correlationId,
        } as any);

        if (tripStatus === 'SEARCHING') {
          await this.redis.publish('ride:requested', JSON.stringify(tripId));
          this.setupTimeout(tripId);
        } else {
          await this.redis.publish('ride:scheduled', JSON.stringify({
            tripId,
            scheduledAt: scheduledDate?.toISOString(),
            preferredDriverId: dto.preferredDriverId || null,
            passengerId: dto.passengerId,
          }));
        }
      } catch (redisErr: any) {
        this.logger.error(`Redis operation failed for trip ${tripId}: ${redisErr.message}`);
      }

      return {
        tripId,
        status: tripStatus,
        fare: tripFare,
        creditsUsed,
        pointsChargeStatus: pricingSnapshot ? (creditsUsed === 0 ? 'WAIVED' : 'PENDING') : undefined,
        pricingSnapshot: pricingSnapshot || undefined,
        isFreeRide: usePass ? rideAccess === 'FREE' : hasFreeRides,
        rideAccess: rideAccess || undefined,
        distance: route.distanceKm.toFixed(1) + ' กม.',
        eta: route.durationMins + ' นาที',
        scheduledAt: scheduledDate ? scheduledDate.toISOString() : undefined,
        preferredDriverId: dto.preferredDriverId || undefined,
        correlationId,
      };
    } catch (err: any) {
      this.logger.error(`requestRide error: ${err.message}`, err.stack);
      if (err instanceof BadRequestException) throw err;
      throw new BadRequestException(err.message || 'เกิดข้อผิดพลาดในการเรียกรถ กรุณาลองใหม่อีกครั้ง');
    }
  }

  async getFareEstimate(dto: FareEstimateDto) {
    if (this.fareService) {
      return this.fareService.estimateFare(dto);
    }
    const serviceType = (dto.serviceType || 'MOTO').toUpperCase();
    if (serviceType === 'MOTO') {
      return {
        serviceType: 'MOTO',
        distanceKm: 3.5,
        durationMins: 10,
        estimatedFare: 2,
        currency: 'THB',
        breakdown: { driverCommissionRate: 0, passengerSystemFee: 2 },
        isQuotationConfirmed: true,
        requiresPoints: 2,
      };
    }
    return {
      serviceType: 'TAXI',
      distanceKm: 3.5,
      durationMins: 15,
      estimatedFare: 60,
      currency: 'THB',
      breakdown: { baseFare: 35, distanceFare: 25 },
      isQuotationConfirmed: false,
      isTestingQuotation: true,
      disclaimer: 'GOZIPP TAXI is currently in staging certification.',
    };
  }

  async getRideStatus(tripId: string, passengerId: string) {
    const trip = await this.tripRepo.findOne({ where: { id: tripId, passenger_id: passengerId } });
    if (!trip) throw new NotFoundException('ไม่พบเที่ยวของผู้โดยสารรายนี้');

    const status = await this.redis.hget(`trip:${tripId}`, 'status');
    const driverId = await this.redis.hget(`trip:${tripId}`, 'driverId');
    const effectiveDriverId = driverId || trip.driver_id;

    let driverData: any = null;
    if (effectiveDriverId) {
      const driver = await this.driverRepo.findOne({ where: { id: effectiveDriverId } });
      if (driver) {
        driverData = {
          id: driver.id,
          name: driver.name,
          plate: driver.plate,
          phone: driver.phone || '',
          rating: Number(driver.rating) || 5.0,
        };
      }
    }

    return {
      tripId,
      status: status || trip.status,
      driverId: effectiveDriverId,
      driver: driverData,
      ...(await this.pickupState(trip)),
      scheduledAt: trip.scheduled_at,
      preferredDriverId: trip.preferred_driver_id,
    };
  }

  async canAccessTrip(tripId: string, userId: string): Promise<boolean> {
    return (await this.getTripStatusFor(tripId, userId)) !== null;
  }

  private async pickupState(trip: TripEntity) {
    const revision = trip.pickup_revision || 0;
    const acked = revision ? await this.redis.hget(`trip:${trip.id}`, 'pickupAcked').catch(() => null) : null;
    return {
      pickup: { lat: trip.pickup_lat, lng: trip.pickup_lng, address: trip.pickup_address, note: trip.pickup_note || null },
      pickupOriginal: trip.pickup_original || { lat: trip.pickup_lat, lng: trip.pickup_lng },
      pickupRevision: revision,
      pickupAcked: Number(acked || 0) >= revision,
      boardingCode: trip.status === 'DRIVER_ARRIVED' ? trip.boarding_code || null : null,
    };
  }

  /** The ride going on now, so the app can return to it after being closed. Rides booked for later are not included. */
  async getActiveRide(passengerId: string) {
    const trip = await this.getActiveTripForPassenger(passengerId);
    if (!trip || trip.status === 'SCHEDULED') return { trip: null };
    return {
      trip: {
        id: trip.id, status: trip.status, serviceType: trip.service_type || 'MOTO',
        driverId: trip.driver_id || null, vehicleId: trip.vehicle_id || null, ...(await this.pickupState(trip)),
      },
    };
  }

  /** The trip's status for its passenger or driver; null for anybody else. */
  async getTripStatusFor(tripId: string, userId: string): Promise<string | null> {
    if (!tripId || !userId) return null;
    const trip = await this.tripRepo.findOne({ where: { id: tripId } });
    return trip && (trip.passenger_id === userId || trip.driver_id === userId) ? trip.status : null;
  }

  // --- PUBLIC LIVE TRIP SHARING (family / friends, no login) ---

  /** Creates an unguessable, expiring share token for a passenger's active trip. */
  async createTripShareLink(tripId: string, passengerId: string) {
    const trip = await this.tripRepo.findOne({ where: { id: tripId, passenger_id: passengerId } });
    if (!trip) throw new NotFoundException('ไม่พบการเดินทางของคุณ');

    const liveStatus = (await this.redis.hget(`trip:${tripId}`, 'status')) || trip.status;
    if (!TRIP_SHARE_ACTIVE_STATUSES.includes(liveStatus)) {
      throw new BadRequestException('แชร์ได้เฉพาะการเดินทางที่กำลังดำเนินอยู่');
    }

    // Reuse an existing token for this trip so repeated taps don't mint many links
    const existing = await this.redis.get(`trip-share-by-trip:${tripId}`);
    if (existing && (await this.redis.get(`trip-share:${existing}`)) === tripId) {
      const ttl = await this.redis.ttl(`trip-share:${existing}`);
      return { token: existing, expiresAt: new Date(Date.now() + Math.max(0, ttl) * 1000).toISOString() };
    }

    const token = randomBytes(18).toString('base64url');
    await this.redis.set(`trip-share:${token}`, tripId, 'EX', TRIP_SHARE_TTL_SECONDS);
    await this.redis.set(`trip-share-by-trip:${tripId}`, token, 'EX', TRIP_SHARE_TTL_SECONDS);
    return {
      token,
      expiresAt: new Date(Date.now() + TRIP_SHARE_TTL_SECONDS * 1000).toISOString(),
    };
  }

  /**
   * Public read-only view of a shared trip. Exposes only what a family member needs:
   * status, driver first name, plate, rating, pickup/destination labels and live driver position.
   * Never exposes phone numbers, passenger identity, or fares.
   */
  async getSharedTrip(token: string) {
    if (!token || !/^[A-Za-z0-9_-]{16,64}$/.test(token)) {
      throw new NotFoundException('ลิงก์ไม่ถูกต้องหรือหมดอายุแล้ว');
    }
    const tripId = await this.redis.get(`trip-share:${token}`);
    if (!tripId) throw new NotFoundException('ลิงก์ไม่ถูกต้องหรือหมดอายุแล้ว');

    const trip = await this.tripRepo.findOne({ where: { id: tripId } });
    if (!trip) throw new NotFoundException('ไม่พบการเดินทาง');

    const status = (await this.redis.hget(`trip:${tripId}`, 'status')) || trip.status;
    const isActive = TRIP_SHARE_ACTIVE_STATUSES.includes(status);
    const driverId = (await this.redis.hget(`trip:${tripId}`, 'driverId')) || trip.driver_id;

    let driver: any = null;
    let driverLocation: { lat: number; lng: number; updatedAt: string | null } | null = null;
    if (driverId) {
      const d = await this.driverRepo.findOne({ where: { id: driverId } });
      if (d) {
        driver = {
          firstName: (d.name || 'คนขับ').trim().split(/\s+/)[0],
          plate: d.plate || null,
          rating: Number(d.rating) || 5.0,
        };
      }
      if (isActive) {
        const geo = await this.redis.hgetall(`driver:${driverId}:location`);
        const lat = parseFloat(geo?.lat);
        const lng = parseFloat(geo?.lng);
        if (!isNaN(lat) && !isNaN(lng)) {
          const ts = geo?.timestamp ? parseInt(geo.timestamp, 10) : NaN;
          driverLocation = { lat, lng, updatedAt: isNaN(ts) ? null : new Date(ts).toISOString() };
        }
      }
    }

    const destAddress: string = trip.dest_address || '';
    const destinationHidden = !destAddress || destAddress.includes('แจ้งคนขับเมื่อขึ้นรถ');

    return {
      status,
      isActive,
      serviceType: trip.service_type || 'MOTO',
      driver,
      driverLocation,
      pickup: {
        lat: Number(trip.pickup_lat),
        lng: Number(trip.pickup_lng),
        address: trip.pickup_address || null,
      },
      destination: destinationHidden
        ? null
        : { lat: Number(trip.dest_lat), lng: Number(trip.dest_lng), address: destAddress },
      serverTime: new Date().toISOString(),
    };
  }

  /** What a driver may see before accepting. The landmark note is private until then (STAGE_4_LOCATION_PRIVACY 3.4). */
  async getTripForDispatch(tripId: string) {
    const trip = await this.tripRepo.findOne({ where: { id: tripId } });
    if (!trip) return null;
    const passenger = await this.passengerRepo.findOne({ where: { id: trip.passenger_id } });
    return {
      id: trip.id,
      passengerId: trip.passenger_id,
      passengerName: passenger?.name || 'ผู้โดยสาร',
      status: trip.status,
      service_type: trip.service_type || 'MOTO',
      pickup: { lat: trip.pickup_lat, lng: trip.pickup_lng, address: trip.pickup_address },
      destination: { lat: trip.dest_lat, lng: trip.dest_lng, address: trip.dest_address },
      fare: Number(trip.fare),
      distanceKm: Number(trip.distance_km),
      requestedAt: trip.requested_at,
      scheduledAt: trip.scheduled_at,
      preferredDriverId: trip.preferred_driver_id,
    };
  }

  /** A driver gives up an accepted job before the ride starts: the passenger always gets the fee back. */
  async cancelRideByDriver(tripId: string, driverId: string) {
    const trip = await this.tripRepo.findOne({ where: { id: tripId, driver_id: driverId } });
    if (!trip) throw new NotFoundException('ไม่พบการเดินทาง');
    return this.cancelRide(tripId, trip.passenger_id, 'DRIVER');
  }

  async cancelRide(tripId: string, passengerId: string, by: 'PASSENGER' | 'DRIVER' = 'PASSENGER') {
    const cancellable = by === 'DRIVER'
      ? ['ACCEPTED', 'DRIVER_ARRIVED']
      : ['SEARCHING', 'SCHEDULED', 'ACCEPTED', 'DRIVER_ARRIVED'];
    const cancelLockKey = `trip:${tripId}:cancel_lock`;
    const lockOk =
      typeof this.redis?.set === 'function'
        ? await this.redis.set(cancelLockKey, passengerId, 'EX', 15, 'NX')
        : 'OK';
    if (!lockOk) {
      throw new ConflictException('กำลังดำเนินการยกเลิกทริป กรุณารอสักครู่');
    }

    try {
      const trip = await this.tripRepo.findOne({ where: { id: tripId, passenger_id: passengerId } });
      if (!trip) throw new NotFoundException('ไม่พบการเดินทาง');
      // Cancel is allowed until the trip starts. After the driver has arrived the system-fee
      // points are kept (no refund); the cash fare is never involved (GP 0%).
      if (!cancellable.includes(trip.status)) {
        throw new BadRequestException('ไม่สามารถยกเลิกในสถานะนี้ได้');
      }

      if (typeof this.tripRepo.createQueryBuilder === 'function') {
        const atomicRes = await this.tripRepo
          .createQueryBuilder()
          .update()
          .set({
            status: 'CANCELLED',
            cancelled_at: new Date(),
            cancel_reason: `${by}_CANCELLED`,
          })
          .where('id = :tripId AND passenger_id = :passengerId AND status IN (:...allowed)', {
            tripId,
            passengerId,
            allowed: cancellable,
          })
          .execute();
        if (!atomicRes?.affected) {
          throw new BadRequestException('ไม่สามารถยกเลิกในสถานะนี้ได้');
        }
      } else {
        await this.tripRepo.update(tripId, {
          status: 'CANCELLED',
          cancelled_at: new Date(),
          cancel_reason: `${by}_CANCELLED`,
        });
      }

      await this.redis.hset(`trip:${tripId}`, 'status', 'CANCELLED');
      // Tell the driver (and the trip room) right away; the gateway relays this channel.
      await this.redis.publish('admin:trip:intervention', JSON.stringify({
        type: 'TRIP_CANCELLED',
        status: 'CANCELLED',
        tripId,
        passengerId,
        driverId: trip.driver_id || null,
        cancelledBy: by,
        reason: by === 'DRIVER' ? 'คนขับยกเลิกงาน' : 'ผู้โดยสารยกเลิกการเดินทาง',
      })).catch((e: any) => this.logger.warn(`Cancel notify failed for ${tripId}: ${e?.message || e}`));

      if (trip.driver_id) {
        await this.redis.del(`driver:${trip.driver_id}:active_assignment`);
        await this.driverRepo.update(trip.driver_id, { current_status: 'IDLE' });
        await this.redis.hset(`driver:${trip.driver_id}:stats`, 'status', 'IDLE');
        try {
          await this.tripRepo.manager.query('DELETE FROM driver_active_assignments WHERE trip_id = $1', [tripId]);
        } catch {}
      }

      // Immediately revoke any public live-tracking share link when trip ends
      if (typeof this.redis?.get === 'function' && typeof this.redis?.del === 'function') {
        try {
          const shareTok = await this.redis.get(`trip-share-by-trip:${tripId}`);
          if (shareTok) {
            await this.redis.del(`trip-share:${shareTok}`);
            await this.redis.del(`trip-share-by-trip:${tripId}`);
          }
        } catch {}
      }

      const snapshot = (trip as any).pricing_snapshot;
      const chargeStatus = (trip as any).points_charge_status;
      const cancelRule = snapshot?.cancelRefundRule || 'REFUND_BEFORE_ARRIVAL';
      const pointsAmount = Math.max(0, Number(trip.credits_used) || 0);
      const wasChargedOrHeld = chargeStatus
        ? chargeStatus === 'CHARGED' || chargeStatus === 'HELD'
        : trip.status === 'ACCEPTED' || trip.status === 'DRIVER_ARRIVED';

      let feeKept = 0;
      if (wasChargedOrHeld && pointsAmount > 0 && chargeStatus !== 'REFUNDED') {
        const shouldRefund =
          by === 'DRIVER' ||
          cancelRule === 'NO_DEDUCTION' ||
          cancelRule === 'ALWAYS_REFUND' ||
          (cancelRule === 'REFUND_BEFORE_ARRIVAL' && trip.status === 'ACCEPTED');
        if (shouldRefund) {
          const refunded = await this.creditService.refundForRide(
            passengerId,
            tripId,
            pointsAmount,
            'Trip cancelled under policy refund rule',
          );
          if (snapshot && refunded !== false) {
            await this.tripRepo.update(tripId, { points_charge_status: 'REFUNDED' }).catch(() => {});
          }
        } else {
          feeKept = pointsAmount;
        }
      } else if (snapshot && chargeStatus !== 'REFUNDED') {
        await this.tripRepo.update(tripId, { points_charge_status: 'CANCELLED_NO_CHARGE' }).catch(() => {});
      }

      return {
        success: true,
        message: feeKept ? 'ยกเลิกแล้ว (ไม่คืนแต้มค่าบริการเนื่องจากคนขับมาถึงจุดรับแล้ว)' : 'Ride cancelled successfully',
        pointsKept: feeKept,
      };
    } finally {
      await this.redis.del(cancelLockKey).catch?.(() => {});
    }
  }

  async rateRide(tripId: string, passengerId: string, rating: number, note?: string) {
    const trip = await this.tripRepo.findOne({ where: { id: tripId, passenger_id: passengerId } });
    if (!trip) throw new NotFoundException('ไม่พบการเดินทาง');
    if (trip.status !== 'COMPLETED') {
      throw new BadRequestException('สามารถให้คะแนนได้เฉพาะการเดินทางที่สำเร็จ');
    }
    if (rating < 1 || rating > 5) {
      throw new BadRequestException('คะแนนต้องอยู่ระหว่าง 1-5');
    }

    await this.tripRepo.update(tripId, {
      passenger_rating: rating,
      passenger_note: note,
    });

    if (trip.driver_id) {
      try {
        const stats = await this.tripRepo
          .createQueryBuilder('trip')
          .select('AVG(trip.passenger_rating)', 'avgRating')
          .where('trip.driver_id = :driverId AND trip.passenger_rating IS NOT NULL', { driverId: trip.driver_id })
          .getRawOne();
        const avg = parseFloat(stats?.avgRating);
        if (!isNaN(avg)) {
          await this.driverRepo.update(trip.driver_id, { rating: Number(avg.toFixed(2)) });
        }
      } catch (e: any) {
        this.logger.warn(`Failed to update driver avg rating: ${e?.message}`);
      }
    }

    return { success: true };
  }

  private setupTimeout(tripId: string) {
    const TIMEOUT_MS = 60000;
    const timer = setTimeout(async () => {
      const currentStatus = await this.redis.hget(`trip:${tripId}`, 'status');
      if (currentStatus === 'SEARCHING') {
        await this.redis.hset(`trip:${tripId}`, 'status', 'TIMEOUT_NO_DRIVER');
        await this.tripRepo.update(tripId, { status: 'TIMEOUT_NO_DRIVER' });
        this.logger.log(`Trip ${tripId} timed out.`);
      }
    }, TIMEOUT_MS);
    if (timer.unref) {
      timer.unref();
    }
  }

  async resumeSearchingTrips(): Promise<string[]> {
    const trips = await this.tripRepo.find({ where: { status: 'SEARCHING' } });
    const activeTripIds: string[] = [];
    const now = Date.now();
    for (const trip of trips) {
      const requestedAt = trip.requested_at ? new Date(trip.requested_at).getTime() : now;
      const remainingMs = Math.max(0, 60000 - (now - requestedAt));
      if (remainingMs === 0) {
        await this.redis.hset(`trip:${trip.id}`, 'status', 'TIMEOUT_NO_DRIVER');
        await this.tripRepo.update(trip.id, { status: 'TIMEOUT_NO_DRIVER' });
        continue;
      }
      activeTripIds.push(trip.id);
      setTimeout(async () => {
        const latest = await this.tripRepo.findOne({ where: { id: trip.id } });
        if (latest?.status === 'SEARCHING') {
          await this.redis.hset(`trip:${trip.id}`, 'status', 'TIMEOUT_NO_DRIVER');
          await this.tripRepo.update(trip.id, { status: 'TIMEOUT_NO_DRIVER' });
        }
      }, remainingMs);
    }
    return activeTripIds;
  }

  async getSearchingTripIds(): Promise<string[]> {
    const trips = await this.tripRepo.find({ where: { status: 'SEARCHING' } });
    return trips.map((trip) => trip.id);
  }

  async getActiveTripForPassenger(passengerId: string): Promise<TripEntity | null> {
    const trips = await this.tripRepo.find({
      where: {
        passenger_id: passengerId,
        status: In(['SEARCHING', 'SCHEDULED', 'ACCEPTED', 'DRIVER_ARRIVED', 'IN_PROGRESS'])
      }
    });
    // A ride going on now comes before one that is booked for later.
    return trips.find((t) => t.status !== 'SCHEDULED') || trips[0] || null;
  }

  // --- DRIVER LOOKUP FOR REGULAR / FAVORITE DRIVERS ---

  async lookupDrivers(query: string) {
    if (!query || query.trim().length === 0) return [];
    const clean = query.trim();
    const qb = this.driverRepo.createQueryBuilder('driver')
      .where('driver.approval_status = :approved', { approved: 'APPROVED' });

    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clean)) {
      qb.andWhere('driver.id = :id', { id: clean });
    } else if (isDriverReferralCode(normalizeReferralCode(clean))) {
      qb.andWhere('driver.referral_code = :code', { code: normalizeReferralCode(clean) });
    } else {
      // "เบอร์ 12" / "วินเบอร์ 12" / "12" all find vest number 12, listed before partial matches.
      const vest = clean.replace(/^(วิน\s*)?เบอร์(\s*เสื้อ)?\s*/, '').toUpperCase();
      qb.andWhere(
        '(driver.name ILIKE :q OR driver.nickname ILIKE :q OR driver.plate ILIKE :q OR driver.vest_number = :vest)',
        { q: `%${clean}%`, vest }
      )
        .addSelect('CASE WHEN driver.vest_number = :vest THEN 0 ELSE 1 END', 'vest_rank')
        .orderBy('vest_rank', 'ASC');
    }

    const drivers = await qb.limit(8).getMany();
    return drivers.map((d) => ({
      id: d.id,
      name: d.name,
      nickname: d.nickname || d.name,
      plate: d.plate,
      vestNumber: d.vest_number || null,
      rating: Number(d.rating || 5),
      stationId: d.station_id,
      totalTrips: d.total_trips,
    }));
  }

  async getFavoriteCandidates(stationId?: string) {
    const qb = this.driverRepo.createQueryBuilder('driver')
      .where('driver.approval_status = :approved', { approved: 'APPROVED' });
    if (stationId) {
      qb.andWhere('driver.station_id = :stationId', { stationId });
    }
    const drivers = await qb.orderBy('driver.rating', 'DESC').take(6).getMany();
    return drivers.map((d) => ({
      id: d.id,
      name: d.name,
      nickname: d.nickname || d.name,
      plate: d.plate,
      vestNumber: d.vest_number || null,
      rating: Number(d.rating || 5),
      stationId: d.station_id,
      totalTrips: d.total_trips,
    }));
  }

  /** Status of up to 20 saved drivers, plus when this passenger last rode with each. No location is returned. */
  async getSavedDriverStatus(passengerId: string, rawIds: string[]) {
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const ids = [...new Set(rawIds.map((id) => id.trim().toLowerCase()))].filter((id) => uuid.test(id)).slice(0, 20);
    if (!passengerId || ids.length === 0) return [];

    const [drivers, rides] = await Promise.all([
      this.driverRepo.find({ where: { id: In(ids), approval_status: 'APPROVED' } }),
      this.tripRepo.createQueryBuilder('trip')
        .select('trip.driver_id', 'driverId')
        .addSelect('MAX(trip.completed_at)', 'lastRideAt')
        .where('trip.passenger_id = :passengerId', { passengerId })
        .andWhere('trip.driver_id IN (:...ids)', { ids })
        .andWhere('trip.status = :status', { status: 'COMPLETED' })
        .groupBy('trip.driver_id')
        .getRawMany<{ driverId: string; lastRideAt: Date | null }>(),
    ]);
    const lastRide = new Map(rides.map((r) => [r.driverId, r.lastRideAt]));

    return Promise.all(drivers.map(async (d) => {
      let lastSeen = d.last_seen_at ? new Date(d.last_seen_at).getTime() : 0;
      try {
        lastSeen = Math.max(lastSeen, Number(await this.redis.hget(`driver:${d.id}:location`, 'timestamp')) || 0);
      } catch {}
      const fresh = Date.now() - lastSeen <= 300000; // same 5-minute gate as the nearby radar
      return {
        id: d.id,
        status: !fresh ? 'OFFLINE' : d.current_status === 'IDLE' ? 'AVAILABLE' : d.current_status === 'BUSY' ? 'BUSY' : 'OFFLINE',
        profilePicUrl: d.profile_pic_url || null,
        vestNumber: d.vest_number || null,
        rating: Number(d.rating || 5),
        totalTrips: d.total_trips,
        lastRideAt: lastRide.get(d.id) || null,
      };
    }));
  }

  // --- REAL-TIME NEARBY DRIVERS RADAR (MOTO & ROAMING TAXI) ---

  async getNearbyDrivers(
    lat: number,
    lng: number,
    radiusKm = 5,
    serviceType?: 'MOTO' | 'TAXI',
  ) {
    if (isNaN(lat) || isNaN(lng)) return [];

    const onlineDrivers = await this.driverRepo.find({
      where: {
        approval_status: 'APPROVED',
        current_status: 'IDLE',
      },
      take: 50,
    });

    const results: Array<{
      id: string;
      rating: number;
      lat: number;
      lng: number;
      distanceKm: number;
      distanceText: string;
      etaMins: number;
      serviceType: 'MOTO' | 'TAXI';
    }> = [];

    const now = Date.now();
    const MAX_AGE_MS = 300000; // 5 minutes freshness gate

    for (const d of onlineDrivers) {
      let dLat = 0;
      let dLng = 0;
      let lastSeen = d.last_seen_at ? new Date(d.last_seen_at).getTime() : 0;

      if (d.location && typeof d.location === 'object') {
        if (Array.isArray((d.location as any).coordinates)) {
          dLng = (d.location as any).coordinates[0];
          dLat = (d.location as any).coordinates[1];
        } else if (typeof (d.location as any).x === 'number') {
          dLng = (d.location as any).x;
          dLat = (d.location as any).y;
        }
      }

      try {
        const liveGeo = await this.redis.hgetall(`driver:${d.id}:location`);
        if (liveGeo && liveGeo.lat && liveGeo.lng) {
          const rLat = parseFloat(liveGeo.lat);
          const rLng = parseFloat(liveGeo.lng);
          const rTs = liveGeo.timestamp ? parseInt(liveGeo.timestamp, 10) : 0;
          if (!isNaN(rLat) && !isNaN(rLng) && (!dLat || !dLng || rTs >= lastSeen)) {
            dLat = rLat;
            dLng = rLng;
            if (rTs > 0) lastSeen = rTs;
          }
        }
      } catch {}

      if (!dLat || !dLng || isNaN(dLat) || isNaN(dLng)) continue;
      if (lastSeen > 0 && now - lastSeen > MAX_AGE_MS) continue;

      const distKm = this.calculateDistanceKm(lat, lng, dLat, dLng);
      if (distKm > radiusKm) continue;

      const inferredService: 'MOTO' | 'TAXI' =
        d.plate && d.plate.includes('ท') ? 'TAXI' : serviceType || 'MOTO';

      const distanceText =
        distKm < 1
          ? `${Math.max(50, Math.round(distKm * 1000))} ม.`
          : `${distKm.toFixed(1)} กม.`;
      const etaMins = Math.max(1, Math.round((distKm / 30) * 60));

      // Do not expose raw driver IDs, names, or license plates on public nearby radar
      results.push({
        id: `nearby-${results.length + 1}`,
        rating: Number(d.rating) || 5.0,
        lat: Number(dLat.toFixed(4)),
        lng: Number(dLng.toFixed(4)),
        distanceKm: Number(distKm.toFixed(2)),
        distanceText,
        etaMins,
        serviceType: inferredService,
      });
    }

    return results.sort((a, b) => a.distanceKm - b.distanceKm).slice(0, 15);
  }

  private calculateDistanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
    const R = 6371;
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLon = ((lon2 - lon1) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos((lat1 * Math.PI) / 180) *
        Math.cos((lat2 * Math.PI) / 180) *
        Math.sin(dLon / 2) *
        Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
  }

  // --- UBER H3-INSPIRED HEXAGONAL SPATIAL GRID & DEMAND HEATMAP (0 TOKEN COST) ---

  async getDemandHeatmap(centerLat: number, centerLng: number) {
    const lat = isNaN(centerLat) ? 13.7563 : centerLat;
    const lng = isNaN(centerLng) ? 100.5018 : centerLng;

    // Generate 7 hexagonal H3-style cells (1 center + 6 ring-1 neighbors, radius ~450m each)
    const hexRadiusDeg = 0.0038;
    const axialOffsets = [
      { q: 0, r: 0, demand: 'HIGH', score: 92, label: 'โซนความต้องการสูงมาก' },
      { q: 1, r: 0, demand: 'MEDIUM', score: 74, label: 'โซนมีผู้โดยสารรอรถ' },
      { q: 0, r: 1, demand: 'HIGH', score: 88, label: 'จุดเชื่อมต่อรถไฟฟ้า/ชุมชน' },
      { q: -1, r: 1, demand: 'MEDIUM', score: 65, label: 'โซนเดินทางปกติ' },
      { q: -1, r: 0, demand: 'LOW', score: 45, label: 'โซนรถคล่องตัว' },
      { q: 0, r: -1, demand: 'MEDIUM', score: 71, label: 'โซนมีผู้โดยสารรอรถ' },
      { q: 1, r: -1, demand: 'HIGH', score: 85, label: 'โซนความต้องการสูง' },
    ];

    // Real demand signal: passenger ride requests within the last 60 minutes inside the grid's bounding box.
    // Falls back to the static baseline profile when the database is unavailable or has no recent requests.
    let recentPickups: { lat: number; lng: number; searching: boolean }[] = [];
    try {
      const since = new Date(Date.now() - 60 * 60 * 1000);
      const span = hexRadiusDeg * 4;
      const rows = await this.tripRepo
        .createQueryBuilder('t')
        .select(['t.pickup_lat', 't.pickup_lng', 't.status'])
        .where('t.requested_at >= :since', { since })
        .andWhere('t.pickup_lat BETWEEN :minLat AND :maxLat', { minLat: lat - span, maxLat: lat + span })
        .andWhere('t.pickup_lng BETWEEN :minLng AND :maxLng', { minLng: lng - span, maxLng: lng + span })
        .limit(2000)
        .getMany();
      recentPickups = rows.map((r: any) => ({
        lat: Number(r.pickup_lat),
        lng: Number(r.pickup_lng),
        searching: r.status === 'SEARCHING',
      }));
    } catch (e: any) {
      this.logger.debug(`Demand heatmap live query unavailable, using baseline: ${e?.message || e}`);
    }
    const useLiveData = recentPickups.length > 0;

    const cells = axialOffsets.map((cell) => {
      const cLat = lat + (cell.r * 1.5) * hexRadiusDeg;
      const cLng = lng + (cell.q * Math.sqrt(3) + (cell.r * Math.sqrt(3)) / 2) * hexRadiusDeg;

      if (useLiveData) {
        const inCell = recentPickups.filter(
          (p) => this.calculateDistanceKm(p.lat, p.lng, cLat, cLng) <= 0.45,
        );
        const waiting = inCell.filter((p) => p.searching).length;
        // Waiting passengers weigh 3x a completed/historical request
        const raw = inCell.length + waiting * 2;
        const score = Math.min(100, Math.round(raw * 12));
        cell.score = score;
        cell.demand = score >= 70 ? 'HIGH' : score >= 35 ? 'MEDIUM' : 'LOW';
        cell.label =
          waiting > 0
            ? `มีผู้โดยสารรอรถ ${waiting} ราย`
            : inCell.length > 0
            ? `มีการเรียกรถ ${inCell.length} ครั้งใน 1 ชม.`
            : 'โซนรถคล่องตัว';
        (cell as any).waiting = waiting;
        (cell as any).requests = inCell.length;
      }

      const vertices: [number, number][] = [];
      for (let i = 0; i < 6; i++) {
        const angleRad = ((60 * i - 30) * Math.PI) / 180;
        vertices.push([
          Number((cLat + hexRadiusDeg * Math.sin(angleRad)).toFixed(6)),
          Number((cLng + hexRadiusDeg * Math.cos(angleRad)).toFixed(6)),
        ]);
      }

      return {
        cellId: `H3-R8-${cell.q}_${cell.r}`,
        center: { lat: Number(cLat.toFixed(6)), lng: Number(cLng.toFixed(6)) },
        vertices,
        demandLevel: cell.demand,
        demandScore: cell.score,
        label: cell.label,
        waitingPassengers: (cell as any).waiting ?? 0,
        recentRequests: (cell as any).requests ?? 0,
      };
    });

    return {
      algorithm: 'GOZIPP-H3-HEX-GRID-V1',
      source: useLiveData ? 'LIVE_TRIPS_60MIN' : 'BASELINE_PROFILE',
      resolution: 8,
      updatedAt: new Date().toISOString(),
      cells,
    };
  }

  checkServiceAvailability(lat: number, lng: number, serviceType?: string) {
    if (!this.serviceZoneService) {
      return {
        available: true,
        mode: 'ALL_THAILAND',
        reason: 'OK',
        message: 'เปิดให้บริการทั่วประเทศไทย',
        matchedZone: null,
        activeZones: [],
      };
    }
    return this.serviceZoneService.checkAvailability(lat, lng, serviceType);
  }
}
