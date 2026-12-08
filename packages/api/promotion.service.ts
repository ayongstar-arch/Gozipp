import { Injectable, BadRequestException, NotFoundException, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import Redis from 'ioredis';
import axios from 'axios';
import { PromotionRule, CreatePromotionDto } from './dtos';

export interface CampaignPromotion extends PromotionRule {
  code?: string;
  discountPoints?: number;
  serviceTypes?: string[];
  zoneIds?: string[];
  maxBudgetPoints?: number;
  spentBudgetPoints?: number;
}

@Injectable()
export class PromotionService implements OnModuleInit {
  private readonly logger = new Logger(PromotionService.name);
  private readonly redis: Redis;

  private promotions: CampaignPromotion[] = [
    {
      id: 'PROMO-TOPUP-50',
      code: 'TOPUP50',
      name: 'เติมแต้ม 50 รับโบนัสฟรี 10 แต้ม',
      type: 'TOPUP_BONUS',
      description: 'เติมเงินตั้งแต่ 50 บาทขึ้นไป รับโบนัสพิเศษ 10 แต้มทันที',
      condition: { minTopupAmount: 50 },
      benefit: { bonusPoints: 10 },
      active: true,
      maxUsagePerUser: 0,
      maxTotalUsage: 1000,
      currentTotalUsage: 0,
      maxBudgetPoints: 10000,
      spentBudgetPoints: 0,
      startDate: new Date().toISOString(),
      stats: { usersCount: 0, totalPointsGiven: 0, estimatedRevenueGenerated: 0 },
    },
    {
      id: 'PROMO-NEW-USER',
      code: 'WELCOME3',
      name: 'ผู้โดยสารใหม่ ฟรีค่าบริการระบบ 3 ครั้งแรก',
      type: 'RIDE_DISCOUNT',
      description: 'ยกเว้นค่าธรรมเนียมระบบสำหรับ 3 เที่ยวแรกของผู้โดยสารใหม่',
      condition: { maxPriorRides: 3 },
      benefit: { isFree: true },
      active: true,
      maxUsagePerUser: 3,
      maxTotalUsage: 5000,
      currentTotalUsage: 0,
      maxBudgetPoints: 30000,
      spentBudgetPoints: 0,
      stats: { usersCount: 0, totalPointsGiven: 0, estimatedRevenueGenerated: 0 },
    },
    {
      id: 'PROMO-SAMUTPRAKAN',
      code: 'SAMUTPRAKAN',
      name: 'ฉลองเปิดโซนนำร่อง สมุทรปราการ (ฟรีค่าธรรมเนียม)',
      type: 'PROMO_CODE' as any,
      description: 'กรอกรหัส SAMUTPRAKAN รับส่วนลดค่าบริการระบบ 5 แต้ม (ทั้งวินและแท็กซี่)',
      discountPoints: 5,
      condition: {},
      benefit: { discountAmount: 5, isFree: true },
      serviceTypes: ['MOTO', 'TAXI'],
      zoneIds: ['ZONE-SAMUTPRAKAN'],
      active: true,
      maxUsagePerUser: 2,
      maxTotalUsage: 1000,
      currentTotalUsage: 0,
      maxBudgetPoints: 5000,
      spentBudgetPoints: 0,
      stats: { usersCount: 0, totalPointsGiven: 0, estimatedRevenueGenerated: 0 },
    },
  ];

  // Fallback in-memory redemption counter when DB is absent
  private usageLogs: Map<string, Map<string, number>> = new Map();

  constructor(@Optional() private readonly dataSource?: DataSource) {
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
    await this.reloadFromStorage();
  }

  async reloadFromStorage() {
    if (this.dataSource) {
      try {
        const rows = await this.dataSource.query(
          `SELECT * FROM promotions ORDER BY created_at DESC`,
        );
        if (Array.isArray(rows) && rows.length > 0) {
          this.promotions = rows.map((r: any) => ({
            id: r.code || r.id,
            code: r.code,
            name: r.name || r.title,
            type: r.type || 'PROMO_CODE',
            description: r.description || r.title,
            discountPoints: Number(r.discount_points) || 0,
            condition: {
              minTopupAmount: Number(r.min_spend) || undefined,
            },
            benefit: {
              bonusPoints: Number(r.bonus_points) || 0,
              discountAmount: Number(r.discount_points) || 0,
              isFree: Boolean(r.is_free_ride),
            },
            serviceTypes: Array.isArray(r.service_types) ? r.service_types : undefined,
            zoneIds: Array.isArray(r.zone_ids) ? r.zone_ids : undefined,
            active: Boolean(r.is_active),
            maxUsagePerUser: Number(r.max_usage_per_user) || 0,
            maxTotalUsage: Number(r.usage_limit) || 0,
            currentTotalUsage: Number(r.used_count) || 0,
            maxBudgetPoints: Number(r.max_budget_points) || 0,
            spentBudgetPoints: Number(r.spent_budget_points) || 0,
            startDate: r.valid_from ? new Date(r.valid_from).toISOString() : undefined,
            endDate: r.valid_until ? new Date(r.valid_until).toISOString() : undefined,
            stats: {
              usersCount: Number(r.used_count) || 0,
              totalPointsGiven: Number(r.spent_budget_points) || 0,
              estimatedRevenueGenerated: (Number(r.used_count) || 0) * 35,
            },
          }));
          return;
        } else {
          // Seed initial campaigns into PostgreSQL promotions table
          for (const seed of this.promotions) {
            await this.persistCampaignToDb(seed);
          }
          return;
        }
      } catch {}
    }

    try {
      const saved = await this.redis.get('config:promotions');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          this.promotions = parsed;
        }
      }
    } catch {}
  }

  private async persistCampaignToDb(p: CampaignPromotion) {
    if (this.dataSource) {
      try {
        const code = (p.code || p.id).toUpperCase();
        await this.dataSource.query(
          `INSERT INTO promotions (
             code, title, name, type, description, discount_points, bonus_points, is_free_ride,
             min_spend, valid_from, valid_until, usage_limit, used_count, max_usage_per_user,
             max_budget_points, spent_budget_points, service_types, zone_ids, is_active
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb,$18::jsonb,$19)
           ON CONFLICT (code) DO UPDATE SET
             title = EXCLUDED.title, name = EXCLUDED.name, type = EXCLUDED.type,
             description = EXCLUDED.description, discount_points = EXCLUDED.discount_points,
             bonus_points = EXCLUDED.bonus_points, is_free_ride = EXCLUDED.is_free_ride,
             min_spend = EXCLUDED.min_spend, valid_until = EXCLUDED.valid_until,
             usage_limit = EXCLUDED.usage_limit, used_count = EXCLUDED.used_count,
             max_usage_per_user = EXCLUDED.max_usage_per_user,
             max_budget_points = EXCLUDED.max_budget_points,
             spent_budget_points = EXCLUDED.spent_budget_points,
             service_types = EXCLUDED.service_types, zone_ids = EXCLUDED.zone_ids,
             is_active = EXCLUDED.is_active`,
          [
            code,
            p.name,
            p.name,
            p.type,
            p.description,
            p.discountPoints || p.benefit?.discountAmount || 0,
            p.benefit?.bonusPoints || 0,
            Boolean(p.benefit?.isFree),
            p.condition?.minTopupAmount || 0,
            p.startDate || new Date().toISOString(),
            p.endDate || '2029-12-31T23:59:59Z',
            p.maxTotalUsage || 1000,
            p.currentTotalUsage || 0,
            p.maxUsagePerUser || 0,
            p.maxBudgetPoints || 0,
            p.spentBudgetPoints || 0,
            p.serviceTypes ? JSON.stringify(p.serviceTypes) : null,
            p.zoneIds ? JSON.stringify(p.zoneIds) : null,
            p.active,
          ],
        );
      } catch {}
    }

    try {
      await this.redis.set('config:promotions', JSON.stringify(this.promotions));
    } catch {}
  }

  getAllPromotions() {
    return this.promotions;
  }

  async createPromotion(dto: CreatePromotionDto & Record<string, any>) {
    const rawCode = String(dto.code || dto.id || `PROMO-${Date.now().toString().slice(-6)}`)
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/g, '');
    const name = String(dto.name || '').trim();
    if (!name) throw new BadRequestException('กรุณาระบุชื่อแคมเปญโปรโมชัน');

    const discountPts = Number(dto.discountPoints ?? dto.discountAmount ?? 0);
    const bonusPts = Number(dto.bonusPoints ?? 0);

    const newRule: CampaignPromotion = {
      id: rawCode,
      code: rawCode,
      name,
      type: (dto.type || 'PROMO_CODE') as any,
      description:
        dto.description ||
        (dto.type === 'TOPUP_BONUS'
          ? `เติม ${dto.minTopupAmount || 50}฿ รับโบนัส +${bonusPts} แต้ม`
          : dto.isFreeRide
          ? 'ฟรีค่าบริการระบบ'
          : `ส่วนลดค่าบริการระบบ ${discountPts} แต้ม`),
      discountPoints: discountPts,
      condition: {
        minTopupAmount: dto.minTopupAmount ? Number(dto.minTopupAmount) : undefined,
        startTime: dto.startTime,
        endTime: dto.endTime,
        allowedAreaIds: dto.allowedAreaIds,
      },
      benefit: {
        bonusPoints: bonusPts,
        discountAmount: discountPts,
        isFree: Boolean(dto.isFreeRide),
      },
      serviceTypes: Array.isArray(dto.serviceTypes) ? dto.serviceTypes : undefined,
      zoneIds: Array.isArray(dto.zoneIds) ? dto.zoneIds : undefined,
      active: dto.active !== undefined ? Boolean(dto.active) : true,
      maxUsagePerUser: Number(dto.maxUsagePerUser) || 1,
      maxTotalUsage: Number(dto.maxTotalUsage) || 1000,
      currentTotalUsage: 0,
      maxBudgetPoints: Number(dto.maxBudgetPoints) || 0,
      spentBudgetPoints: 0,
      startDate: dto.startDate || new Date().toISOString(),
      endDate: dto.endDate,
      stats: { usersCount: 0, totalPointsGiven: 0, estimatedRevenueGenerated: 0 },
    };

    const existingIdx = this.promotions.findIndex((p) => p.id === rawCode || p.code === rawCode);
    if (existingIdx >= 0) {
      this.promotions[existingIdx] = newRule;
    } else {
      this.promotions.unshift(newRule);
    }

    await this.persistCampaignToDb(newRule);
    return newRule;
  }

  async togglePromotion(id: string) {
    const promo = this.promotions.find((p) => p.id === id || p.code === id);
    if (!promo) throw new NotFoundException(`ไม่พบโปรโมชันรหัส ${id}`);
    promo.active = !promo.active;
    await this.persistCampaignToDb(promo);
    this.logger.log(`Promotion ${promo.name} is now ${promo.active ? 'ACTIVE' : 'INACTIVE'}`);
    return promo;
  }

  async deletePromotion(id: string) {
    const promo = this.promotions.find((p) => p.id === id || p.code === id);
    if (!promo) throw new NotFoundException(`ไม่พบโปรโมชันรหัส ${id}`);
    this.promotions = this.promotions.filter((p) => p.id !== id && p.code !== id);
    if (this.dataSource) {
      try {
        await this.dataSource.query(`DELETE FROM promotions WHERE code = $1`, [promo.code || promo.id]);
      } catch {}
    }
    try {
      await this.redis.set('config:promotions', JSON.stringify(this.promotions));
    } catch {}
    return { success: true, deletedId: id };
  }

  async validateAndRedeemCode(params: {
    code: string;
    passengerId: string;
    serviceType?: string;
    zoneId?: string;
    commitRedemption?: boolean;
    tripId?: string;
  }) {
    const normalized = String(params.code || '').trim().toUpperCase();
    if (!normalized) throw new BadRequestException('กรุณากรอกรหัสคูปองส่วนลด');

    const promo = this.promotions.find(
      (p) => (p.code || p.id).toUpperCase() === normalized,
    );
    if (!promo || !this.isPromoActive(promo)) {
      throw new BadRequestException('รหัสส่วนลดไม่ถูกต้อง หมดอายุ หรือครบสิทธิ์แล้ว');
    }

    if (params.serviceType && Array.isArray(promo.serviceTypes) && promo.serviceTypes.length > 0) {
      if (!promo.serviceTypes.includes(params.serviceType.toUpperCase())) {
        throw new BadRequestException(`รหัสส่วนลดนี้ใช้ได้เฉพาะบริการ ${promo.serviceTypes.join(', ')}`);
      }
    }

    if (params.zoneId && Array.isArray(promo.zoneIds) && promo.zoneIds.length > 0) {
      if (!promo.zoneIds.includes(params.zoneId)) {
        throw new BadRequestException('รหัสส่วนลดนี้ใช้ได้เฉพาะในพื้นที่โซนที่กำหนดเท่านั้น');
      }
    }

    const userCount = await this.getUserRedemptionCount(params.passengerId, normalized);
    if (promo.maxUsagePerUser > 0 && userCount >= promo.maxUsagePerUser) {
      throw new BadRequestException('คุณใช้สิทธิ์รหัสส่วนลดนี้ครบตามจำนวนที่กำหนดแล้ว');
    }

    const benefitPoints = promo.benefit?.isFree
      ? Math.max(2, promo.discountPoints || 5)
      : promo.discountPoints || promo.benefit?.discountAmount || promo.benefit?.bonusPoints || 2;

    if (promo.maxBudgetPoints && promo.maxBudgetPoints > 0) {
      if ((promo.spentBudgetPoints || 0) + benefitPoints > promo.maxBudgetPoints) {
        promo.active = false;
        await this.persistCampaignToDb(promo);
        throw new BadRequestException('งบประมาณแคมเปญส่วนลดนี้เต็มโควตาแล้ว');
      }
    }

    if (params.commitRedemption) {
      await this.recordRedemption(promo, params.passengerId, benefitPoints, params.tripId);
    }

    return {
      valid: true,
      code: normalized,
      name: promo.name,
      description: promo.description,
      isFreeRide: Boolean(promo.benefit?.isFree),
      discountPoints: benefitPoints,
      message: `ใช้คูปอง "${promo.name}" สำเร็จ (ประหยัด ${benefitPoints} แต้ม)`,
    };
  }

  private async getUserRedemptionCount(passengerId: string, code: string): Promise<number> {
    if (this.dataSource) {
      try {
        const rows = await this.dataSource.query(
          `SELECT COUNT(*) AS cnt FROM promotion_redemptions WHERE promo_code = $1 AND passenger_id = $2`,
          [code, passengerId],
        );
        return Number(rows?.[0]?.cnt) || 0;
      } catch {}
    }
    return this.usageLogs.get(passengerId)?.get(code) || 0;
  }

  private async recordRedemption(promo: CampaignPromotion, passengerId: string, benefitPoints: number, tripId?: string) {
    const code = (promo.code || promo.id).toUpperCase();
    promo.currentTotalUsage = (promo.currentTotalUsage || 0) + 1;
    promo.spentBudgetPoints = (promo.spentBudgetPoints || 0) + benefitPoints;
    promo.stats.usersCount++;
    promo.stats.totalPointsGiven += benefitPoints;

    if (promo.maxBudgetPoints && promo.maxBudgetPoints > 0 && promo.spentBudgetPoints >= promo.maxBudgetPoints) {
      promo.active = false;
    }

    const uMap = this.usageLogs.get(passengerId) || new Map<string, number>();
    uMap.set(code, (uMap.get(code) || 0) + 1);
    this.usageLogs.set(passengerId, uMap);

    if (this.dataSource) {
      try {
        await this.dataSource.query(
          `INSERT INTO promotion_redemptions (promo_code, passenger_id, trip_id, benefit_points)
           VALUES ($1, $2, $3, $4)`,
          [code, passengerId, tripId || null, benefitPoints],
        );
      } catch {}
    }

    await this.persistCampaignToDb(promo);
  }

  private isPromoActive(p: CampaignPromotion): boolean {
    if (!p.active) return false;
    const now = new Date();
    if (p.startDate && new Date(p.startDate) > now) return false;
    if (p.endDate && new Date(p.endDate) < now) return false;
    if (p.maxTotalUsage > 0 && p.currentTotalUsage >= p.maxTotalUsage) return false;
    if (p.maxBudgetPoints && p.maxBudgetPoints > 0 && (p.spentBudgetPoints || 0) >= p.maxBudgetPoints) return false;
    return true;
  }

  private checkUsageLimitSync(passengerId: string, promoId: string, limit: number): boolean {
    if (limit <= 0) return true;
    const userLog = this.usageLogs.get(passengerId);
    if (!userLog) return true;
    return (userLog.get(promoId) || 0) < limit;
  }

  evaluateTopup(passengerId: string, amount: number): { rule: PromotionRule | null; bonus: number } {
    const rules = this.promotions.filter(
      (p) =>
        this.isPromoActive(p) &&
        p.type === 'TOPUP_BONUS' &&
        p.condition.minTopupAmount !== undefined &&
        amount >= p.condition.minTopupAmount &&
        this.checkUsageLimitSync(passengerId, p.code || p.id, p.maxUsagePerUser || 0),
    );
    rules.sort((a, b) => (b.benefit.bonusPoints || 0) - (a.benefit.bonusPoints || 0));
    if (rules.length > 0) {
      return { rule: rules[0], bonus: rules[0].benefit.bonusPoints || 0 };
    }
    return { rule: null, bonus: 0 };
  }

  evaluateRide(
    passengerId: string,
    priorRidesCount: number,
    currentHour: number,
    areaId?: string,
  ): { rule: PromotionRule | null; discount: number; isFree: boolean } {
    const rules = this.promotions.filter((p) => this.isPromoActive(p) && p.type === 'RIDE_DISCOUNT');
    const bestRule = rules.find((p) => {
      if (!this.checkUsageLimitSync(passengerId, p.code || p.id, p.maxUsagePerUser || 0)) return false;
      if (p.condition.startTime && p.condition.endTime) {
        const startH = parseInt(p.condition.startTime.split(':')[0], 10);
        const endH = parseInt(p.condition.endTime.split(':')[0], 10);
        if (currentHour < startH || currentHour >= endH) return false;
      }
      if (p.condition.allowedAreaIds && p.condition.allowedAreaIds.length > 0) {
        if (!areaId || !p.condition.allowedAreaIds.includes(areaId)) return false;
      }
      if (p.condition.maxPriorRides !== undefined && priorRidesCount >= p.condition.maxPriorRides) {
        return false;
      }
      return true;
    });

    if (bestRule) {
      return {
        rule: bestRule,
        discount: bestRule.benefit.discountAmount || 0,
        isFree: !!bestRule.benefit.isFree,
      };
    }
    return { rule: null, discount: 0, isFree: false };
  }

  logUsage(promoId: string, benefitAmount: number, revenueGenerated = 0) {
    const promo = this.promotions.find((p) => p.id === promoId || p.code === promoId);
    if (promo) {
      promo.stats.usersCount++;
      promo.stats.totalPointsGiven += benefitAmount;
      promo.stats.estimatedRevenueGenerated += revenueGenerated;
      promo.currentTotalUsage++;
      promo.spentBudgetPoints = (promo.spentBudgetPoints || 0) + benefitAmount;
      void this.persistCampaignToDb(promo);
    }
  }

  async analyzePromotions() {
    const promoData = this.promotions.map((p) => ({
      id: p.id,
      name: p.name,
      type: p.type,
      cost_points: p.spentBudgetPoints || p.stats.totalPointsGiven,
      incremental_revenue_baht: p.stats.estimatedRevenueGenerated,
      users: p.currentTotalUsage || p.stats.usersCount,
    }));

    try {
      const aiRes = await axios.post(
        process.env.LOCAL_AI_URL || 'http://localhost:11434/api/generate',
        {
          model: process.env.LOCAL_AI_MODEL || 'typhoon',
          prompt: `Analyze Thai ride-hailing promotions ROI JSON only: ${JSON.stringify(promoData)}`,
          stream: false,
        },
        { timeout: 4000 },
      );
      return JSON.parse(aiRes.data?.response || '[]');
    } catch {
      return promoData.map((p) => ({
        promoId: p.id,
        roiPercent: p.cost_points > 0 ? Math.round(((p.incremental_revenue_baht - p.cost_points) / p.cost_points) * 100) : 100,
        status: p.cost_points === 0 || p.incremental_revenue_baht >= p.cost_points ? 'GREEN' : 'YELLOW',
        reason: 'วิเคราะห์จากยอดการแลกคูปองและงบประมาณจริงใน PostgreSQL',
        suggestion: 'ควบคุมเพดานงบประมาณ (Budget Cap) ตามโซนพื้นที่นำร่อง',
      }));
    }
  }
}
