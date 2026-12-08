import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  Optional,
  Inject,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { randomUUID } from 'crypto';
import Redis from 'ioredis';
import { AuditLogService, AdminAction } from '../common/audit-log.service';
import {
  CancelRefundRule,
  ChargeTrigger,
  CreatePhasedScheduleDto,
  CreatePricingDraftDto,
  DecidePricingApprovalDto,
  EditablePolicyScope,
  PolicyScope,
  SimulatePricingDto,
  SubmitPricingDraftDto,
} from './service-pricing.dtos';

export interface PricingPolicyRecord {
  id: string;
  policy_scope: PolicyScope;
  service_zone_id: string | null;
  version_no: number;
  fee_collection_enabled: boolean;
  fee_points_per_trip: number;
  point_unit_label: string;
  driver_commission_pct: number;
  promo_free_enabled: boolean;
  promo_starts_at: string | null;
  promo_ends_at: string | null;
  charge_trigger: ChargeTrigger;
  cancel_refund_rule: CancelRefundRule;
  effective_from: string;
  effective_to: string | null;
  status: 'DRAFT' | 'PENDING_APPROVAL' | 'APPROVED' | 'ACTIVE' | 'SUPERSEDED' | 'REJECTED';
  change_summary: string | null;
  created_by: string | null;
  approved_by: string | null;
  approved_at: string | null;
  created_at: string;
}

export interface PricingScheduleRecord {
  id: string;
  policy_scope: EditablePolicyScope;
  service_zone_id: string | null;
  phase_order: number;
  phase_name: string;
  fee_points_per_trip: number;
  driver_commission_pct: number;
  starts_at: string;
  ends_at: string | null;
  approval_id: string | null;
  status: 'PENDING_APPROVAL' | 'APPROVED' | 'ACTIVE' | 'SUPERSEDED' | 'REJECTED' | 'CANCELLED';
  created_by: string | null;
  created_at: string;
}

export interface PricingApprovalRecord {
  id: string;
  policy_id: string | null;
  policy_scope: EditablePolicyScope;
  service_zone_id: string | null;
  change_type: 'POLICY_VERSION' | 'PHASED_SCHEDULE';
  before_snapshot: Record<string, any> | null;
  after_snapshot: Record<string, any>;
  request_reason: string;
  requested_by: string;
  requested_role: string | null;
  reviewed_by: string | null;
  reviewed_role: string | null;
  decision: 'PENDING' | 'APPROVED' | 'REJECTED';
  review_note: string | null;
  decided_at: string | null;
  created_at: string;
}

export interface EffectivePricingResolution {
  policyId: string | null;
  policyScope: PolicyScope;
  versionNo: number;
  serviceZoneId: string | null;
  readOnly: boolean;
  feeCollectionEnabled: boolean;
  baseFeePoints: number;
  effectiveFeePoints: number;
  pointUnitLabel: string;
  driverCommissionPct: number;
  promoFreeApplied: boolean;
  chargeTrigger: ChargeTrigger | 'NEVER_CITIZEN_FREE';
  cancelRefundRule: CancelRefundRule;
  appliedSchedulePhase: string | null;
  appliedReason:
    | 'PUBLIC_SPONSORED_FREE'
    | 'FEE_COLLECTION_DISABLED'
    | 'PROMO_FREE_WINDOW'
    | 'PHASED_SCHEDULE'
    | 'ACTIVE_POLICY';
  effectiveFrom: string;
  effectiveTo: string | null;
}

export interface TripPricingSnapshot {
  policyId: string | null;
  policyScope: PolicyScope;
  versionNo: number;
  serviceZoneId: string | null;
  feeCollectionEnabled: boolean;
  baseFeePoints: number;
  promoFreeApplied: boolean;
  promoCodeDiscountPoints: number;
  netFeePoints: number;
  pointUnit: string;
  driverCommissionPct: number;
  chargeTrigger: ChargeTrigger | 'NEVER_CITIZEN_FREE';
  cancelRefundRule: CancelRefundRule;
  appliedSchedulePhase: string | null;
  appliedReason: EffectivePricingResolution['appliedReason'] | 'FREE_RIDE_CREDIT';
  capturedAt: string;
}

export interface AdminActor {
  id: string;
  role: string;
}

@Injectable()
export class ServicePricingService implements OnModuleInit {
  private readonly logger = new Logger(ServicePricingService.name);
  private policies: PricingPolicyRecord[] = [];
  private schedules: PricingScheduleRecord[] = [];
  private approvals: PricingApprovalRecord[] = [];

  constructor(
    @Optional() private readonly dataSource?: DataSource,
    @Optional() private readonly auditLogService?: AuditLogService,
    @Optional() @Inject('REDIS_CLIENT') private readonly redis?: Redis,
  ) {
    this.seedBaselineDefaults();
  }

  private seedBaselineDefaults() {
    const nowIso = new Date('2026-01-01T00:00:00.000Z').toISOString();
    this.policies = [
      {
        id: '10000000-0000-4000-8000-000000000001',
        policy_scope: 'MOTO_PRICING',
        service_zone_id: null,
        version_no: 1,
        fee_collection_enabled: true,
        fee_points_per_trip: 2,
        point_unit_label: 'Points',
        driver_commission_pct: 0,
        promo_free_enabled: false,
        promo_starts_at: null,
        promo_ends_at: null,
        charge_trigger: 'ON_DRIVER_ACCEPT',
        cancel_refund_rule: 'REFUND_BEFORE_ARRIVAL',
        effective_from: nowIso,
        effective_to: null,
        status: 'ACTIVE',
        change_summary: 'Baseline MOTO GP 0% Policy (2 Points / Trip)',
        created_by: 'SYSTEM_SEED',
        approved_by: 'SYSTEM_SEED',
        approved_at: nowIso,
        created_at: nowIso,
      },
      {
        id: '10000000-0000-4000-8000-000000000002',
        policy_scope: 'TAXI_PRICING',
        service_zone_id: null,
        version_no: 1,
        fee_collection_enabled: true,
        fee_points_per_trip: 5,
        point_unit_label: 'Points',
        driver_commission_pct: 0,
        promo_free_enabled: false,
        promo_starts_at: null,
        promo_ends_at: null,
        charge_trigger: 'ON_DRIVER_ACCEPT',
        cancel_refund_rule: 'REFUND_BEFORE_ARRIVAL',
        effective_from: nowIso,
        effective_to: null,
        status: 'ACTIVE',
        change_summary: 'Baseline TAXI GP 0% Policy (5 Points / Trip)',
        created_by: 'SYSTEM_SEED',
        approved_by: 'SYSTEM_SEED',
        approved_at: nowIso,
        created_at: nowIso,
      },
    ];
    this.schedules = [];
    this.approvals = [];
  }

  async onModuleInit() {
    await this.syncFromDatabase();
  }

  private async syncFromDatabase(): Promise<void> {
    if (!this.dataSource || typeof this.dataSource.query !== 'function') return;
    try {
      const existing = await this.dataSource.query(
        `SELECT * FROM service_pricing_policies ORDER BY version_no ASC`,
      );
      if (Array.isArray(existing) && existing.length > 0) {
        this.policies = existing.map((r: any) => this.normalizePolicyRow(r));
      } else {
        for (const seed of this.policies) {
          await this.persistPolicyInsert(seed);
        }
      }

      const schedRows = await this.dataSource.query(
        `SELECT * FROM service_pricing_schedules ORDER BY phase_order ASC`,
      );
      if (Array.isArray(schedRows)) {
        this.schedules = schedRows.map((r: any) => this.normalizeScheduleRow(r));
      }

      const appRows = await this.dataSource.query(
        `SELECT * FROM service_pricing_approvals ORDER BY created_at DESC LIMIT 200`,
      );
      if (Array.isArray(appRows)) {
        this.approvals = appRows.map((r: any) => this.normalizeApprovalRow(r));
      }
      await this.syncRedisCache();
    } catch (err: any) {
      this.logger.debug(`ServicePricingService using in-memory defaults (${err?.message || err})`);
    }
  }

  private normalizePolicyRow(r: any): PricingPolicyRecord {
    return {
      id: r.id,
      policy_scope: r.policy_scope,
      service_zone_id: r.service_zone_id ?? null,
      version_no: Number(r.version_no),
      fee_collection_enabled: Boolean(r.fee_collection_enabled),
      fee_points_per_trip: Number(r.fee_points_per_trip),
      point_unit_label: r.point_unit_label || 'Points',
      driver_commission_pct: Number(r.driver_commission_pct || 0),
      promo_free_enabled: Boolean(r.promo_free_enabled),
      promo_starts_at: r.promo_starts_at ? new Date(r.promo_starts_at).toISOString() : null,
      promo_ends_at: r.promo_ends_at ? new Date(r.promo_ends_at).toISOString() : null,
      charge_trigger: r.charge_trigger || 'ON_DRIVER_ACCEPT',
      cancel_refund_rule: r.cancel_refund_rule || 'REFUND_BEFORE_ARRIVAL',
      effective_from: new Date(r.effective_from || Date.now()).toISOString(),
      effective_to: r.effective_to ? new Date(r.effective_to).toISOString() : null,
      status: r.status,
      change_summary: r.change_summary ?? null,
      created_by: r.created_by ?? null,
      approved_by: r.approved_by ?? null,
      approved_at: r.approved_at ? new Date(r.approved_at).toISOString() : null,
      created_at: new Date(r.created_at || Date.now()).toISOString(),
    };
  }

  private normalizeScheduleRow(r: any): PricingScheduleRecord {
    return {
      id: r.id,
      policy_scope: r.policy_scope,
      service_zone_id: r.service_zone_id ?? null,
      phase_order: Number(r.phase_order),
      phase_name: r.phase_name,
      fee_points_per_trip: Number(r.fee_points_per_trip),
      driver_commission_pct: Number(r.driver_commission_pct || 0),
      starts_at: new Date(r.starts_at).toISOString(),
      ends_at: r.ends_at ? new Date(r.ends_at).toISOString() : null,
      approval_id: r.approval_id ?? null,
      status: r.status,
      created_by: r.created_by ?? null,
      created_at: new Date(r.created_at || Date.now()).toISOString(),
    };
  }

  private normalizeApprovalRow(r: any): PricingApprovalRecord {
    return {
      id: r.id,
      policy_id: r.policy_id ?? null,
      policy_scope: r.policy_scope,
      service_zone_id: r.service_zone_id ?? null,
      change_type: r.change_type,
      before_snapshot:
        typeof r.before_snapshot === 'string' ? JSON.parse(r.before_snapshot) : (r.before_snapshot ?? null),
      after_snapshot:
        typeof r.after_snapshot === 'string' ? JSON.parse(r.after_snapshot) : r.after_snapshot,
      request_reason: r.request_reason,
      requested_by: r.requested_by,
      requested_role: r.requested_role ?? null,
      reviewed_by: r.reviewed_by ?? null,
      reviewed_role: r.reviewed_role ?? null,
      decision: r.decision,
      review_note: r.review_note ?? null,
      decided_at: r.decided_at ? new Date(r.decided_at).toISOString() : null,
      created_at: new Date(r.created_at || Date.now()).toISOString(),
    };
  }

  private async persistPolicyInsert(p: PricingPolicyRecord): Promise<void> {
    if (!this.dataSource || typeof this.dataSource.query !== 'function') return;
    try {
      await this.dataSource.query(
        `INSERT INTO service_pricing_policies
          (id, policy_scope, service_zone_id, version_no, fee_collection_enabled, fee_points_per_trip,
           point_unit_label, driver_commission_pct, promo_free_enabled, promo_starts_at, promo_ends_at,
           charge_trigger, cancel_refund_rule, effective_from, effective_to, status, change_summary,
           created_by, approved_by, approved_at, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
         ON CONFLICT DO NOTHING`,
        [
          p.id, p.policy_scope, p.service_zone_id, p.version_no, p.fee_collection_enabled,
          p.fee_points_per_trip, p.point_unit_label, p.driver_commission_pct, p.promo_free_enabled,
          p.promo_starts_at, p.promo_ends_at, p.charge_trigger, p.cancel_refund_rule,
          p.effective_from, p.effective_to, p.status, p.change_summary, p.created_by,
          p.approved_by, p.approved_at, p.created_at,
        ],
      );
    } catch (err: any) {
      this.logger.warn(`Failed persisting pricing policy ${p.id} to DB fallback: ${err?.message || err}`);
    }
  }

  private async syncRedisCache(): Promise<void> {
    if (!this.redis) return;
    try {
      const moto = this.resolveEffectiveSync('MOTO_PRICING');
      const taxi = this.resolveEffectiveSync('TAXI_PRICING');
      await this.redis.set('pricing:v1:MOTO_PRICING', JSON.stringify(moto));
      await this.redis.set('pricing:v1:TAXI_PRICING', JSON.stringify(taxi));
    } catch (err: any) {
      this.logger.warn(`Failed syncing pricing cache to Redis: ${err?.message || err}`);
    }
  }

  private mapScope(raw: string): PolicyScope {
    const upper = String(raw || 'MOTO').toUpperCase();
    if (upper === 'PUBLIC' || upper === 'PUBLIC_PRICING' || upper === 'COMMUNITY' || upper === 'COMMUNITY_SHUTTLE') {
      return 'PUBLIC_PRICING';
    }
    if (upper === 'TAXI' || upper === 'TAXI_PRICING' || upper === 'TAXI_LARGE' || upper === 'PUBLIC_TAXI' || upper === 'PRIVATE_CAR_FOR_HIRE') {
      return 'TAXI_PRICING';
    }
    if (upper === 'MOTO' || upper === 'MOTO_PRICING') {
      return 'MOTO_PRICING';
    }
    throw new BadRequestException(`Unsupported pricing scope: ${raw}`);
  }

  private assertEditableScope(raw: string): EditablePolicyScope {
    const scope = this.mapScope(raw);
    if (scope === 'PUBLIC_PRICING') {
      throw new ForbiddenException({
        statusCode: 403,
        errorCode: 'PUBLIC_PRICING_IMMUTABLE',
        message: 'GOZIPP Public ตั้งค่าฟรี 0 บาท/0 แต้มสำหรับประชาชน ไม่สามารถแก้ไขหรือคิดค่าบริการร่วมกับ MOTO/TAXI ได้',
      });
    }
    return scope;
  }

  resolveEffectiveSync(
    serviceType: string,
    opts?: { zoneId?: string | null; at?: Date },
  ): EffectivePricingResolution {
    const scope = this.mapScope(serviceType);
    const at = opts?.at || new Date();
    const atMs = at.getTime();

    if (scope === 'PUBLIC_PRICING') {
      return {
        policyId: null,
        policyScope: 'PUBLIC_PRICING',
        versionNo: 1,
        serviceZoneId: null,
        readOnly: true,
        feeCollectionEnabled: false,
        baseFeePoints: 0,
        effectiveFeePoints: 0,
        pointUnitLabel: 'Points',
        driverCommissionPct: 0,
        promoFreeApplied: false,
        chargeTrigger: 'NEVER_CITIZEN_FREE',
        cancelRefundRule: 'NO_DEDUCTION',
        appliedSchedulePhase: null,
        appliedReason: 'PUBLIC_SPONSORED_FREE',
        effectiveFrom: '2026-01-01T00:00:00.000Z',
        effectiveTo: null,
      };
    }

    const pickPolicy = (zoneFilter: string | null) =>
      this.policies
        .filter((p) => {
          if (p.policy_scope !== scope) return false;
          if ((p.service_zone_id ?? null) !== zoneFilter) return false;
          if (p.status !== 'ACTIVE' && p.status !== 'APPROVED') return false;
          const fromMs = new Date(p.effective_from).getTime();
          const toMs = p.effective_to ? new Date(p.effective_to).getTime() : Infinity;
          return fromMs <= atMs && atMs < toMs;
        })
        .sort((a, b) => b.version_no - a.version_no)[0];

    const matchedPolicy =
      (opts?.zoneId ? pickPolicy(opts.zoneId) : undefined) || pickPolicy(null);

    const activePolicy: PricingPolicyRecord = matchedPolicy || {
      id: scope === 'MOTO_PRICING' ? '10000000-0000-4000-8000-000000000001' : '10000000-0000-4000-8000-000000000002',
      policy_scope: scope,
      service_zone_id: null,
      version_no: 1,
      fee_collection_enabled: true,
      fee_points_per_trip: scope === 'MOTO_PRICING' ? 2 : 5,
      point_unit_label: 'Points',
      driver_commission_pct: 0,
      promo_free_enabled: false,
      promo_starts_at: null,
      promo_ends_at: null,
      charge_trigger: 'ON_DRIVER_ACCEPT',
      cancel_refund_rule: 'REFUND_BEFORE_ARRIVAL',
      effective_from: '2026-01-01T00:00:00.000Z',
      effective_to: null,
      status: 'ACTIVE',
      change_summary: null,
      created_by: null,
      approved_by: null,
      approved_at: null,
      created_at: '2026-01-01T00:00:00.000Z',
    };

    const pickSchedule = (zoneFilter: string | null) =>
      this.schedules
        .filter((s) => {
          if (s.policy_scope !== scope) return false;
          if ((s.service_zone_id ?? null) !== zoneFilter) return false;
          if (s.status !== 'APPROVED' && s.status !== 'ACTIVE') return false;
          const sMs = new Date(s.starts_at).getTime();
          const eMs = s.ends_at ? new Date(s.ends_at).getTime() : Infinity;
          return sMs <= atMs && atMs < eMs;
        })
        .sort((a, b) => a.phase_order - b.phase_order)[0];

    const matchedPhase =
      (opts?.zoneId ? pickSchedule(opts.zoneId) : undefined) || pickSchedule(null);

    let baseFeePoints = activePolicy.fee_points_per_trip;
    let driverCommissionPct = activePolicy.driver_commission_pct;
    let appliedSchedulePhase: string | null = null;

    if (matchedPhase) {
      baseFeePoints = matchedPhase.fee_points_per_trip;
      driverCommissionPct = matchedPhase.driver_commission_pct;
      appliedSchedulePhase = matchedPhase.phase_name;
    }

    let effectiveFeePoints = baseFeePoints;
    let promoFreeApplied = false;
    let appliedReason: EffectivePricingResolution['appliedReason'] = appliedSchedulePhase
      ? 'PHASED_SCHEDULE'
      : 'ACTIVE_POLICY';

    if (!activePolicy.fee_collection_enabled) {
      effectiveFeePoints = 0;
      appliedReason = 'FEE_COLLECTION_DISABLED';
    } else if (activePolicy.promo_free_enabled) {
      const pStart = activePolicy.promo_starts_at ? new Date(activePolicy.promo_starts_at).getTime() : -Infinity;
      const pEnd = activePolicy.promo_ends_at ? new Date(activePolicy.promo_ends_at).getTime() : Infinity;
      if (pStart <= atMs && atMs < pEnd) {
        effectiveFeePoints = 0;
        promoFreeApplied = true;
        appliedReason = 'PROMO_FREE_WINDOW';
      }
    }

    return {
      policyId: activePolicy.id,
      policyScope: scope,
      versionNo: activePolicy.version_no,
      serviceZoneId: activePolicy.service_zone_id,
      readOnly: false,
      feeCollectionEnabled: activePolicy.fee_collection_enabled,
      baseFeePoints,
      effectiveFeePoints,
      pointUnitLabel: activePolicy.point_unit_label || 'Points',
      driverCommissionPct,
      promoFreeApplied,
      chargeTrigger: activePolicy.charge_trigger,
      cancelRefundRule: activePolicy.cancel_refund_rule,
      appliedSchedulePhase,
      appliedReason,
      effectiveFrom: activePolicy.effective_from,
      effectiveTo: activePolicy.effective_to,
    };
  }

  buildTripPricingSnapshot(
    serviceType: string,
    opts?: {
      zoneId?: string | null;
      promoDiscountPoints?: number;
      hasFreeRides?: boolean;
      at?: Date;
    },
  ): TripPricingSnapshot {
    const resolved = this.resolveEffectiveSync(serviceType, { zoneId: opts?.zoneId, at: opts?.at });
    const promoDiscount = Math.max(0, Number(opts?.promoDiscountPoints || 0));
    const netFeePoints = opts?.hasFreeRides
      ? 0
      : Math.max(0, resolved.effectiveFeePoints - promoDiscount);

    return {
      policyId: resolved.policyId,
      policyScope: resolved.policyScope,
      versionNo: resolved.versionNo,
      serviceZoneId: resolved.serviceZoneId,
      feeCollectionEnabled: resolved.feeCollectionEnabled,
      baseFeePoints: resolved.effectiveFeePoints,
      promoFreeApplied: resolved.promoFreeApplied,
      promoCodeDiscountPoints: promoDiscount,
      netFeePoints,
      pointUnit: resolved.pointUnitLabel,
      driverCommissionPct: resolved.driverCommissionPct,
      chargeTrigger: resolved.chargeTrigger,
      cancelRefundRule: resolved.cancelRefundRule,
      appliedSchedulePhase: resolved.appliedSchedulePhase,
      appliedReason: opts?.hasFreeRides ? 'FREE_RIDE_CREDIT' : resolved.appliedReason,
      capturedAt: new Date().toISOString(),
    };
  }

  /**
   * Keeps legacy /admin/config/pricing updates in sync with MOTO_PRICING / TAXI_PRICING global records
   * without erasing custom triggers or TAXI vs MOTO independence.
   */
  syncLegacyDirectUpdate(
    legacy: { motoFeePoints?: number; taxiFeePoints?: number; updatedBy?: string },
    actorId = 'ADMIN',
  ): void {
    const updateGlobal = (scope: EditablePolicyScope, fee: number) => {
      const current = this.policies
        .filter((p) => p.policy_scope === scope && p.service_zone_id === null && p.status === 'ACTIVE')
        .sort((a, b) => b.version_no - a.version_no)[0];
      if (current) {
        current.fee_points_per_trip = Math.max(0, Math.round(fee));
        current.approved_by = actorId;
        current.approved_at = new Date().toISOString();
      }
    };
    if (legacy.motoFeePoints !== undefined) updateGlobal('MOTO_PRICING', legacy.motoFeePoints);
    if (legacy.taxiFeePoints !== undefined) updateGlobal('TAXI_PRICING', legacy.taxiFeePoints);
    void this.syncRedisCache();
  }

  getOverview() {
    const moto = this.resolveEffectiveSync('MOTO_PRICING');
    const taxi = this.resolveEffectiveSync('TAXI_PRICING');
    const pub = this.resolveEffectiveSync('PUBLIC_PRICING');

    const activeGlobalPolicy = (scope: EditablePolicyScope) =>
      this.policies
        .filter((p) => p.policy_scope === scope && p.service_zone_id === null && p.status === 'ACTIVE')
        .sort((a, b) => b.version_no - a.version_no)[0] || null;

    return {
      moto,
      taxi,
      public: {
        ...pub,
        fundingModel: 'ORGANIZATION_SPONSORED_ZERO_THB',
        summary: 'ประชาชนใช้ฟรี 0 บาท / 0 แต้ม (แยกงบจาก MOTO & TAXI เด็ดขาด)',
      },
      activePolicies: {
        moto: activeGlobalPolicy('MOTO_PRICING'),
        taxi: activeGlobalPolicy('TAXI_PRICING'),
      },
      pendingApprovalsCount: this.approvals.filter((a) => a.decision === 'PENDING').length,
      upcomingSchedules: this.schedules.filter((s) => s.status === 'APPROVED' || s.status === 'ACTIVE'),
    };
  }

  listVersions(rawScope: string, zoneId?: string) {
    const scope = this.mapScope(rawScope);
    if (scope === 'PUBLIC_PRICING') {
      return {
        scope,
        readOnly: true,
        policies: [this.resolveEffectiveSync('PUBLIC_PRICING')],
        schedules: [],
      };
    }

    const policies = this.policies
      .filter((p) => p.policy_scope === scope && (zoneId === undefined ? true : (p.service_zone_id ?? null) === (zoneId || null)))
      .sort((a, b) => b.version_no - a.version_no);
    const schedules = this.schedules
      .filter((s) => s.policy_scope === scope && (zoneId === undefined ? true : (s.service_zone_id ?? null) === (zoneId || null)))
      .sort((a, b) => a.phase_order - b.phase_order);

    return { scope, readOnly: false, policies, schedules };
  }

  listApprovals(decision?: string) {
    const filtered = decision
      ? this.approvals.filter((a) => a.decision === decision)
      : [...this.approvals];
    return filtered.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }

  async createDraft(rawScope: string, dto: CreatePricingDraftDto, actor: AdminActor): Promise<PricingPolicyRecord> {
    const scope = this.assertEditableScope(rawScope);
    const zoneId = dto.serviceZoneId?.trim() || null;

    if (dto.promoStartsAt && dto.promoEndsAt && new Date(dto.promoEndsAt) <= new Date(dto.promoStartsAt)) {
      throw new BadRequestException('วันสิ้นสุดโปรโมชั่นต้องอยู่หลังวันเริ่มต้น');
    }
    const effFrom = dto.effectiveFrom ? new Date(dto.effectiveFrom) : new Date();
    if (dto.effectiveTo && new Date(dto.effectiveTo) <= effFrom) {
      throw new BadRequestException('effectiveTo must be after effectiveFrom');
    }
    if (dto.promoFreeEnabled && dto.promoEndsAt && new Date(dto.promoEndsAt) <= effFrom) {
      throw new BadRequestException('วันสิ้นสุดโปรโมชั่นต้องอยู่หลังวันเริ่มมีผลบังคับใช้');
    }

    const maxVer = this.policies
      .filter((p) => p.policy_scope === scope && (p.service_zone_id ?? null) === zoneId)
      .reduce((mx, p) => Math.max(mx, p.version_no), 0);

    const record: PricingPolicyRecord = {
      id: randomUUID(),
      policy_scope: scope,
      service_zone_id: zoneId,
      version_no: maxVer + 1,
      fee_collection_enabled: dto.feeCollectionEnabled,
      fee_points_per_trip: Math.round(dto.feePointsPerTrip),
      point_unit_label: dto.pointUnitLabel?.trim() || 'Points',
      driver_commission_pct: Number((dto.driverCommissionPct ?? 0).toFixed(2)),
      promo_free_enabled: Boolean(dto.promoFreeEnabled),
      promo_starts_at: dto.promoStartsAt ? new Date(dto.promoStartsAt).toISOString() : null,
      promo_ends_at: dto.promoEndsAt ? new Date(dto.promoEndsAt).toISOString() : null,
      charge_trigger: dto.chargeTrigger,
      cancel_refund_rule: dto.cancelRefundRule,
      effective_from: effFrom.toISOString(),
      effective_to: dto.effectiveTo ? new Date(dto.effectiveTo).toISOString() : null,
      status: 'DRAFT',
      change_summary: dto.changeSummary?.trim() || null,
      created_by: actor.id,
      approved_by: null,
      approved_at: null,
      created_at: new Date().toISOString(),
    };

    this.policies.push(record);
    await this.persistPolicyInsert(record);

    await this.auditLogService?.logAdminAction({
      actorId: actor.id,
      actorRole: actor.role,
      action: AdminAction.CONFIG_CHANGED,
      resourceType: 'SERVICE_PRICING_DRAFT',
      resourceId: record.id,
      metadata: { scope, versionNo: record.version_no, zoneId },
    });

    return record;
  }

  async submitDraft(draftId: string, dto: SubmitPricingDraftDto, actor: AdminActor): Promise<PricingApprovalRecord> {
    const draft = this.policies.find((p) => p.id === draftId);
    if (!draft) throw new NotFoundException('Pricing draft not found');
    this.assertEditableScope(draft.policy_scope);
    if (draft.status !== 'DRAFT') {
      throw new ConflictException(`Cannot submit pricing version in status ${draft.status}`);
    }

    const beforeActive =
      this.policies
        .filter(
          (p) =>
            p.policy_scope === draft.policy_scope &&
            (p.service_zone_id ?? null) === (draft.service_zone_id ?? null) &&
            p.status === 'ACTIVE',
        )
        .sort((a, b) => b.version_no - a.version_no)[0] || null;

    draft.status = 'PENDING_APPROVAL';
    const approval: PricingApprovalRecord = {
      id: randomUUID(),
      policy_id: draft.id,
      policy_scope: draft.policy_scope as EditablePolicyScope,
      service_zone_id: draft.service_zone_id,
      change_type: 'POLICY_VERSION',
      before_snapshot: beforeActive ? { ...beforeActive } : null,
      after_snapshot: { ...draft },
      request_reason: dto.requestReason.trim(),
      requested_by: actor.id,
      requested_role: actor.role,
      reviewed_by: null,
      reviewed_role: null,
      decision: 'PENDING',
      review_note: null,
      decided_at: null,
      created_at: new Date().toISOString(),
    };

    this.approvals.push(approval);

    if (this.dataSource && typeof this.dataSource.query === 'function') {
      try {
        await this.dataSource.query(
          `UPDATE service_pricing_policies SET status = 'PENDING_APPROVAL' WHERE id = $1`,
          [draft.id],
        );
        await this.dataSource.query(
          `INSERT INTO service_pricing_approvals
            (id, policy_id, policy_scope, service_zone_id, change_type, before_snapshot, after_snapshot,
             request_reason, requested_by, requested_role, decision, created_at)
           VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9,$10,'PENDING',$11)`,
          [
            approval.id,
            approval.policy_id,
            approval.policy_scope,
            approval.service_zone_id,
            approval.change_type,
            approval.before_snapshot ? JSON.stringify(approval.before_snapshot) : null,
            JSON.stringify(approval.after_snapshot),
            approval.request_reason,
            approval.requested_by,
            approval.requested_role,
            approval.created_at,
          ],
        );
      } catch (err: any) {
        this.logger.warn(`Failed persisting draft approval ${approval.id}: ${err?.message || err}`);
      }
    }

    return approval;
  }

  async submitPhasedSchedule(
    rawScope: string,
    dto: CreatePhasedScheduleDto,
    actor: AdminActor,
  ): Promise<{ approval: PricingApprovalRecord; phases: PricingScheduleRecord[] }> {
    const scope = this.assertEditableScope(rawScope);
    const zoneId = dto.serviceZoneId?.trim() || null;
    if (!dto.phases || dto.phases.length === 0) {
      throw new BadRequestException('At least one schedule phase is required');
    }

    const sorted = [...dto.phases].sort((a, b) => a.phaseOrder - b.phaseOrder);
    for (let i = 0; i < sorted.length; i++) {
      const cur = sorted[i];
      const curStart = new Date(cur.startsAt).getTime();
      const curEnd = cur.endsAt ? new Date(cur.endsAt).getTime() : null;
      if (Number.isNaN(curStart) || (curEnd !== null && curEnd <= curStart)) {
        throw new BadRequestException(`Phase "${cur.phaseName}" has invalid start/end dates`);
      }
      if (i < sorted.length - 1) {
        if (curEnd === null) {
          throw new BadRequestException('Only the final phase may have an open-ended end date');
        }
        const nextStart = new Date(sorted[i + 1].startsAt).getTime();
        if (nextStart < curEnd) {
          throw new BadRequestException(`Phase "${sorted[i + 1].phaseName}" overlaps previous phase`);
        }
      }
    }

    const approvalId = randomUUID();
    const nowIso = new Date().toISOString();
    const phaseRecords: PricingScheduleRecord[] = sorted.map((p) => ({
      id: randomUUID(),
      policy_scope: scope,
      service_zone_id: zoneId,
      phase_order: p.phaseOrder,
      phase_name: p.phaseName.trim(),
      fee_points_per_trip: Math.round(p.feePointsPerTrip),
      driver_commission_pct: Number((p.driverCommissionPct ?? 0).toFixed(2)),
      starts_at: new Date(p.startsAt).toISOString(),
      ends_at: p.endsAt ? new Date(p.endsAt).toISOString() : null,
      approval_id: approvalId,
      status: 'PENDING_APPROVAL',
      created_by: actor.id,
      created_at: nowIso,
    }));

    const priorSchedules = this.schedules.filter(
      (s) => s.policy_scope === scope && (s.service_zone_id ?? null) === zoneId && (s.status === 'ACTIVE' || s.status === 'APPROVED'),
    );

    const approval: PricingApprovalRecord = {
      id: approvalId,
      policy_id: null,
      policy_scope: scope,
      service_zone_id: zoneId,
      change_type: 'PHASED_SCHEDULE',
      before_snapshot: { schedules: priorSchedules },
      after_snapshot: { schedules: phaseRecords },
      request_reason: dto.requestReason.trim(),
      requested_by: actor.id,
      requested_role: actor.role,
      reviewed_by: null,
      reviewed_role: null,
      decision: 'PENDING',
      review_note: null,
      decided_at: null,
      created_at: nowIso,
    };

    this.schedules.push(...phaseRecords);
    this.approvals.push(approval);

    if (this.dataSource && typeof this.dataSource.query === 'function') {
      try {
        for (const ph of phaseRecords) {
          await this.dataSource.query(
            `INSERT INTO service_pricing_schedules
              (id, policy_scope, service_zone_id, phase_order, phase_name, fee_points_per_trip,
               driver_commission_pct, starts_at, ends_at, approval_id, status, created_by, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'PENDING_APPROVAL',$11,$12)`,
            [
              ph.id, ph.policy_scope, ph.service_zone_id, ph.phase_order, ph.phase_name,
              ph.fee_points_per_trip, ph.driver_commission_pct, ph.starts_at, ph.ends_at,
              ph.approval_id, ph.created_by, ph.created_at,
            ],
          );
        }
        await this.dataSource.query(
          `INSERT INTO service_pricing_approvals
            (id, policy_id, policy_scope, service_zone_id, change_type, before_snapshot, after_snapshot,
             request_reason, requested_by, requested_role, decision, created_at)
           VALUES ($1,NULL,$2,$3,'PHASED_SCHEDULE',$4::jsonb,$5::jsonb,$6,$7,$8,'PENDING',$9)`,
          [
            approval.id,
            approval.policy_scope,
            approval.service_zone_id,
            JSON.stringify(approval.before_snapshot),
            JSON.stringify(approval.after_snapshot),
            approval.request_reason,
            approval.requested_by,
            approval.requested_role,
            approval.created_at,
          ],
        );
      } catch (err: any) {
        this.logger.warn(`Failed persisting phased schedule approval ${approval.id}: ${err?.message || err}`);
      }
    }

    return { approval, phases: phaseRecords };
  }

  async decideApproval(
    approvalId: string,
    dto: DecidePricingApprovalDto,
    actor: AdminActor,
  ): Promise<PricingApprovalRecord> {
    if (!['SUPER_ADMIN', 'ADMIN'].includes(actor.role)) {
      throw new ForbiddenException('ไม่มีสิทธิ์อนุมัติการเปลี่ยนแปลงนโยบายราคา');
    }

    const approval = this.approvals.find((a) => a.id === approvalId);
    if (!approval) throw new NotFoundException('Pricing approval request not found');
    if (approval.decision !== 'PENDING') {
      throw new ConflictException(`Approval already decided (${approval.decision})`);
    }

    const beforeFeeEnabled = Boolean(approval.before_snapshot?.fee_collection_enabled);
    const afterFeeEnabled = Boolean(approval.after_snapshot?.fee_collection_enabled);
    const afterCommission = Number(approval.after_snapshot?.driver_commission_pct || 0);
    const scheduleHasCommission = Array.isArray(approval.after_snapshot?.schedules)
      ? approval.after_snapshot.schedules.some((s: any) => Number(s.driver_commission_pct || 0) > 0)
      : false;

    if (
      dto.decision === 'APPROVED' &&
      (((!beforeFeeEnabled && afterFeeEnabled) || afterCommission > 0 || scheduleHasCommission) &&
        actor.role !== 'SUPER_ADMIN')
    ) {
      throw new ForbiddenException('การเปิดเก็บค่าบริการจริงหรือการกำหนดค่าคอมมิชชันต้องอนุมัติโดย SUPER_ADMIN เท่านั้น');
    }

    if (approval.requested_by === actor.id && actor.role !== 'SUPER_ADMIN') {
      throw new ForbiddenException('ผู้อนุมัติต้องเป็นคนละบัญชีกับผู้ส่งคำขอ (Maker-Checker)');
    }
    if (approval.requested_by === actor.id && dto.reviewNote.trim().length < 5) {
      throw new BadRequestException('SUPER_ADMIN ต้องระบุหมายเหตุยืนยันอย่างน้อย 5 ตัวอักษรเมื่ออนุมัติคำขอของตนเอง');
    }

    const now = new Date();
    const nowIso = now.toISOString();
    approval.decision = dto.decision;
    approval.reviewed_by = actor.id;
    approval.reviewed_role = actor.role;
    approval.review_note = dto.reviewNote.trim();
    approval.decided_at = nowIso;

    if (approval.change_type === 'POLICY_VERSION' && approval.policy_id) {
      const targetPolicy = this.policies.find((p) => p.id === approval.policy_id);
      if (targetPolicy) {
        if (dto.decision === 'APPROVED') {
          const effMs = new Date(targetPolicy.effective_from).getTime();
          if (effMs <= now.getTime()) {
            for (const p of this.policies) {
              if (
                p.id !== targetPolicy.id &&
                p.policy_scope === targetPolicy.policy_scope &&
                (p.service_zone_id ?? null) === (targetPolicy.service_zone_id ?? null) &&
                p.status === 'ACTIVE'
              ) {
                p.status = 'SUPERSEDED';
                p.effective_to = p.effective_to || nowIso;
              }
            }
            targetPolicy.status = 'ACTIVE';
          } else {
            targetPolicy.status = 'APPROVED';
          }
          targetPolicy.approved_by = actor.id;
          targetPolicy.approved_at = nowIso;
        } else {
          targetPolicy.status = 'REJECTED';
        }
      }
    } else if (approval.change_type === 'PHASED_SCHEDULE') {
      const linkedPhases = this.schedules.filter((s) => s.approval_id === approval.id);
      if (dto.decision === 'APPROVED') {
        for (const s of this.schedules) {
          if (
            s.approval_id !== approval.id &&
            s.policy_scope === approval.policy_scope &&
            (s.service_zone_id ?? null) === (approval.service_zone_id ?? null) &&
            (s.status === 'ACTIVE' || s.status === 'APPROVED')
          ) {
            s.status = 'SUPERSEDED';
          }
        }
        for (const ph of linkedPhases) {
          const sMs = new Date(ph.starts_at).getTime();
          const eMs = ph.ends_at ? new Date(ph.ends_at).getTime() : Infinity;
          ph.status = sMs <= now.getTime() && now.getTime() < eMs ? 'ACTIVE' : 'APPROVED';
        }
      } else {
        for (const ph of linkedPhases) ph.status = 'REJECTED';
      }
    }

    if (this.dataSource && typeof this.dataSource.transaction === 'function') {
      await this.dataSource.transaction(async (mgr) => {
        const locked = await mgr.query(
          `SELECT decision FROM service_pricing_approvals WHERE id = $1 FOR UPDATE`,
          [approval.id],
        );
        if (locked?.[0] && locked[0].decision !== 'PENDING') {
          throw new ConflictException(`Approval already decided (${locked[0].decision})`);
        }
        await mgr.query(
          `UPDATE service_pricing_approvals
           SET decision = $2, reviewed_by = $3, reviewed_role = $4, review_note = $5, decided_at = $6
           WHERE id = $1`,
          [approval.id, approval.decision, actor.id, actor.role, approval.review_note, nowIso],
        );
        if (approval.change_type === 'POLICY_VERSION' && approval.policy_id) {
          const targetPolicy = this.policies.find((p) => p.id === approval.policy_id);
          if (targetPolicy?.status === 'ACTIVE') {
            await mgr.query(
              `UPDATE service_pricing_policies
               SET status = 'SUPERSEDED', effective_to = COALESCE(effective_to, $4)
               WHERE policy_scope = $1 AND COALESCE(service_zone_id, '__GLOBAL__') = COALESCE($2, '__GLOBAL__')
                 AND id <> $3 AND status = 'ACTIVE'`,
              [targetPolicy.policy_scope, targetPolicy.service_zone_id, targetPolicy.id, nowIso],
            );
          }
          if (targetPolicy) {
            await mgr.query(
              `UPDATE service_pricing_policies
               SET status = $2, approved_by = $3, approved_at = $4
               WHERE id = $1`,
              [targetPolicy.id, targetPolicy.status, targetPolicy.approved_by, targetPolicy.approved_at],
            );
          }
        } else if (approval.change_type === 'PHASED_SCHEDULE') {
          if (dto.decision === 'APPROVED') {
            await mgr.query(
              `UPDATE service_pricing_schedules
               SET status = 'SUPERSEDED'
               WHERE policy_scope = $1 AND COALESCE(service_zone_id, '__GLOBAL__') = COALESCE($2, '__GLOBAL__')
                 AND approval_id <> $3 AND status IN ('ACTIVE', 'APPROVED')`,
              [approval.policy_scope, approval.service_zone_id, approval.id],
            );
          }
          await mgr.query(
            `UPDATE service_pricing_schedules SET status = $2 WHERE approval_id = $1`,
            [approval.id, dto.decision === 'APPROVED' ? 'APPROVED' : 'REJECTED'],
          );
        }
      });
    } else if (this.dataSource && typeof this.dataSource.query === 'function') {
      try {
        await this.dataSource.query(
          `UPDATE service_pricing_approvals
           SET decision = $2, reviewed_by = $3, reviewed_role = $4, review_note = $5, decided_at = $6
           WHERE id = $1`,
          [approval.id, approval.decision, actor.id, actor.role, approval.review_note, nowIso],
        );
        if (approval.change_type === 'POLICY_VERSION' && approval.policy_id) {
          const targetPolicy = this.policies.find((p) => p.id === approval.policy_id);
          if (targetPolicy?.status === 'ACTIVE') {
            await this.dataSource.query(
              `UPDATE service_pricing_policies
               SET status = 'SUPERSEDED', effective_to = COALESCE(effective_to, $4)
               WHERE policy_scope = $1 AND COALESCE(service_zone_id, '__GLOBAL__') = COALESCE($2, '__GLOBAL__')
                 AND id <> $3 AND status = 'ACTIVE'`,
              [targetPolicy.policy_scope, targetPolicy.service_zone_id, targetPolicy.id, nowIso],
            );
          }
          if (targetPolicy) {
            await this.dataSource.query(
              `UPDATE service_pricing_policies
               SET status = $2, approved_by = $3, approved_at = $4
               WHERE id = $1`,
              [targetPolicy.id, targetPolicy.status, targetPolicy.approved_by, targetPolicy.approved_at],
            );
          }
        } else if (approval.change_type === 'PHASED_SCHEDULE') {
          if (dto.decision === 'APPROVED') {
            await this.dataSource.query(
              `UPDATE service_pricing_schedules
               SET status = 'SUPERSEDED'
               WHERE policy_scope = $1 AND COALESCE(service_zone_id, '__GLOBAL__') = COALESCE($2, '__GLOBAL__')
                 AND approval_id <> $3 AND status IN ('ACTIVE', 'APPROVED')`,
              [approval.policy_scope, approval.service_zone_id, approval.id],
            );
          }
          await this.dataSource.query(
            `UPDATE service_pricing_schedules SET status = $2 WHERE approval_id = $1`,
            [approval.id, dto.decision === 'APPROVED' ? 'APPROVED' : 'REJECTED'],
          );
        }
      } catch (err: any) {
        this.logger.warn(`Failed persisting approval decision ${approval.id} via DB fallback: ${err?.message || err}`);
      }
    }

    await this.syncRedisCache();

    await this.auditLogService?.logAdminAction({
      actorId: actor.id,
      actorRole: actor.role,
      action: AdminAction.CONFIG_CHANGED,
      resourceType: 'SERVICE_PRICING_APPROVAL',
      resourceId: approval.id,
      metadata: {
        decision: dto.decision,
        policyScope: approval.policy_scope,
        changeType: approval.change_type,
        beforeSnapshot: approval.before_snapshot,
        afterSnapshot: approval.after_snapshot,
        reviewNote: approval.review_note,
      },
    });

    return approval;
  }

  simulate(dto: SimulatePricingDto): TripPricingSnapshot {
    const at = dto.at ? new Date(dto.at) : undefined;
    return this.buildTripPricingSnapshot(dto.serviceType, {
      zoneId: dto.serviceZoneId || null,
      promoDiscountPoints: dto.promoDiscountPoints || 0,
      at,
    });
  }
}
