import { Injectable, BadRequestException, ForbiddenException, Logger, OnModuleInit, NotFoundException, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In } from 'typeorm';
import Redis from 'ioredis';
import * as argon2 from 'argon2';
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
import { normalizeThaiMobileNumber } from './common/phone.util';
import { hashPin } from './common/pin-crypto';
import { randomInt, randomBytes, randomUUID } from 'crypto';
import { enforceOtpRequestGuards, OtpRequestContext } from './common/otp-guard';
import { assertConsent, recordConsent, markConsentVerified } from './common/consent';
import { recordOtpEvent } from './common/otp-metrics';

const TRIP_SHARE_TTL_SECONDS = 6 * 60 * 60; // share links live at most 6 hours
const TRIP_SHARE_ACTIVE_STATUSES = ['SEARCHING', 'ACCEPTED', 'DRIVER_ARRIVED', 'IN_PROGRESS'];

type OtpPurpose = 'REGISTER' | 'RESET_PIN';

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

    let inviterId: string | null = null;
    if (dto.referralCode) {
      const inviter = await this.passengerRepo.findOne({ where: { referral_code: dto.referralCode } });
      if (inviter) {
        inviterId = inviter.id;
      }
    }

    let passenger = existing;
    if (passenger) {
      passenger.name = dto.name || passenger.name;
      if (dto.referralCode && !passenger.referral_code) {
        passenger.referral_code = dto.referralCode;
      }
      await this.passengerRepo.save(passenger);
    } else {
      passenger = this.passengerRepo.create({
        phone: dto.phoneNumber,
        name: dto.name,
        points_balance: 0,
        free_rides_remaining: 3,
        referral_code: `P-${Math.random().toString(36).toUpperCase().slice(-6)}`,
        referred_by_id: inviterId || undefined,
      });
      await this.passengerRepo.save(passenger);

      if (inviterId) {
        const referralPoints = parseInt(await this.redis.get('config:referral_points') || '50');
        await this.creditService.addBonusPoints(inviterId, referralPoints, 'Referral Bonus');
      }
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

  async requestPinResetOtp(phoneNumber: string, ctx: OtpRequestContext = {}) {
    phoneNumber = this.requirePhoneNumber(phoneNumber);
    const existing = await this.passengerRepo.findOne({ where: { phone: phoneNumber } });
    if (!existing) {
      throw new BadRequestException('ไม่พบบัญชีผู้โดยสารนี้');
    }
    return this.requestOtp(phoneNumber, 'RESET_PIN', ctx);
  }

  async resetPinWithOtp(phoneNumber: string, otp: string, newPin: string, deviceMeta: DeviceMetadata = {}) {
    phoneNumber = this.requirePhoneNumber(phoneNumber);
    const existing = await this.passengerRepo.findOne({ where: { phone: phoneNumber } });
    if (!existing) {
      throw new BadRequestException('ไม่พบบัญชีผู้โดยสารนี้');
    }

    await this.verifyOtp(phoneNumber, otp, 'RESET_PIN');

    // SIM-swap / recycled-number protection: a dormant account cannot be taken over by OTP alone.
    // PIN_RESET_DORMANT_DAYS (default 180); such users go through the staff-approved pin-reset flow.
    const dormantDays = parseInt(process.env.PIN_RESET_DORMANT_DAYS || '180', 10);
    const lastActive = (await this.authService.lastActivityAt(existing.id).catch(() => null)) || existing.updated_at;
    if (lastActive && Date.now() - new Date(lastActive).getTime() > dormantDays * 86400000) {
      this.logger.warn(`PIN_RESET_BLOCKED_DORMANT passenger=${existing.id}`);
      throw new ForbiddenException('บัญชีนี้ไม่ได้ใช้งานเป็นเวลานาน เพื่อความปลอดภัยกรุณาติดต่อเจ้าหน้าที่เพื่อยืนยันตัวตนก่อนรีเซ็ต PIN');
    }

    if (!/^\d{6}$/.test(newPin)) {
      throw new BadRequestException('PIN ต้องเป็นตัวเลข 6 หลัก');
    }

    const hash = await hashPin(newPin);
    await this.passengerRepo.update(existing.id, { pin_hash: hash });
    // Sign out every existing session so a device in the wrong hands loses access after the reset.
    await this.authService.revokeOtherSessions(existing.id)
      .catch((e: any) => this.logger.warn(`Session revoke after PIN reset failed: ${e?.message || e}`));
    this.logger.log(`PIN_RESET_SELF_SERVICE passenger=${existing.id}`);
    const tokens = await this.authService.issueTokens(existing.id, 'PASSENGER', deviceMeta);

    return {
      success: true,
      message: 'รีเซ็ต PIN สำเร็จ',
      ...tokens,
      passengerId: existing.id,
      name: existing.name,
      freeRidesRemaining: existing.free_rides_remaining,
    };
  }

  private requirePhoneNumber(value: string): string {
    const normalized = normalizeThaiMobileNumber(value);
    if (!normalized) {
      throw new BadRequestException('กรุณากรอกเบอร์โทรศัพท์มือถือไทยให้ถูกต้อง');
    }
    return normalized;
  }

  private getWelcomePromotionPoints(): number {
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
      referralCode: passenger.referral_code,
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

  async getPricingConfig() {
    const baseFare = await this.redis.get('config:trip_base_fare_points');
    const overdraftLimit = await this.redis.get('config:emergency_overdraft_limit');
    return {
      baseFarePoints: baseFare ? parseInt(baseFare, 10) : 2,
      emergencyOverdraftLimit: overdraftLimit ? parseInt(overdraftLimit, 10) : 5,
    };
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
            points_balance: 60,
            free_rides_remaining: 3,
          });
          passengerId = passenger.id;
        } catch (e: any) {
          this.logger.warn(`Failed auto-provisioning passenger: ${e?.message || e}`);
        }
      }

      dto.passengerId = passengerId || (passenger ? passenger.id : crypto.randomUUID());

      // 2. Map route
      const route = await this.mapService.getRoutingInfo(
        dto.pickupLat, dto.pickupLng,
        dto.destLat, dto.destLng
      );

      // 3. Pricing & Balance
      const pricing = await this.getPricingConfig();
      const pointsRequired = pricing.baseFarePoints;

      let balance = 0;
      try {
        balance = await this.creditService.getBalance(dto.passengerId);
      } catch (err: any) {
        this.logger.warn(`Could not fetch balance from credit service: ${err?.message || err}`);
        balance = passenger ? Number(passenger.points_balance) : 60;
      }

      const hasFreeRides = (passenger?.free_rides_remaining ?? 0) > 0;
      const canAfford = hasFreeRides || balance >= pointsRequired;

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
      const serviceType = (dto.serviceType || 'MOTO').toUpperCase();

      // Geo-Fenced Rollout Check (Server-Authoritative Pilot Zone Gating)
      if (this.serviceZoneService) {
        const geoCheck = this.serviceZoneService.checkAvailability(dto.pickupLat, dto.pickupLng, serviceType);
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

      // Feature Flag Check: Staging isolation — public TAXI booking blocked if disabled
      if (serviceType === 'TAXI') {
        const publicBooking = process.env.TAXI_PUBLIC_BOOKING_ENABLED === 'true';
        if (!publicBooking) {
          throw new BadRequestException('บริการ GOZIPP TAXI ยังไม่เปิดให้บริการสาธารณะในขณะนี้ (อยู่ระหว่างการทดสอบระบบ)');
        }
      }

      const tripFare = serviceType === 'TAXI'
        ? (this.fareService ? this.fareService.estimateFare({ pickupLat: dto.pickupLat, pickupLng: dto.pickupLng, destLat: dto.destLat, destLng: dto.destLng, serviceType: 'TAXI', distanceKm: route.distanceKm }).estimatedFare : 60)
        : (hasFreeRides ? 0 : pointsRequired);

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
          dest_lat: dto.destLat,
          dest_lng: dto.destLng,
          dest_address: dto.destAddress,
          distance_km: route.distanceKm,
          fare: tripFare,
          // Platform fee in points (GP 0%): this, not the cash fare, is what the wallet is charged.
          credits_used: hasFreeRides ? 0 : Math.max(0, pointsRequired - Math.max(0, Number((dto as any).promoDiscountPoints) || 0)),
          status: tripStatus,
          scheduled_at: scheduledDate || undefined,
          preferred_driver_id: dto.preferredDriverId || undefined,
          idempotency_key: dto.idempotencyKey || undefined,
          arrival_verified: false,
          arrival_verification_status: 'UNVERIFIED',
        });
      } catch (dbErr: any) {
        this.logger.warn(`tripRepo.save encountered error (${dbErr.message}), attempting fallback insert`);
        try {
          await this.tripRepo.query(
            `INSERT INTO trips (id, passenger_id, service_type, pickup_address, dest_address, distance_km, fare, credits_used, status, scheduled_at, preferred_driver_id, idempotency_key, arrival_verified, arrival_verification_status)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
            [tripId, dto.passengerId, serviceType, dto.pickupAddress, dto.destAddress, route.distanceKm, tripFare, (hasFreeRides ? 0 : Math.max(0, pointsRequired - Math.max(0, Number((dto as any).promoDiscountPoints) || 0))), tripStatus, scheduledDate || null, dto.preferredDriverId || null, dto.idempotencyKey || null, false, 'UNVERIFIED']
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
        isFreeRide: hasFreeRides,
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
      scheduledAt: trip.scheduled_at,
      preferredDriverId: trip.preferred_driver_id,
    };
  }

  async canAccessTrip(tripId: string, userId: string): Promise<boolean> {
    const trip = await this.tripRepo.findOne({ where: { id: tripId } });
    return !!trip && (trip.passenger_id === userId || trip.driver_id === userId);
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

  async cancelRide(tripId: string, passengerId: string) {
    const trip = await this.tripRepo.findOne({ where: { id: tripId, passenger_id: passengerId } });
    if (!trip) throw new NotFoundException('ไม่พบการเดินทาง');
    // Cancel is allowed until the trip starts. After the driver has arrived the system-fee
    // points are kept (no refund); the cash fare is never involved (GP 0%).
    if (!['SEARCHING', 'SCHEDULED', 'ACCEPTED', 'DRIVER_ARRIVED'].includes(trip.status)) {
      throw new BadRequestException('ไม่สามารถยกเลิกในสถานะนี้ได้');
    }

    await this.tripRepo.update(tripId, {
      status: 'CANCELLED',
      cancelled_at: new Date(),
      cancel_reason: 'PASSENGER_CANCELLED',
    });
    await this.redis.hset(`trip:${tripId}`, 'status', 'CANCELLED');
    // Tell the driver (and the trip room) right away; the gateway relays this channel.
    await this.redis.publish('admin:trip:intervention', JSON.stringify({
      type: 'TRIP_CANCELLED',
      status: 'CANCELLED',
      tripId,
      passengerId,
      driverId: trip.driver_id || null,
      cancelledBy: 'PASSENGER',
      reason: 'ผู้โดยสารยกเลิกการเดินทาง',
    })).catch((e: any) => this.logger.warn(`Cancel notify failed for ${tripId}: ${e?.message || e}`));

    if (trip.driver_id) {
      await this.redis.del(`driver:${trip.driver_id}:active_assignment`);
      await this.driverRepo.update(trip.driver_id, { current_status: 'IDLE' });
      await this.redis.hset(`driver:${trip.driver_id}:stats`, 'status', 'IDLE');
      try {
        await this.tripRepo.manager.query('DELETE FROM driver_active_assignments WHERE trip_id = $1', [tripId]);
      } catch {}
    }

    // Refund the points that were charged (credits_used), never the cash fare (P0-3).
    if (trip.status === 'ACCEPTED' && Number(trip.credits_used) > 0) {
      await this.creditService.refundForRide(passengerId, tripId, Number(trip.credits_used), 'Trip cancelled before departure');
    }

    const feeKept = trip.status === 'DRIVER_ARRIVED' ? Number(trip.credits_used) || 0 : 0;
    return {
      success: true,
      message: feeKept ? 'ยกเลิกแล้ว (ไม่คืนแต้มค่าบริการเนื่องจากคนขับมาถึงจุดรับแล้ว)' : 'Ride cancelled successfully',
      pointsKept: feeKept,
    };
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
    return this.tripRepo.findOne({
      where: {
        passenger_id: passengerId,
        status: In(['SEARCHING', 'SCHEDULED', 'ACCEPTED', 'DRIVER_ARRIVED', 'IN_PROGRESS'])
      }
    });
  }

  // --- DRIVER LOOKUP FOR REGULAR / FAVORITE DRIVERS ---

  async lookupDrivers(query: string) {
    if (!query || query.trim().length === 0) return [];
    const clean = query.trim();
    const qb = this.driverRepo.createQueryBuilder('driver')
      .where('driver.approval_status = :approved', { approved: 'APPROVED' });

    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clean)) {
      qb.andWhere('driver.id = :id', { id: clean });
    } else {
      qb.andWhere(
        '(driver.name ILIKE :q OR driver.nickname ILIKE :q OR driver.plate ILIKE :q OR driver.phone ILIKE :q)',
        { q: `%${clean}%` }
      );
    }

    const drivers = await qb.take(8).getMany();
    return drivers.map((d) => ({
      id: d.id,
      name: d.name,
      nickname: d.nickname || d.name,
      plate: d.plate,
      phone: d.phone,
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
      phone: d.phone,
      rating: Number(d.rating || 5),
      stationId: d.station_id,
      totalTrips: d.total_trips,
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
      name: string;
      plate: string;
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

      results.push({
        id: d.id,
        name: d.name,
        plate: d.plate,
        rating: Number(d.rating) || 5.0,
        lat: dLat,
        lng: dLng,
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
