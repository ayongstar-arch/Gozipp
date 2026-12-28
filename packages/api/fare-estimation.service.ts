import { Injectable, BadRequestException, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import Redis from 'ioredis';
import { ServicePricingService } from './pricing/service-pricing.service';
import { ServiceZoneService } from './service-zone.service';

export interface PricingPolicyConfig {
  commissionModel: 'ZERO_COMMISSION_GP0';
  driverCommissionPct: 0;
  baseFarePoints: number; // Default / MOTO passenger platform fee points
  motoFeePoints: number; // MOTO passenger platform fee points
  taxiFeePoints: number; // TAXI passenger platform fee points
  emergencyOverdraftLimit: number;
  // DLT Motorcycle Taxi Statutory Guidance Rates (Ministerial Regulation)
  motoBase2KmThb: number; // First 2 km (default 25 THB)
  motoKm2To5RateThb: number; // Km 2-5 per km (default 5 THB)
  motoOver5KmRateThb: number; // Over 5 km per km (default 10 THB)
  surgeMultiplier: number; // 1.0 default (1.0 - 1.5 cap)
  // Points-payment exchange rates (promotions-config.json)
  pointsPerFareUnit?: number; // points charged per fare unit
  fareUnitThb?: number; // THB per fare unit
  enablePointsPayment?: boolean; // points-payment feature switch
  updatedAt?: string;
}

export interface FareEstimateRequest {
  pickupLat: number;
  pickupLng: number;
  destLat: number;
  destLng: number;
  serviceType?: string; // 'MOTO' | 'TAXI' | 'PUBLIC_TAXI' | 'PRIVATE_CAR_FOR_HIRE'
  distanceKm?: number;
  durationMins?: number;
}

export interface FareEstimateResult {
  serviceType: string;
  vehicleCategory?: string;
  distanceKm: number;
  durationMins: number;
  estimatedFare: number;
  driverCommissionPct: number;
  currency: string;
  breakdown: Record<string, any>;
  isQuotationConfirmed: boolean;
  isTestingQuotation?: boolean;
  requiresPoints?: number;
  promoFreeApplied?: boolean;
  appliedSchedulePhase?: string | null;
  chargeTrigger?: string;
  cancelRefundRule?: string;
  appliedReason?: string;
  pointUnitLabel?: string;
  feeCollectionEnabled?: boolean;
  disclaimer?: string;
}

export const DEFAULT_PRICING_POLICY: PricingPolicyConfig = {
  commissionModel: 'ZERO_COMMISSION_GP0',
  driverCommissionPct: 0,
  baseFarePoints: 2,
  motoFeePoints: 2,
  taxiFeePoints: 5,
  emergencyOverdraftLimit: 5,
  motoBase2KmThb: 25,
  motoKm2To5RateThb: 5,
  motoOver5KmRateThb: 10,
  surgeMultiplier: 1.0,
};

@Injectable()
export class FareEstimationService implements OnModuleInit {
  private readonly logger = new Logger(FareEstimationService.name);
  private readonly redis: Redis;
  private policy: PricingPolicyConfig = { ...DEFAULT_PRICING_POLICY };

  constructor(
    @Optional() private readonly dataSource?: DataSource,
    @Optional() private readonly servicePricingService?: ServicePricingService,
    @Optional() private readonly serviceZoneService?: ServiceZoneService,
  ) {
    this.redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
    });
    this.redis.on('error', () => {});
    // lazyConnect + enableOfflineQueue:false rejects the first command while connecting
    // (ioredis sendCommand), so connect eagerly in production; error listener is attached above.
    if (process.env.NODE_ENV === 'production') this.redis.connect().catch(() => {});
  }

  async onModuleInit() {
    await this.reloadPolicy();
  }

  async reloadPolicy(): Promise<PricingPolicyConfig> {
    if (this.dataSource) {
      try {
        const rows = await this.dataSource.query(
          `SELECT value FROM system_configs WHERE key = 'pricing_policy' LIMIT 1`,
        );
        if (rows?.length && rows[0]?.value) {
          const parsed = typeof rows[0].value === 'string' ? JSON.parse(rows[0].value) : rows[0].value;
          this.policy = this.sanitizePolicy(parsed);
          return this.policy;
        }
      } catch {}
    }

    try {
      const raw = await this.redis.get('config:pricing_policy');
      if (raw) {
        this.policy = this.sanitizePolicy(JSON.parse(raw));
        return this.policy;
      }
      const legacyBase = await this.redis.get('config:trip_base_fare_points');
      const legacyOd = await this.redis.get('config:emergency_overdraft_limit');
      if (legacyBase !== null || legacyOd !== null) {
        this.policy = this.sanitizePolicy({
          ...this.policy,
          baseFarePoints: legacyBase ? parseInt(legacyBase, 10) : this.policy.baseFarePoints,
          motoFeePoints: legacyBase ? parseInt(legacyBase, 10) : this.policy.motoFeePoints,
          emergencyOverdraftLimit: legacyOd ? parseInt(legacyOd, 10) : this.policy.emergencyOverdraftLimit,
        });
      }
    } catch {}

    return this.policy;
  }

  getPolicy(): PricingPolicyConfig {
    return { ...this.policy };
  }

  async updatePolicy(partial: Partial<PricingPolicyConfig>, updatedBy = 'ADMIN'): Promise<PricingPolicyConfig> {
    const merged: Partial<PricingPolicyConfig> = {
      ...this.policy,
      ...partial,
    };
    // Keep baseFarePoints and motoFeePoints synchronized when either is provided
    if (partial.motoFeePoints !== undefined && partial.baseFarePoints === undefined) {
      merged.baseFarePoints = Number(partial.motoFeePoints);
    } else if (partial.baseFarePoints !== undefined && partial.motoFeePoints === undefined) {
      merged.motoFeePoints = Number(partial.baseFarePoints);
    }

    this.policy = this.sanitizePolicy(merged);

    if (this.dataSource) {
      try {
        await this.dataSource.query(
          `INSERT INTO system_configs (key, value, updated_by, updated_at)
           VALUES ('pricing_policy', $1::jsonb, $2, NOW())
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
          [JSON.stringify(this.policy), updatedBy],
        );
      } catch (err: any) {
        this.logger.warn(`Failed saving pricing_policy to DB: ${err?.message}`);
      }
    }

    try {
      await this.redis.set('config:pricing_policy', JSON.stringify(this.policy));
      await this.redis.set('config:trip_base_fare_points', String(this.policy.motoFeePoints));
      await this.redis.set('config:taxi_fee_points', String(this.policy.taxiFeePoints));
      await this.redis.set('config:emergency_overdraft_limit', String(this.policy.emergencyOverdraftLimit));
    } catch {}

    this.servicePricingService?.syncLegacyDirectUpdate(
      {
        motoFeePoints: this.policy.motoFeePoints,
        taxiFeePoints: this.policy.taxiFeePoints,
        updatedBy,
      },
      updatedBy,
    );

    return this.getPolicy();
  }

  private sanitizePolicy(raw: Partial<PricingPolicyConfig>): PricingPolicyConfig {
    const motoFee = Math.max(0, Math.min(100, Number(raw.motoFeePoints ?? raw.baseFarePoints ?? 2)));
    const taxiFee = Math.max(0, Math.min(200, Number(raw.taxiFeePoints ?? 5)));
    const od = Math.max(0, Math.min(500, Number(raw.emergencyOverdraftLimit ?? 5)));
    const mBase = Math.max(10, Math.min(100, Number(raw.motoBase2KmThb ?? 25)));
    const m25 = Math.max(2, Math.min(50, Number(raw.motoKm2To5RateThb ?? 5)));
    const mOver5 = Math.max(5, Math.min(100, Number(raw.motoOver5KmRateThb ?? 10)));
    const surge = Math.max(1.0, Math.min(1.5, Number(raw.surgeMultiplier ?? 1.0)));

    return {
      commissionModel: 'ZERO_COMMISSION_GP0',
      driverCommissionPct: 0, // Strictly 0% GP for both MOTO and TAXI drivers
      baseFarePoints: motoFee,
      motoFeePoints: motoFee,
      taxiFeePoints: taxiFee,
      emergencyOverdraftLimit: od,
      motoBase2KmThb: mBase,
      motoKm2To5RateThb: m25,
      motoOver5KmRateThb: mOver5,
      surgeMultiplier: Number(surge.toFixed(2)),
      updatedAt: new Date().toISOString(),
    };
  }

  /**
   * Calculates DLT statutory motorcycle taxi guidance fare (100% paid directly to driver, GP 0%).
   */
  public calculateOfficialMotoFare(distanceKm: number): {
    riderFareThb: number;
    base2KmFare: number;
    midTierFare: number;
    longTierFare: number;
  } {
    const p = this.policy;
    const base2KmFare = p.motoBase2KmThb;
    let midTierFare = 0;
    let longTierFare = 0;

    if (distanceKm > 2) {
      const midKm = Math.min(distanceKm, 5) - 2;
      midTierFare = midKm * p.motoKm2To5RateThb;
    }
    if (distanceKm > 5) {
      const overKm = distanceKm - 5;
      longTierFare = overKm * p.motoOver5KmRateThb;
    }

    const rawTotal = (base2KmFare + midTierFare + longTierFare) * p.surgeMultiplier;
    const riderFareThb = Math.round(rawTotal);

    return {
      riderFareThb,
      base2KmFare,
      midTierFare: Math.round(midTierFare),
      longTierFare: Math.round(longTierFare),
    };
  }

  /**
   * คำนวณแต้มที่ต้องหักสำหรับการจองรถ
   * - ใช้อัตราแลกเปลี่ยนจาก promotions-config.json
   * - 20 แต้ม = 1 หน่วยค่าโดยสาร (100 THB)
   * - คำนวณจากค่าโดยสาร (estimatedFare / fareUnitThb) * pointsPerFareUnit
   */
  calculatePointsForRide(distanceKm: number, serviceType?: string): number {
    const policy = this.getPolicy();
    const fareUnitThb = policy.fareUnitThb || 100;
    const pointsPerFareUnit = policy.pointsPerFareUnit || 20;

    // คำนวณค่าโดยสารเงิน (ขึ้นกับระยะทางและบริการ)
    let moneyFareThb = 0;
    if (serviceType === 'TAXI' || !serviceType) {
      moneyFareThb = this.calculateOfficialMotoFare(distanceKm).riderFareThb;
    } else if (serviceType === 'MOTO') {
      moneyFareThb = this.calculateOfficialMotoFare(distanceKm).riderFareThb;
    }

    // คำนวณแต้มที่ต้องหัก
    // สำหรับ MOTO: ค่าโดยสาร = RiderFareThb
    // แต้ม = (ค่าโดยสาร / fareUnitThb) * pointsPerFareUnit
    const pointsNeeded = Math.round((moneyFareThb / fareUnitThb) * pointsPerFareUnit);

    return Math.max(1, pointsNeeded); // อย่างน้อย 1 แต้ม
  }

  /**
   * Estimates fare for MOTO and TAXI under strict GP 0% governance:
   * - Both MOTO and TAXI drivers receive 100% of the ride fare (0% commission).
   * - Passengers pay only the Admin-configured platform fee in points (motoFeePoints / taxiFeePoints).
   */
  estimateFare(dto: FareEstimateRequest): FareEstimateResult {
    if (
      dto.pickupLat === undefined || dto.pickupLng === undefined ||
      dto.destLat === undefined || dto.destLng === undefined ||
      isNaN(dto.pickupLat) || isNaN(dto.pickupLng) ||
      isNaN(dto.destLat) || isNaN(dto.destLng)
    ) {
      throw new BadRequestException('พิกัดจุดรับหรือจุดส่งไม่ถูกต้อง');
    }

    if (
      dto.pickupLat < -90 || dto.pickupLat > 90 ||
      dto.destLat < -90 || dto.destLat > 90 ||
      dto.pickupLng < -180 || dto.pickupLng > 180 ||
      dto.destLng < -180 || dto.destLng > 180
    ) {
      throw new BadRequestException('พิกัดอยู่นอกขอบเขตที่รองรับ');
    }

    let distanceKm = dto.distanceKm;
    if (distanceKm === undefined || distanceKm <= 0) {
      distanceKm = this.calculateHaversineDistance(
        dto.pickupLat,
        dto.pickupLng,
        dto.destLat,
        dto.destLng,
      );
    }
    distanceKm = Math.round(distanceKm * 10) / 10;

    let durationMins = dto.durationMins;
    if (durationMins === undefined || durationMins <= 0) {
      durationMins = Math.max(3, Math.ceil((distanceKm / 25) * 60));
    }

    const rawService = (dto.serviceType || 'MOTO').toUpperCase();
    const matchedZoneId =
      this.serviceZoneService?.checkAvailability(dto.pickupLat, dto.pickupLng, rawService)?.matchedZone?.id ||
      null;
    const resolvedPricing = this.servicePricingService
      ? this.servicePricingService.resolveEffectiveSync(rawService, { zoneId: matchedZoneId })
      : null;

    if (rawService === 'MOTO') {
      const motoCalc = this.calculateOfficialMotoFare(distanceKm);
      const commissionPct = resolvedPricing ? resolvedPricing.driverCommissionPct : 0;
      const motoPoints = resolvedPricing ? resolvedPricing.effectiveFeePoints : this.policy.motoFeePoints;
      return {
        serviceType: 'MOTO',
        distanceKm,
        durationMins,
        estimatedFare: motoCalc.riderFareThb,
        driverCommissionPct: commissionPct,
        currency: 'THB',
        breakdown: {
          driverCommissionRate: commissionPct / 100,
          driverReceivesPct: 100 - commissionPct,
          passengerSystemFeePoints: motoPoints,
          riderDirectFareThb: motoCalc.riderFareThb,
          base2KmFare: motoCalc.base2KmFare,
          midTierFare: motoCalc.midTierFare,
          longTierFare: motoCalc.longTierFare,
          surgeMultiplier: this.policy.surgeMultiplier,
          policyVersion: resolvedPricing?.versionNo ?? 1,
          chargeTrigger: resolvedPricing?.chargeTrigger ?? 'ON_DRIVER_ACCEPT',
          description: 'GP ' + commissionPct + '% คนขับรับค่าโดยสาร ' + (100 - commissionPct) + '% (฿${motoPoints}) หักค่าบริการระบบ ' + motoPoints + ' แต้มจากผู้โดยสาร',
        },
        isQuotationConfirmed: true,
        requiresPoints: motoPoints,
        promoFreeApplied: resolvedPricing?.promoFreeApplied ?? false,
        appliedSchedulePhase: resolvedPricing?.appliedSchedulePhase ?? null,
        chargeTrigger: resolvedPricing?.chargeTrigger ?? 'ON_DRIVER_ACCEPT',
        cancelRefundRule: resolvedPricing?.cancelRefundRule ?? 'REFUND_BEFORE_ARRIVAL',
        appliedReason: resolvedPricing?.appliedReason ?? 'ACTIVE_POLICY',
        pointUnitLabel: resolvedPricing?.pointUnitLabel ?? 'Points',
        feeCollectionEnabled: resolvedPricing?.feeCollectionEnabled ?? true,
      };
    }

    const isLarge = rawService === 'TAXI_LARGE' || (dto as any).vehicleCategory === 'LARGE_TAXI';
    const vehicleCategory = rawService === 'PRIVATE_CAR_FOR_HIRE' ? 'PRIVATE_CAR_FOR_HIRE' : 'PUBLIC_TAXI';
    const dltCalculation = this.calculateOfficialThaiTaxiMeter(distanceKm, durationMins, isLarge);
    const taxiCommissionPct = resolvedPricing ? resolvedPricing.driverCommissionPct : 0;
    const taxiPoints = resolvedPricing ? resolvedPricing.effectiveFeePoints : this.policy.taxiFeePoints;
    const taxiCalc = Math.round(dltCalculation.estimatedFare * (1 - taxiCommissionPct / 100));

    return {
      serviceType: 'TAXI',
      vehicleCategory,
      distanceKm,
      durationMins,
      estimatedFare: dltCalculation.estimatedFare,
      driverCommissionPct: taxiCommissionPct,
      currency: 'THB',
      breakdown: {
        ...dltCalculation.breakdown,
        driverCommissionRate: taxiCommissionPct / 100,
        driverReceivesPct: 100 - taxiCommissionPct,
        passengerSystemFeePoints: taxiPoints,
        minFare: dltCalculation.minFare,
        maxFare: dltCalculation.maxFare,
        policyVersion: resolvedPricing?.versionNo ?? 1,
        chargeTrigger: resolvedPricing?.chargeTrigger ?? 'ON_DRIVER_ACCEPT',
        note: 'GP ' + taxiCommissionPct + '% คนขับแท็กซี่รับ ' + (100 - taxiCommissionPct) + '% (฿${taxiPoints}) หักค่าบริการระบบ ' + taxiPoints + ' แต้มจากผู้โดยสาร',
      },
      isQuotationConfirmed: true,
      requiresPoints: taxiPoints,
      promoFreeApplied: resolvedPricing?.promoFreeApplied ?? false,
      appliedSchedulePhase: resolvedPricing?.appliedSchedulePhase ?? null,
      chargeTrigger: resolvedPricing?.chargeTrigger ?? 'ON_DRIVER_ACCEPT',
      cancelRefundRule: resolvedPricing?.cancelRefundRule ?? 'REFUND_BEFORE_ARRIVAL',
      appliedReason: resolvedPricing?.appliedReason ?? 'ACTIVE_POLICY',
      pointUnitLabel: resolvedPricing?.pointUnitLabel ?? 'Points',
      feeCollectionEnabled: resolvedPricing?.feeCollectionEnabled ?? true,
      disclaimer: 'คำนวณตามอัตราค่าโดยสารมิเตอร์จริงของกรมการขนส่งทางบก พ.ศ. 2565',
    };
  }

  /**
   * Statutory DLT rounding rule: fractional part <= 0.50 rounds down; > 0.50 rounds up.
   */
  public dltRound(amount: number): number {
    const floored = Math.floor(amount);
    const microFrac = Math.round((amount - floored) * 1_000_000);
    return microFrac > 500_000 ? Math.ceil(amount) : floored;
  }

  public calculateOfficialThaiTaxiMeter(
    distanceKm: number,
    durationMins: number,
    isLargeVehicle = false,
  ): {
    estimatedFare: number;
    minFare: number;
    maxFare: number;
    breakdown: {
      baseFare: number;
      distanceFare: number;
      trafficDelayMins: number;
      trafficDelayFare: number;
      tierBreakdown: Array<{ tier: string; km: number; ratePerKm: number; subtotal: number }>;
      legalReference: string;
    };
  } {
    const baseFare = isLargeVehicle ? 40 : 35;
    const tiers = [
      { label: '1.1 - 10 กม.', from: 1, to: 10, rate: 6.5 },
      { label: '10.1 - 20 กม.', from: 10, to: 20, rate: 7.0 },
      { label: '20.1 - 40 กม.', from: 20, to: 40, rate: 8.0 },
      { label: '40.1 - 60 กม.', from: 40, to: 60, rate: 8.5 },
      { label: '60.1 - 80 กม.', from: 60, to: 80, rate: 9.0 },
      { label: 'เกิน 80 กม.', from: 80, to: Infinity, rate: 10.5 },
    ];

    let distanceFare = 0;
    const tierBreakdown: Array<{ tier: string; km: number; ratePerKm: number; subtotal: number }> = [
      { tier: '0 - 1 กม. แรก', km: Math.min(1, distanceKm), ratePerKm: baseFare, subtotal: baseFare },
    ];

    if (distanceKm > 1) {
      for (const t of tiers) {
        if (distanceKm <= t.from) break;
        const segmentKm = Math.min(distanceKm, t.to) - t.from;
        const sub = segmentKm * t.rate;
        distanceFare += sub;
        tierBreakdown.push({
          tier: t.label,
          km: Number(segmentKm.toFixed(2)),
          ratePerKm: t.rate,
          subtotal: Number(sub.toFixed(2)),
        });
      }
    }

    const freeFlowMins = (distanceKm / 35) * 60;
    const trafficDelayMins = Math.max(0, Math.round((durationMins - freeFlowMins) * 0.55));
    const trafficDelayFare = trafficDelayMins * 3.0;

    const rawTotal = baseFare + distanceFare + trafficDelayFare;
    const statutoryRounded = this.dltRound(rawTotal);
    const estimatedFare = statutoryRounded % 2 === 0 ? statutoryRounded + 1 : statutoryRounded;

    return {
      estimatedFare,
      minFare: Math.max(baseFare, Math.floor(baseFare + distanceFare)),
      maxFare: Math.ceil(estimatedFare * 1.15),
      breakdown: {
        baseFare,
        distanceFare: Number(distanceFare.toFixed(2)),
        trafficDelayMins,
        trafficDelayFare,
        tierBreakdown,
        legalReference: 'กฎกระทรวงกำหนดอัตราค่าจ้างบรรทุกคนโดยสารสำหรับรถยนต์สาธารณะ พ.ศ. 2565',
      },
    };
  }

  private calculateHaversineDistance(lat1: number, lon1: number, lat2: number, lon2: number): number {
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
    // Multiply straight-line distance by 1.25 urban road winding factor
    return Math.max(0.5, R * c * 1.25);
  }
}
