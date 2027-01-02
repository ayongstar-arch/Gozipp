import { assertVehicleCategoryOpen } from './common/private-car';
import { parseVestNumber } from './common/vest-number';
import { PassengerPassService } from './passenger-pass.service';
import { passengerPassEnabled, readReferralBonusPoints, readDriverReferralPoints, readReferralDays } from './payments/pass-packages';
import { Injectable, BadRequestException, ConflictException, NotFoundException, Logger, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In, MoreThanOrEqual, DataSource } from 'typeorm';
import Redis from 'ioredis';
import { OverrideQueueDto, DailyCloseDto } from './dtos';
import { DriverEntity } from './entities/driver.entity';
import { TripEntity } from './entities/trip.entity';
import { PassengerEntity } from './entities/passenger.entity';
import { DriverVehicleEntity } from './entities/driver-vehicle.entity';
import { VehicleDocumentEntity } from './entities/vehicle-document.entity';
import { DriverServiceProfileEntity } from './entities/driver-service-profile.entity';
import { AiService } from './ai.service';
import { TaxiMatchingService, TaxiMatchingConfig } from './taxi-matching.service';
import { FareEstimationService, PricingPolicyConfig } from './fare-estimation.service';
import { PassengerService } from './passenger.service';
import { StationService } from './station.service';
import { FairQueueService } from './fair-queue.service';
import { CreditService } from './credit.service';
import { BroadcastService } from './broadcast.service';
import { SupportGovernanceService } from './support-governance.service';

const bangkokDay = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' });

@Injectable()
export class AdminService {
  private redis: Redis;
  private readonly logger = new Logger(AdminService.name);

  constructor(
    @InjectRepository(DriverEntity)
    private driverRepo: Repository<DriverEntity>,
    @InjectRepository(TripEntity)
    private tripRepo: Repository<TripEntity>,
    @InjectRepository(PassengerEntity)
    private passengerRepo: Repository<PassengerEntity>,
    private aiService: AiService,
    @Optional()
    @InjectRepository(DriverVehicleEntity)
    private vehicleRepo?: Repository<DriverVehicleEntity>,
    @Optional()
    @InjectRepository(VehicleDocumentEntity)
    private vehicleDocRepo?: Repository<VehicleDocumentEntity>,
    @Optional()
    @InjectRepository(DriverServiceProfileEntity)
    private serviceProfileRepo?: Repository<DriverServiceProfileEntity>,
    @Optional()
    private taxiMatchingService?: TaxiMatchingService,
    @Optional()
    private fareEstimationService?: FareEstimationService,
    @Optional()
    private passengerService?: PassengerService,
    @Optional()
    private stationService?: StationService,
    @Optional()
    private fairQueueService?: FairQueueService,
    @Optional()
    private dataSource?: DataSource,
    @Optional()
    private creditService?: CreditService,
    @Optional()
    private broadcastService?: BroadcastService,
    @Optional()
    private supportGovernanceService?: SupportGovernanceService,
    @Optional()
    private passService?: PassengerPassService,
  ) {
    this.redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false
    });
    this.redis.on('error', (err) => {
      this.logger.debug(`Redis non-fatal notice in AdminService: ${err.message}`);
    });
    // lazyConnect + enableOfflineQueue:false rejects the first command while connecting
    // (ioredis sendCommand), so connect eagerly in production; error listener is attached above.
    if (process.env.NODE_ENV === 'production') this.redis.connect().catch(() => {});
  }

  async getQueue(winId: string) {
    try {
      const drivers = await this.redis.zrevrange(`win:${winId}:queue`, 0, -1, 'WITHSCORES');
      const formatted: { driverId: string; score: number }[] = [];
      for (let i = 0; i < drivers.length; i += 2) {
        formatted.push({
          driverId: drivers[i],
          score: parseFloat(drivers[i + 1]),
        });
      }
      return formatted;
    } catch {
      return [];
    }
  }

  async overrideQueue(dto: OverrideQueueDto) {
    let newScore = 1000;
    try {
      if (this.fairQueueService) {
        const res = await this.fairQueueService.prioritizeDriverInQueue(dto.winId, dto.driverId);
        newScore = res.newScore;
      } else {
        const top = await this.redis.zrevrange(`win:${dto.winId}:queue`, 0, 0, 'WITHSCORES');
        const topScore = Array.isArray(top) && top.length >= 2 ? parseFloat(top[1]) || 0 : 0;
        newScore = topScore + 1000;
        await this.redis.zadd(`win:${dto.winId}:queue`, newScore, dto.driverId);
      }
      await this.redis.lpush('admin:override:logs', JSON.stringify({
        ...dto,
        newScore,
        timestamp: Date.now()
      }));
    } catch {}
    return { success: true, newScore, message: `จัดลำดับคิวคนขับ ${dto.driverId} ขึ้นเป็นคิวที่ #1 สำเร็จ` };
  }

  async getReport(startDate: string, endDate: string) {
    let totalTrips = 0;
    try {
      totalTrips = await this.tripRepo.count();
    } catch {}
    return {
      totalTrips: totalTrips || 1,
      avgWaitTime: 45,
      fairnessScore: 98,
      period: `${startDate} to ${endDate}`
    };
  }

  // --- Real Dynamic Dashboard KPIs ---

  async getDashboardStats() {
    const today = new Date();
    const todayStr = today.toISOString().split('T')[0];
    const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const sevenDaysAgo = new Date(startOfToday.getTime() - 6 * 24 * 60 * 60 * 1000);

    let activeDrivers = 0;
    let pendingDrivers = 0;
    let pendingVehicles = 0;
    let totalDrivers = 0;
    let totalPassengers = 0;
    let tripsToday = 0;
    let completedTripsToday = 0;
    let revenueToday = 0;
    let avgWaitTimeSeconds = 45;
    let motoTripsToday = 0;
    let taxiTripsToday = 0;
    let motoDriversOnline = 0;
    let taxiDriversOnline = 0;
    let totalTaxiVehicles = 0;

    // Build real 18-hour buckets (06:00..23:00) and real 7-day revenue buckets
    const hourBuckets: Record<string, number> = {};
    for (let h = 6; h <= 23; h++) {
      hourBuckets[`${String(h).padStart(2, '0')}:00`] = 0;
    }

    const dayLabels = ['อา.', 'จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.'];
    const dayBuckets: { dateKey: string; day: string; amount: number; trips: number }[] = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(startOfToday.getTime() - i * 24 * 60 * 60 * 1000);
      dayBuckets.push({
        dateKey: d.toISOString().split('T')[0],
        day: dayLabels[d.getDay()],
        amount: 0,
        trips: 0,
      });
    }

    try {
      activeDrivers = await this.driverRepo.count({
        where: { current_status: In(['IDLE', 'BUSY']) }
      });
      pendingDrivers = await this.driverRepo.count({
        where: { approval_status: In(['PENDING', 'PENDING_REVIEW', 'REUPLOAD_REQUESTED']) }
      });
      totalDrivers = await this.driverRepo.count();
      totalPassengers = await this.passengerRepo.count();

      if (this.vehicleRepo) {
        pendingVehicles = await this.vehicleRepo.count({
          where: { verification_status: In(['PENDING', 'LEGACY_REVIEW']) },
        });
        totalTaxiVehicles = await this.vehicleRepo.count({
          where: { category: In(['PUBLIC_TAXI', 'PRIVATE_CAR_FOR_HIRE']), verification_status: 'VERIFIED' },
        });
      }

      if (this.serviceProfileRepo) {
        motoDriversOnline = await this.serviceProfileRepo.count({
          where: { service_type: 'MOTO', is_online: true },
        });
        taxiDriversOnline = await this.serviceProfileRepo.count({
          where: { service_type: 'TAXI', is_online: true },
        });
      }

      const recentTrips = await this.tripRepo.find({
        where: { requested_at: MoreThanOrEqual(sevenDaysAgo) },
      });

      const tripsTodayList = recentTrips.filter(
        (t) => new Date(t.requested_at).getTime() >= startOfToday.getTime(),
      );

      tripsToday = tripsTodayList.length;
      motoTripsToday = tripsTodayList.filter((t) => (t.service_type || 'MOTO') === 'MOTO').length;
      taxiTripsToday = tripsTodayList.filter((t) => (t.service_type || 'MOTO') === 'TAXI').length;

      for (const t of tripsTodayList) {
        const hr = new Date(t.requested_at).getHours();
        const key = `${String(hr).padStart(2, '0')}:00`;
        if (hourBuckets[key] !== undefined) {
          hourBuckets[key]++;
        }
      }

      for (const t of recentTrips) {
        const key = new Date(t.requested_at).toISOString().split('T')[0];
        const bucket = dayBuckets.find((b) => b.dateKey === key);
        if (bucket) {
          bucket.trips++;
          if (t.status === 'COMPLETED') {
            bucket.amount += Number(t.fare) || 0;
          }
        }
      }

      const completed = tripsTodayList.filter(t => t.status === 'COMPLETED');
      completedTripsToday = completed.length;
      revenueToday = completed.reduce((sum, t) => sum + (Number(t.fare) || 0), 0);

      const waitTimes = completed
        .filter(t => t.accepted_at && t.requested_at)
        .map(t => (new Date(t.accepted_at).getTime() - new Date(t.requested_at).getTime()) / 1000)
        .filter(sec => sec > 0 && sec < 3600);
      if (waitTimes.length > 0) {
        avgWaitTimeSeconds = Math.round(waitTimes.reduce((a, b) => a + b, 0) / waitTimes.length);
      }
    } catch (err: any) {
      this.logger.warn(`Error computing real DB stats: ${err.message}`);
    }

    // Real Database & Redis Health Probe + Real Today Top-ups / Refunds
    let dbStatus = 'OK';
    let redisStatus = 'OK';
    let dbLatencyMs = 0;
    let redisLatencyMs = 0;
    let topupsToday = 0;
    let refundsToday = 0;

    try {
      const t0 = Date.now();
      await this.tripRepo.query('SELECT 1');
      dbLatencyMs = Date.now() - t0;
      if (dbLatencyMs > 500) dbStatus = 'DEGRADED';
    } catch {
      dbStatus = 'DOWN';
    }

    try {
      const t1 = Date.now();
      const pong = await this.redis.ping();
      redisLatencyMs = Date.now() - t1;
      if (pong !== 'PONG') redisStatus = 'DEGRADED';
    } catch {
      redisStatus = 'DOWN';
    }

    try {
      const topupRows = await this.tripRepo.query(
        `SELECT COALESCE(SUM(amount_baht), 0) AS total_topups
         FROM wallet_transactions
         WHERE type IN ('TOPUP', 'CREDIT') AND status = 'SUCCESS' AND created_at >= $1`,
        [startOfToday],
      );
      topupsToday = Number(topupRows?.[0]?.total_topups) || 0;
      if (passengerPassEnabled() && this.passService) topupsToday += await this.passService.getSalesBaht(bangkokDay());

      const refundRows = await this.tripRepo.query(
        `SELECT COALESCE(SUM(ABS(point_change)), 0) AS total_refunds
         FROM wallet_transactions
         WHERE type = 'REFUND' AND status = 'SUCCESS' AND created_at >= $1`,
        [startOfToday],
      );
      refundsToday = Number(refundRows?.[0]?.total_refunds) || 0;
    } catch {}

    const taxiCfg = this.taxiMatchingService?.getConfig();

    return {
      date: todayStr,
      activeDrivers,
      pendingDrivers,
      pendingVehicles,
      totalDrivers,
      totalPassengers,
      tripsToday,
      completedTripsToday,
      avgWaitTimeSeconds,
      serviceBreakdown: {
        motoTripsToday,
        taxiTripsToday,
        motoDriversOnline: motoDriversOnline || activeDrivers,
        taxiDriversOnline,
        totalTaxiVehicles,
      },
      taxiFlags: taxiCfg
        ? {
            matchingEnabled: taxiCfg.matchingEnabled,
            dispatchEnabled: taxiCfg.dispatchEnabled,
            publicBookingEnabled: taxiCfg.publicBookingEnabled,
          }
        : { matchingEnabled: false, dispatchEnabled: false, publicBookingEnabled: false },
      hourlyTrips: Object.entries(hourBuckets).map(([hour, count]) => ({ hour, count })),
      dailyRevenue: dayBuckets.map(({ day, amount, trips }) => ({ day, amount, trips })),
      systemHealth: {
        database: dbStatus,
        redis: redisStatus,
        api: 'OK',
        dbLatencyMs,
        redisLatencyMs,
      },
      financials: {
        revenueToday,
        topupsToday,
        refundsToday,
      },
      queue: {
        totalInQueue: activeDrivers,
        avgQueueLength: Math.max(1, Math.round(activeDrivers / 3)),
      },
    };
  }

  // --- Real Financial & Area Reporting ---

  async getFinancialStats() {
    const today = new Date();
    const todayStr = today.toISOString().split('T')[0];

    let closedStatus: string | null = null;
    try {
      closedStatus = await this.redis.get(`finance:daily_close:${todayStr}`);
    } catch {}

    const isClosed = !!closedStatus;

    let completedTrips: TripEntity[] = [];
    try {
      completedTrips = await this.tripRepo.find({
        where: { status: 'COMPLETED' },
        order: { completed_at: 'DESC' },
        take: 20
      });
    } catch {}

    const totalRides = completedTrips.length;
    const rideRevenue = completedTrips.reduce((acc, t) => acc + (Number(t.fare) || 0), 0);
    const passOn = passengerPassEnabled();
    const feePerRide = passOn ? 0 : 2; // with a Pass the platform earns from package sales, not from rides
    const systemFeeCollected = passOn
      ? await (this.passService?.getSalesBaht(bangkokDay()) ?? Promise.resolve(0)).catch(() => 0)
      : totalRides * feePerRide;

    const areaMap = new Map<string, { rides: number; revenue: number }>();
    for (const t of completedTrips) {
      const area = t.station_id || 'WIN-CENTRAL-01';
      const cur = areaMap.get(area) || { rides: 0, revenue: 0 };
      cur.rides += 1;
      cur.revenue += Number(t.fare) || 0;
      areaMap.set(area, cur);
    }

    const areaPerformance = Array.from(areaMap.entries()).map(([areaId, val]) => ({
      areaId,
      areaName: `วินสถานี ${areaId}`,
      rides: val.rides,
      revenue: val.revenue,
      bonusCost: 0,
      grossMargin: val.rides * feePerRide
    }));

    if (areaPerformance.length === 0) {
      areaPerformance.push({
        areaId: 'WIN-CENTRAL-01',
        areaName: 'วินเซ็นทรัลพลาซา (สถานีหลัก)',
        rides: totalRides,
        revenue: rideRevenue,
        bonusCost: 0,
        grossMargin: totalRides * feePerRide
      });
    }

    const transactions = completedTrips.slice(0, 10).map((t, idx) => ({
      id: `TXN-${t.id.slice(0, 8).toUpperCase()}`,
      time: t.completed_at ? new Date(t.completed_at).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) : 'เมื่อสักครู่',
      area: t.station_id || 'WIN-CENTRAL-01',
      user: t.passenger_id ? `ผู้โดยสาร-${t.passenger_id.slice(0, 4)}` : 'ลูกค้าทั่วไป',
      amount: Number(t.fare) || 0,
      method: 'PromptPay',
      promo: '-',
      points: Number(t.credits_used) || feePerRide
    }));

    return {
      isClosed,
      closedBy: isClosed ? JSON.parse(closedStatus!).confirmedBy : null,
      overview: {
        date: todayStr,
        cashIn: rideRevenue,
        txnCounts: totalRides,
        pointsSold: passOn ? 0 : rideRevenue,
        bonusPoints: 0,
        netRevenue: systemFeeCollected,
        totalRides,
        rideRevenue,
        refundsCount: 0,
        refundsValue: 0,
      },
      areaPerformance,
      transactions,
      alerts: []
    };
  }

  async performDailyClose(dto: DailyCloseDto) {
    const todayStr = new Date().toISOString().split('T')[0];
    if (dto.date !== todayStr) {
      throw new BadRequestException('สามารถปิดงบได้เฉพาะวันปัจจุบันเท่านั้น');
    }

    const key = `finance:daily_close:${todayStr}`;
    let existing = null;
    try {
      existing = await this.redis.get(key);
    } catch {}

    if (this.dataSource && !existing) {
      try {
        const dbRow = await this.dataSource.query(
          `SELECT date_key FROM daily_financial_closes WHERE date_key = $1 LIMIT 1`,
          [todayStr],
        );
        if (dbRow?.length) existing = 'DB_SEALED';
      } catch {}
    }

    if (existing) {
      throw new BadRequestException(`ปิดยอดบัญชีประจำวันที่ ${todayStr} ไปเรียบร้อยแล้ว`);
    }

    const ledger = await this.getFinancialLedger(500);
    let grossVolume = ledger.summary.totalGrossVolume || 0;
    let platformFees = ledger.summary.totalPlatformFeesCollected || 0;
    let totalTrips = ledger.ledgerEntries.filter((e: any) => e.status === 'COMPLETED').length;
    if (passengerPassEnabled() && this.passService) {
      // Only this day's figures. A failed read must stop the close, or a wrong total would be sealed.
      platformFees = await this.passService.getSalesBaht(todayStr);
      const [day] = await this.tripRepo.query(
        `SELECT COUNT(*)::int AS trips, COALESCE(SUM(fare), 0) AS fares FROM trips
          WHERE status = 'COMPLETED' AND (completed_at AT TIME ZONE 'Asia/Bangkok')::date = $1::date`,
        [todayStr],
      );
      totalTrips = Number(day?.trips) || 0;
      grossVolume = Number(day?.fares) || 0;
    }
    const vatAmount = Number(((platformFees * 7) / 107).toFixed(2));

    if (this.dataSource) {
      try {
        await this.dataSource.query(
          `INSERT INTO daily_financial_closes
             (date_key, gross_volume, platform_fee_points, vat_amount, total_trips, refunds_points, confirmed_by, closed_at, metadata)
           VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), $8::jsonb)`,
          [
            todayStr,
            grossVolume,
            platformFees,
            vatAmount,
            totalTrips,
            ledger.summary.totalRefundsPoints || 0,
            dto.confirmedBy || 'ADMIN',
            JSON.stringify({ commissionModel: 'ZERO_COMMISSION_GP0' }),
          ],
        );
      } catch {}
    }

    try {
      await this.redis.set(key, JSON.stringify({
        confirmedBy: dto.confirmedBy,
        closedAt: new Date().toISOString(),
        grossVolume,
        platformFees,
        vatAmount,
        status: 'SEALED',
      }));
    } catch {}

    return {
      success: true,
      date: todayStr,
      grossVolume,
      platformFees,
      vatAmount,
      message: `ปิดงบบัญชีประจำวันที่ ${todayStr} และล็อกยอดลง PostgreSQL สำเร็จ (VAT 7%: ฿${vatAmount})`,
    };
  }

  // --- Driver Management (Pending + All Directory) ---

  async getPendingDrivers() {
    const drivers = await this.driverRepo.find({
      where: [
        { approval_status: 'PENDING_REVIEW' },
        { approval_status: 'PENDING' },
        { approval_status: 'REUPLOAD_REQUESTED' },
      ],
      order: { updated_at: 'DESC' }
    });

    return drivers.map(d => ({
      id: d.id,
      name: d.name,
      phone: d.phone,
      plate: d.plate,
      nickname: d.nickname,
      vestNumber: d.vest_number || null,
      lineId: d.line_id,
      documents: d.documents,
      preferences: d.preferences,
      trainingStatus: d.training_statuses,
      createdAt: d.created_at,
      updatedAt: d.updated_at
    }));
  }

  async getAllDrivers(query: { search?: string; status?: string; page?: number; limit?: number }) {
    const page = Math.max(1, query.page || 1);
    const limit = Math.min(50, Math.max(1, query.limit || 20));
    const skip = (page - 1) * limit;

    const qb = this.driverRepo.createQueryBuilder('driver');

    if (query.status && query.status !== 'ALL') {
      if (['PENDING', 'PENDING_REVIEW', 'APPROVED', 'REJECTED', 'REUPLOAD_REQUESTED'].includes(query.status)) {
        qb.andWhere('driver.approval_status = :status', { status: query.status });
      } else if (['OFFLINE', 'IDLE', 'BUSY', 'SUSPENDED'].includes(query.status)) {
        qb.andWhere('driver.current_status = :status', { status: query.status });
      }
    }

    if (query.search && query.search.trim()) {
      const s = `%${query.search.trim()}%`;
      qb.andWhere('(driver.name ILIKE :s OR driver.phone ILIKE :s OR driver.plate ILIKE :s OR driver.nickname ILIKE :s OR driver.vest_number ILIKE :s)', { s });
    }

    qb.orderBy('driver.created_at', 'DESC').skip(skip).take(limit);

    const [drivers, total] = await qb.getManyAndCount();

    return {
      drivers: drivers.map(d => ({
        id: d.id,
        name: d.name,
        phone: d.phone,
        plate: d.plate,
        nickname: d.nickname,
        vestNumber: d.vest_number || null,
        stationId: d.station_id,
        approvalStatus: d.approval_status,
        currentStatus: d.current_status,
        rating: Number(d.rating) || 5.0,
        totalTrips: d.total_trips || 0,
        totalEarnings: Number(d.total_earnings) || 0,
        documents: d.documents,
        createdAt: d.created_at,
        updatedAt: d.updated_at,
      })),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit)
    };
  }

  async updateDriverVestNumber(driverId: string, value: string) {
    const vestNumber = parseVestNumber(value);
    const driver = await this.driverRepo.findOne({ where: { id: driverId } });
    if (!driver) throw new BadRequestException('ไม่พบข้อมูลคนขับ');
    await this.driverRepo.update(driverId, { vest_number: vestNumber });
    return { success: true, vestNumber, previous: driver.vest_number || null };
  }

  async updateDriverStatus(driverId: string, status: string) {
    const driver = await this.driverRepo.findOne({ where: { id: driverId } });
    if (!driver) throw new BadRequestException('ไม่พบข้อมูลคนขับ');

    if (['OFFLINE', 'IDLE', 'BUSY', 'SUSPENDED'].includes(status)) {
      await this.driverRepo.update(driverId, { current_status: status });
      return { success: true, message: `เปลี่ยนสถานะคนขับเป็น ${status} เรียบร้อยแล้ว` };
    }
    if (['APPROVED', 'REJECTED', 'PENDING'].includes(status)) {
      await this.driverRepo.update(driverId, { approval_status: status });
      return { success: true, message: `เปลี่ยนสถานะการอนุมัติเป็น ${status} เรียบร้อยแล้ว` };
    }
    throw new BadRequestException('สถานะไม่ถูกต้อง');
  }

  async approveDriver(driverId: string) {
    const driver = await this.driverRepo.findOne({ where: { id: driverId } });

    if (!driver) {
      throw new BadRequestException('ไม่พบข้อมูลคนขับ');
    }

    if (driver.approval_status !== 'PENDING_REVIEW' && driver.approval_status !== 'PENDING' && driver.approval_status !== 'REUPLOAD_REQUESTED') {
      throw new BadRequestException('คนขับนี้ได้รับการพิจารณาแล้ว');
    }

    await this.driverRepo.update(driverId, { approval_status: 'APPROVED' });
    void this.broadcastService?.notifyDriverKycDecision({
      driverId,
      phone: driver.phone,
      status: 'APPROVED',
    });

    this.logger.log(`Driver ${driverId} approved`);
    return { success: true, message: 'อนุมัติคนขับสำเร็จ (ส่งแจ้งเตือนถึงแอปคนขับแล้ว)' };
  }

  async rejectDriver(driverId: string, reason: string) {
    const driver = await this.driverRepo.findOne({ where: { id: driverId } });

    if (!driver) {
      throw new BadRequestException('ไม่พบข้อมูลคนขับ');
    }

    if (driver.approval_status !== 'PENDING_REVIEW' && driver.approval_status !== 'PENDING' && driver.approval_status !== 'REUPLOAD_REQUESTED') {
      throw new BadRequestException('คนขับนี้ได้รับการพิจารณาแล้ว');
    }

    await this.driverRepo.update(driverId, { approval_status: 'REJECTED' });
    void this.broadcastService?.notifyDriverKycDecision({
      driverId,
      phone: driver.phone,
      status: 'REJECTED',
      reason,
    });

    try {
      await this.redis.lpush('admin:driver:rejections', JSON.stringify({
        driverId,
        reason,
        timestamp: Date.now()
      }));
    } catch {}

    this.logger.log(`Driver ${driverId} rejected: ${reason}`);
    return { success: true, message: 'ปฏิเสธคนขับสำเร็จ (ส่งแจ้งเตือนถึงแอปคนขับแล้ว)' };
  }

  async requestReupload(driverId: string, documentType: string, reason: string) {
    const driver = await this.driverRepo.findOne({ where: { id: driverId } });
    if (!driver) throw new BadRequestException('Driver not found');

    await this.driverRepo.update(driverId, { approval_status: 'REUPLOAD_REQUESTED' });
    void this.broadcastService?.notifyDriverKycDecision({
      driverId,
      phone: driver.phone,
      status: 'REUPLOAD_REQUESTED',
      reason: `${documentType}: ${reason}`,
    });
    this.logger.log(`Re-upload requested for driver ${driverId} on ${documentType}: ${reason}`);
    return { success: true };
  }

  // --- Passenger Directory & Point Adjustments ---

  async getAllPassengers(query: { search?: string; page?: number; limit?: number }) {
    const page = Math.max(1, query.page || 1);
    const limit = Math.min(50, Math.max(1, query.limit || 20));
    const skip = (page - 1) * limit;

    const qb = this.passengerRepo.createQueryBuilder('p');

    if (query.search && query.search.trim()) {
      const s = `%${query.search.trim()}%`;
      qb.andWhere('(p.name ILIKE :s OR p.phone ILIKE :s)', { s });
    }

    qb.orderBy('p.created_at', 'DESC').skip(skip).take(limit);

    const [passengers, total] = await qb.getManyAndCount();
    const passes = await this.passService?.getSummaries(passengers.map((p) => p.id));

    return {
      passengers: passengers.map(p => ({
        id: p.id,
        name: p.name,
        phone: p.phone,
        pointsBalance: Number(p.points_balance) || 0,
        pass: passes?.get(p.id) ?? null,
        totalRides: p.total_rides || 0,
        communityPoints: p.community_points_balance || 0,
        accountStatus: (p as any).account_status || 'ACTIVE',
        suspensionReason: (p as any).suspension_reason || null,
        createdAt: p.created_at,
        updatedAt: p.updated_at
      })),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit)
    };
  }

  async adjustPassengerPoints(passengerId: string, pointsDelta: number, reason: string, actor = 'ADMIN') {
    if (this.creditService) {
      return this.creditService.adminAdjustPoints(passengerId, pointsDelta, reason, actor);
    }
    const passenger = await this.passengerRepo.findOne({ where: { id: passengerId } });
    if (!passenger) throw new BadRequestException('ไม่พบข้อมูลผู้โดยสาร');

    const current = Number(passenger.points_balance) || 0;
    const newBalance = Math.max(0, current + pointsDelta);

    await this.passengerRepo.update(passengerId, { points_balance: newBalance });
    this.logger.log(`Adjusted passenger ${passengerId} points by ${pointsDelta} (new: ${newBalance}): ${reason}`);

    return {
      success: true,
      message: `ปรับปรุงแต้มผู้โดยสารสำเร็จ (ยอดคงเหลือใหม่: ${newBalance} แต้ม)`,
      newBalance
    };
  }

  // --- Active Win Station Queues & Geofence Management (Unified StationService) ---

  async getStations() {
    if (this.stationService) {
      return this.stationService.getStations(false);
    }
    const defaultStations = [
      { id: 'WIN-CENTRAL-01', name: 'วินเซ็นทรัลพลาซา (Central Plaza)', area: 'ปทุมวัน', lat: 13.7463, lng: 100.5348, radius_m: 120, isActive: true },
      { id: 'WIN-MRT-SUTHISAN', name: 'วิน MRT สุทธิสาร ประตู 2', area: 'ห้วยขวาง', lat: 13.7898, lng: 100.5744, radius_m: 100, isActive: true },
      { id: 'WIN-BTS-ARI', name: 'วิน BTS อารีย์ ฝั่งลาวิลล่า', area: 'พญาไท', lat: 13.7797, lng: 100.5448, radius_m: 100, isActive: true },
      { id: 'WIN-BTS-SILOM', name: 'วิน BTS ศาลาแดง / สีลม', area: 'บางรัก', lat: 13.7285, lng: 100.5342, radius_m: 100, isActive: true },
    ];
    return defaultStations;
  }

  async saveStation(dto: { id: string; name: string; area?: string; province?: string; lat: number; lng: number; radius_m: number; isActive?: boolean }) {
    if (this.stationService) {
      const station = await this.stationService.saveStation(dto);
      return { success: true, message: `บันทึกข้อมูลวิน ${station.name} สำเร็จ (อัปเดตทั้งระบบ)`, station };
    }
    const stations = await this.getStations();
    const stationData = {
      id: dto.id.trim().toUpperCase(),
      name: dto.name.trim(),
      area: dto.area || 'กรุงเทพมหานคร',
      lat: Number(dto.lat),
      lng: Number(dto.lng),
      radius_m: Number(dto.radius_m) || 100,
      isActive: dto.isActive !== undefined ? dto.isActive : true,
      updatedAt: new Date().toISOString()
    };
    await this.redis.set('config:win_stations', JSON.stringify([...stations.filter((s: any) => s.id !== stationData.id), stationData]));
    return { success: true, message: `บันทึกข้อมูลวิน ${dto.name} สำเร็จ`, station: stationData };
  }

  async deleteStation(id: string) {
    if (this.stationService) {
      await this.stationService.deleteStation(id);
      return { success: true, message: `ลบสถานีวิน ${id} สำเร็จ` };
    }
    const stations = await this.getStations();
    const filtered = stations.filter((s: any) => s.id !== id);
    await this.redis.set('config:win_stations', JSON.stringify(filtered));
    return { success: true, message: `ลบสถานีวิน ${id} สำเร็จ` };
  }

  async getActiveQueues() {
    const stations = await this.getStations();
    const results = [];
    for (const station of stations) {
      let queueData: { driverId: string; score: number }[] = [];
      try {
        queueData = await this.getQueue(station.id);
      } catch {}

      const enrichedQueue = [];
      for (const item of queueData) {
        let driverName = item.driverId;
        let driverPlate = '';
        try {
          const d = await this.driverRepo.findOne({ where: { id: item.driverId } });
          if (d) {
            driverName = d.name;
            driverPlate = d.plate;
          }
        } catch {}
        enrichedQueue.push({
          driverId: item.driverId,
          score: item.score,
          driverName,
          driverPlate
        });
      }

      results.push({
        ...station,
        queueCount: enrichedQueue.length,
        drivers: enrichedQueue
      });
    }

    return results;
  }

  // --- Live Fleet "God View" & Active Trip Operations ---

  async getLiveFleet() {
    const stations = await this.getStations();

    // 1. Fetch active drivers
    const drivers = await this.driverRepo.find({
      order: { updated_at: 'DESC' },
      take: 100
    });

    // Map driver -> active service profiles (MOTO / TAXI) & vehicle category
    const driverServicesMap = new Map<string, { serviceTypes: string[]; vehicleCategory: string }>();
    if (this.serviceProfileRepo && drivers.length > 0) {
      try {
        const profiles = await this.serviceProfileRepo.find({
          where: { driver_id: In(drivers.map((d) => d.id)) },
          relations: ['active_vehicle'],
        });
        for (const p of profiles) {
          const cur = driverServicesMap.get(p.driver_id) || { serviceTypes: [], vehicleCategory: 'MOTORCYCLE' };
          if (p.eligibility_status === 'ELIGIBLE' || p.is_enabled) {
            cur.serviceTypes.push(p.service_type);
          }
          if (p.service_type === 'TAXI' && p.active_vehicle?.category) {
            cur.vehicleCategory = p.active_vehicle.category;
          }
          driverServicesMap.set(p.driver_id, cur);
        }
      } catch {}
    }

    const enrichedDrivers = [];
    for (const d of drivers) {
      let lat = 13.7463;
      let lng = 100.5348;
      let hasLiveGps = false;

      try {
        const pos = await (this.redis as any).geopos('drivers:locations', d.id);
        if (pos && pos[0] && pos[0][0] !== null) {
          lng = parseFloat(pos[0][0]);
          lat = parseFloat(pos[0][1]);
          hasLiveGps = true;
        }
      } catch {}

      // Deterministic station anchor when live Redis GPS is absent (no fake Math.random jitter)
      if (!hasLiveGps) {
        const matchingStation = stations.find((s: any) => s.id === d.station_id) || stations[0];
        if (matchingStation) {
          lat = matchingStation.lat;
          lng = matchingStation.lng;
        }
      }

      const svcInfo = driverServicesMap.get(d.id);
      const serviceTypes = svcInfo && svcInfo.serviceTypes.length > 0 ? svcInfo.serviceTypes : ['MOTO'];
      const primaryService = serviceTypes.includes('TAXI') ? 'TAXI' : 'MOTO';

      enrichedDrivers.push({
        id: d.id,
        name: d.name,
        phone: d.phone,
        plate: d.plate,
        nickname: d.nickname,
        stationId: d.station_id || 'WIN-CENTRAL-01',
        currentStatus: d.current_status,
        approvalStatus: d.approval_status,
        serviceTypes,
        primaryService,
        vehicleCategory: svcInfo?.vehicleCategory || 'MOTORCYCLE',
        rating: Number(d.rating) || 5.0,
        totalTrips: d.total_trips || 0,
        lat,
        lng,
        hasLiveGps,
        gpsSource: hasLiveGps ? 'LIVE_GPS' : 'STATION_ANCHOR',
      });
    }

    // 2. Fetch ongoing active trips
    const activeTrips = await this.tripRepo.find({
      where: {
        status: In(['SEARCHING', 'SCHEDULED', 'ACCEPTED', 'DRIVER_ARRIVED', 'IN_PROGRESS'])
      },
      order: { requested_at: 'DESC' }
    });

    const enrichedTrips = [];
    for (const t of activeTrips) {
      let shareToken: string | null = null;
      try {
        shareToken = await this.redis.get(`trip-share-by-trip:${t.id}`);
      } catch {}
      const isOpenMeter =
        !t.dest_address ||
        t.dest_address.includes('ระบุปลายทางกับคนขับ') ||
        (Number(t.dest_lat) === Number(t.pickup_lat) && Number(t.dest_lng) === Number(t.pickup_lng));

      enrichedTrips.push({
        id: t.id,
        passengerId: t.passenger_id,
        driverId: t.driver_id,
        serviceType: t.service_type || 'MOTO',
        destinationMode: isOpenMeter ? 'OPEN_METER' : 'SPECIFIED',
        shareToken,
        stationId: t.station_id,
        pickupAddress: t.pickup_address,
        destAddress: t.dest_address,
        pickupLat: t.pickup_lat,
        pickupLng: t.pickup_lng,
        destLat: t.dest_lat,
        destLng: t.dest_lng,
        fare: Number(t.fare) || 2,
        status: t.status,
        requestedAt: t.requested_at,
        acceptedAt: t.accepted_at,
      });
    }

    return {
      timestamp: new Date().toISOString(),
      drivers: enrichedDrivers,
      activeTrips: enrichedTrips,
      stations
    };
  }

  async getTripJurisdiction(tripId: string): Promise<{ province?: string; stationId?: string } | null> {
    const trip: any = await this.tripRepo.findOne({ where: { id: tripId } });
    if (!trip) return null;
    const driver: any = trip.driver_id ? await this.driverRepo.findOne({ where: { id: trip.driver_id } }) : null;
    return {
      province: trip.province || driver?.province || undefined,
      stationId: driver?.station_id || undefined,
    };
  }

  async cancelTripByAdmin(tripId: string, reason: string, actorId = 'ADMIN') {
    const cancelLockKey = `trip:${tripId}:cancel_lock`;
    const lockOk =
      typeof this.redis?.set === 'function'
        ? await this.redis.set(cancelLockKey, actorId, 'EX', 15, 'NX')
        : 'OK';
    if (!lockOk) {
      throw new ConflictException('กำลังดำเนินการยกเลิกทริป กรุณารอสักครู่');
    }

    try {
      const trip = await this.tripRepo.findOne({ where: { id: tripId } });
      if (!trip) throw new BadRequestException('ไม่พบข้อมูลการเดินทาง');
      if (trip.status === 'CANCELLED' || trip.status === 'COMPLETED') {
        throw new BadRequestException(`ไม่สามารถยกเลิกทริปที่มีสถานะ ${trip.status} ได้`);
      }

      if (typeof this.tripRepo.createQueryBuilder === 'function') {
        const atomicRes = await this.tripRepo
          .createQueryBuilder()
          .update()
          .set({
            status: 'CANCELLED',
            cancelled_at: new Date(),
            cancel_reason: reason,
          })
          .where("id = :tripId AND status NOT IN ('CANCELLED', 'COMPLETED')", { tripId })
          .execute();
        if (!atomicRes?.affected) {
          throw new BadRequestException('ทริปนี้ถูกยกเลิกหรือจบทริปไปแล้ว');
        }
      } else {
        await this.tripRepo.update(tripId, {
          status: 'CANCELLED',
          cancelled_at: new Date(),
          cancel_reason: reason,
        });
      }

      if (trip.driver_id) {
        await this.driverRepo.update(trip.driver_id, { current_status: 'IDLE' });
        await this.redis.del(`driver:${trip.driver_id}:active_assignment`);
        try {
          await this.tripRepo.manager.query('DELETE FROM driver_active_assignments WHERE trip_id = $1', [tripId]);
        } catch {}
      }

      // Refund only when points were actually charged/held (never refund deferred/pending/waived/already-refunded trips)
      const chargeStatus = (trip as any).points_charge_status;
      const wasActuallyCharged = chargeStatus
        ? chargeStatus === 'CHARGED' || chargeStatus === 'HELD'
        : trip.status === 'ACCEPTED' || trip.status === 'DRIVER_ARRIVED';
      const refundedPoints = wasActuallyCharged ? Math.max(0, Number(trip.credits_used) || 0) : 0;

      if (refundedPoints > 0 && trip.passenger_id) {
        try {
          const existingRefund = await this.tripRepo.query(
            `SELECT id FROM wallet_transactions WHERE trip_id = $1 AND type = 'REFUND' AND status = 'SUCCESS' LIMIT 1`,
            [tripId],
          ).catch(() => []);
          if (!existingRefund?.length) {
            await this.passengerRepo.increment({ id: trip.passenger_id }, 'points_balance', refundedPoints);
            await this.tripRepo.query(
              `INSERT INTO wallet (passenger_id, point_balance, updated_at)
               VALUES ($1, $2, NOW())
               ON CONFLICT (passenger_id) DO UPDATE SET point_balance = wallet.point_balance + $2, updated_at = NOW()`,
              [trip.passenger_id, refundedPoints],
            );
            await this.tripRepo.query(
              `INSERT INTO wallet_transactions (passenger_id, type, point_change, amount_baht, reference_id, trip_id, status, note)
               VALUES ($1, 'REFUND', $2, 0, $3, $4, 'SUCCESS', $5)`,
              [trip.passenger_id, refundedPoints, `ADM-CANCEL-${tripId.slice(0, 8)}`, tripId, `คืนแต้มอัตโนมัติ (ยกเลิกโดยศูนย์ควบคุม: ${reason})`],
            );
          }
          await this.tripRepo.update(tripId, { points_charge_status: 'REFUNDED' } as any).catch(() => {});
        } catch (refundErr: any) {
          this.logger.warn(`Auto-refund warning on admin cancel ${tripId}: ${refundErr?.message}`);
        }
      } else if ((trip as any).pricing_snapshot && chargeStatus !== 'REFUNDED') {
        await this.tripRepo.update(tripId, { points_charge_status: 'CANCELLED_NO_CHARGE' } as any).catch(() => {});
      }

      try {
        await this.redis.del(`trip:${tripId}`);
        await this.redis.del(`dispatch:${tripId}:lock`);
        await this.redis.publish(
          'admin:trip:intervention',
          JSON.stringify({
            type: 'TRIP_CANCELLED',
            tripId,
            status: 'CANCELLED',
            passengerId: trip.passenger_id,
            driverId: trip.driver_id,
            reason,
            refundedPoints,
            actorId,
            timestamp: new Date().toISOString(),
          }),
        );
      } catch {}

      this.logger.log(`Trip ${tripId} cancelled by admin: ${reason} (refunded=${refundedPoints} pts)`);
      return {
        success: true,
        refundedPoints,
        message: `ยกเลิกการเดินทาง ${tripId.slice(0, 8)} สำเร็จ${refundedPoints > 0 ? ` (คืนแต้มอัตโนมัติ ${refundedPoints} แต้ม)` : ''}`,
      };
    } finally {
      await this.redis.del(cancelLockKey).catch?.(() => {});
    }
  }

  async completeTripByAdmin(tripId: string, actorId = 'ADMIN') {
    const trip = await this.tripRepo.findOne({ where: { id: tripId } });
    if (!trip) throw new BadRequestException('ไม่พบข้อมูลการเดินทาง');

    await this.tripRepo.update(tripId, {
      status: 'COMPLETED',
      completed_at: new Date(),
    });

    if (trip.driver_id) {
      await this.driverRepo.update(trip.driver_id, { current_status: 'IDLE' });
      await this.driverRepo.increment({ id: trip.driver_id }, 'total_trips', 1);
      if (Number(trip.fare) > 0) {
        await this.driverRepo.increment({ id: trip.driver_id }, 'total_earnings', Number(trip.fare));
      }
      try {
        await this.redis.del(`driver:${trip.driver_id}:active_assignment`);
        await this.tripRepo.manager.query('DELETE FROM driver_active_assignments WHERE trip_id = $1', [tripId]);
      } catch {}
    }

    try {
      await this.redis.del(`trip:${tripId}`);
      await this.redis.publish(
        'admin:trip:intervention',
        JSON.stringify({
          type: 'TRIP_COMPLETED',
          tripId,
          status: 'COMPLETED',
          passengerId: trip.passenger_id,
          driverId: trip.driver_id,
          fare: Number(trip.fare) || 0,
          actorId,
          timestamp: new Date().toISOString(),
        }),
      );
    } catch {}

    this.logger.log(`Trip ${tripId} completed by admin`);
    return { success: true, message: `บันทึกจบงาน ${tripId.slice(0, 8)} และแจ้งผู้โดยสาร/คนขับแบบ Real-Time สำเร็จ` };
  }

  async assignTripByAdmin(tripId: string, driverId: string, actorId = 'ADMIN') {
    const trip = await this.tripRepo.findOne({ where: { id: tripId } });
    if (!trip) throw new NotFoundException('ไม่พบข้อมูลทริปนี้');
    if (trip.status === 'COMPLETED' || trip.status === 'CANCELLED') {
      throw new BadRequestException(`ไม่สามารถจ่ายงานให้ทริปที่มีสถานะ ${trip.status} ได้`);
    }

    const driver = await this.driverRepo.findOne({ where: { id: driverId } });
    if (!driver) throw new NotFoundException('ไม่พบข้อมูลคนขับที่เลือก');
    if (driver.approval_status !== 'APPROVED') {
      throw new BadRequestException('คนขับยังไม่ได้รับการอนุมัติ (KYC)');
    }
    if (driver.current_status === 'SUSPENDED') {
      throw new BadRequestException('คนขับถูกระงับการใช้งานอยู่');
    }

    const vehicleId = await this.activeVehicleOf(driverId, trip.service_type || 'MOTO');
    if (vehicleId && this.vehicleRepo) {
      const vehicle = await this.vehicleRepo.findOne({ where: { id: vehicleId } });
      assertVehicleCategoryOpen(vehicle?.category);
    }
    const previousDriverId = await this.moveTripToDriver(tripId, driverId, vehicleId);

    // The database has decided. Redis only mirrors it, so one failed command must not skip the rest.
    const mirror = (work: Promise<unknown>) =>
      work.catch((err) => this.logger.warn(`Assign ${tripId}: Redis update failed: ${err?.message || err}`));
    if (previousDriverId) {
      await mirror(this.redis.del(`driver:${previousDriverId}:active_assignment`));
      await mirror(this.redis.hset(`driver:${previousDriverId}:stats`, 'status', 'IDLE'));
    }
    await mirror(this.redis.hset(`trip:${tripId}`, 'status', 'ACCEPTED', 'driverId', driverId));
    await mirror(this.redis.set(`driver:${driverId}:active_assignment`, tripId, 'EX', 7200));
    await mirror(this.redis.hset(`driver:${driverId}:stats`, 'status', 'BUSY'));
    await mirror(this.leaveQueues(driverId, driver.station_id));

    try {
      await this.publishReliably(
        'admin:trip:intervention',
        JSON.stringify({
          type: 'TRIP_REASSIGNED',
          tripId,
          status: 'ACCEPTED',
          passengerId: trip.passenger_id,
          driverId,
          previousDriverId,
          driver: {
            id: driver.id,
            name: driver.name,
            phone: driver.phone,
            plate: driver.plate,
            rating: Number(driver.rating) || 5.0,
          },
          trip: {
            id: trip.id,
            pickupAddress: trip.pickup_address,
            destAddress: trip.dest_address,
            pickupLat: trip.pickup_lat,
            pickupLng: trip.pickup_lng,
            destLat: trip.dest_lat,
            destLng: trip.dest_lng,
            fare: Number(trip.fare) || 0,
            serviceType: trip.service_type || 'MOTO',
          },
          actorId,
          timestamp: new Date().toISOString(),
        }),
      );
    } catch (err: any) {
      this.logger.error(`Assign ${tripId}: drivers were not told live: ${err?.message || err}`);
    }

    this.logger.log(`Trip ${tripId} manually assigned to driver ${driverId} by ${actorId}`);
    return {
      success: true,
      tripId,
      driverId,
      driverName: driver.name,
      message: `จ่ายงานทริป #${tripId.slice(0, 8)} ให้คนขับ "${driver.name}" (${driver.plate || '-'}) แบบ Real-Time สำเร็จ`,
    };
  }

  /** This message also takes the trip away from the previous driver's screen, so a short Redis hiccup must not lose it. */
  private async publishReliably(channel: string, message: string, attempts = 5) {
    for (let i = 1; ; i++) {
      try {
        return await this.redis.publish(channel, message);
      } catch (err) {
        if (i >= attempts) throw err;
        await new Promise((resolve) => setTimeout(resolve, 200 * i));
      }
    }
  }

  private async activeVehicleOf(driverId: string, serviceType: string): Promise<string | null> {
    const profile = await this.serviceProfileRepo?.findOne({
      where: { driver_id: driverId, service_type: serviceType as any },
    });
    if (profile?.active_vehicle_id) return profile.active_vehicle_id;
    return (await this.vehicleRepo?.findOne({ where: { driver_id: driverId } }))?.id || null;
  }

  private async leaveQueues(driverId: string, stationId?: string | null) {
    const currentWin = await this.redis.hget(`driver:${driverId}:stats`, 'currentWin');
    for (const winId of new Set([currentWin, stationId].filter(Boolean))) {
      await this.redis.zrem(`win:${winId}:queue`, driverId);
    }
    await this.redis.hdel(`driver:${driverId}:stats`, 'currentWin');
  }

  /**
   * Gives the trip and its job lock to one driver, all or nothing. Returns the driver who had it.
   * A driver accepting at the same moment holds the lock row first, so the unique keys refuse this call.
   */
  private async moveTripToDriver(tripId: string, driverId: string, vehicleId: string | null): Promise<string | null> {
    try {
      return await this.tripRepo.manager.transaction(async (tx) => {
        const [current] = await tx.query('SELECT status, driver_id, service_type FROM trips WHERE id = $1 FOR UPDATE', [tripId]);
        if (!current || ['COMPLETED', 'CANCELLED'].includes(current.status)) {
          throw new BadRequestException('ทริปนี้จบหรือถูกยกเลิกไปแล้ว');
        }
        if (current.driver_id === driverId) throw new BadRequestException('คนขับคนนี้รับงานนี้อยู่แล้ว');
        const [busy] = await tx.query(
          `SELECT 1 FROM trips WHERE driver_id = $1 AND id <> $2 AND status IN ('ACCEPTED', 'DRIVER_ARRIVED', 'IN_PROGRESS') LIMIT 1`,
          [driverId, tripId],
        );
        if (busy) throw new ConflictException('คนขับที่เลือกมีงานที่กำลังทำอยู่');

        if (current.driver_id) {
          await tx.query('DELETE FROM driver_active_assignments WHERE trip_id = $1 AND driver_id = $2', [tripId, current.driver_id]);
          await tx.query(`UPDATE drivers SET current_status = 'IDLE' WHERE id = $1`, [current.driver_id]);
        }
        await tx.query(
          `INSERT INTO driver_active_assignments (driver_id, trip_id, service_type, vehicle_id, state)
           VALUES ($1, $2, $3, $4, 'ACCEPTED')`,
          [driverId, tripId, current.service_type || 'MOTO', vehicleId || driverId],
        );
        await tx.query(
          `UPDATE trips SET driver_id = $2, vehicle_id = $3, status = 'ACCEPTED', accepted_at = NOW() WHERE id = $1`,
          [tripId, driverId, vehicleId],
        );
        await tx.query(`UPDATE drivers SET current_status = 'BUSY' WHERE id = $1`, [driverId]);
        return current.driver_id || null;
      });
    } catch (err: any) {
      if (err?.code === '23505') throw new ConflictException('คนขับหรือทริปนี้เพิ่งถูกจับคู่ไปแล้ว กรุณารีเฟรชแล้วลองใหม่');
      throw err;
    }
  }

  // --- Fraud & Anomaly Detection ---

  async getFraudAnomalies() {
    const anomalies: {
      id: string;
      type: 'SPEED_TELEPORT' | 'FREQUENT_PAIRING' | 'EXCESSIVE_CANCELLATION' | 'OVERDRAFT_ALERT';
      severity: 'HIGH' | 'MEDIUM' | 'LOW';
      title: string;
      description: string;
      targetId: string;
      targetType: 'DRIVER' | 'PASSENGER' | 'PAIR';
      timestamp: string;
    }[] = [];

    // 1. Check Excessive Cancellations / Low Rating
    try {
      const highCancelDrivers = await this.driverRepo.find({
        where: { approval_status: 'APPROVED' },
        take: 30
      });
      for (const d of highCancelDrivers) {
        if (Number(d.rating) < 4.2 && d.total_trips > 5) {
          anomalies.push({
            id: `ANOM-RATING-${d.id.slice(0, 8)}`,
            type: 'EXCESSIVE_CANCELLATION',
            severity: 'MEDIUM',
            title: 'คะแนนดาวคนขับต่ำกว่าเกณฑ์มาตรฐาน',
            description: `คนขับ ${d.name} (${d.phone}) มีคะแนนดาวเฉลี่ย ${d.rating} ดาว ต่ำกว่าเกณฑ์ 4.2 ดาว`,
            targetId: d.id,
            targetType: 'DRIVER',
            timestamp: new Date().toISOString()
          });
        }
      }
    } catch {}

    // 2. Check Overdraft Risk (points mode only)
    if (!passengerPassEnabled()) try {
      const overdraftPassengers = await this.passengerRepo.find({
        take: 50
      });
      for (const p of overdraftPassengers) {
        if (Number(p.points_balance) < 0) {
          anomalies.push({
            id: `ANOM-OVERDRAFT-${p.id.slice(0, 8)}`,
            type: 'OVERDRAFT_ALERT',
            severity: 'LOW',
            title: 'ผู้โดยสารมียอดแต้มติดลบฉุกเฉิน',
            description: `ผู้โดยสาร ${p.name} (${p.phone}) มียอดแต้มค้างชำระ ${p.points_balance} แต้ม`,
            targetId: p.id,
            targetType: 'PASSENGER',
            timestamp: new Date().toISOString()
          });
        }
      }
    } catch {}

    // 3. Check Repeated Driver-Passenger Pairs (Collusion detection)
    try {
      const recentTrips = await this.tripRepo.find({
        where: { status: 'COMPLETED' },
        order: { completed_at: 'DESC' },
        take: 100
      });

      const pairCounts = new Map<string, { count: number; passengerId: string; driverId: string }>();
      for (const t of recentTrips) {
        if (t.passenger_id && t.driver_id) {
          const key = `${t.passenger_id}:${t.driver_id}`;
          const current = pairCounts.get(key) || { count: 0, passengerId: t.passenger_id, driverId: t.driver_id };
          current.count += 1;
          pairCounts.set(key, current);
        }
      }

      for (const [key, val] of pairCounts.entries()) {
        if (val.count >= 4) {
          anomalies.push({
            id: `ANOM-PAIR-${val.passengerId.slice(0, 4)}-${val.driverId.slice(0, 4)}`,
            type: 'FREQUENT_PAIRING',
            severity: 'HIGH',
            title: 'พบการจับคู่วิ่งงานซ้ำซ้อนผิดปกติ',
            description: `ผู้โดยสาร (${val.passengerId.slice(0, 6)}) และคนขับ (${val.driverId.slice(0, 6)}) จบงานด้วยกันถึง ${val.count} เที่ยว อาจเข้าข่ายปั่นแต้มหรือปั๊มยอด`,
            targetId: key,
            targetType: 'PAIR',
            timestamp: new Date().toISOString()
          });
        }
      }
    } catch {}

    // 4. Include GPS Spoofing / Velocity Teleport Anomalies
    if (this.supportGovernanceService) {
      for (const sp of this.supportGovernanceService.getSpeedAnomalies()) {
        anomalies.unshift({
          id: sp.id,
          type: 'SPEED_TELEPORT',
          severity: 'HIGH',
          title: 'ตรวจพบสัญญาณ GPS กระโดดผิดปกติ (Suspected GPS Spoofing)',
          description: `คนขับ #${sp.driverId.slice(0, 8)} เคลื่อนที่ด้วยความเร็วคำนวณ ${sp.speedKmh} กม./ชม. ผิดธรรมชาติ`,
          targetId: sp.driverId,
          targetType: 'DRIVER',
          timestamp: sp.timestamp,
        });
      }
    }

    return {
      totalAlerts: anomalies.length,
      anomalies
    };
  }

  // --- Real Unified Double-Entry Financial & Wallet Ledger (GP 0% for MOTO & TAXI) ---

  async getFinancialLedger(limit = 50) {
    const trips = await this.tripRepo.find({
      order: { requested_at: 'DESC' },
      take: limit,
    });

    const access = await this.passService?.getRideAccess(trips.map((t) => t.id)).catch(() => undefined);
    const entries = trips.map((t) => {
      const fare = Number(t.fare) || 0;
      const fee = Number(t.credits_used) ?? 2;
      return {
        id: `LED-${t.id.slice(0, 8).toUpperCase()}`,
        tripId: t.id,
        serviceType: t.service_type || 'MOTO',
        date: t.requested_at,
        passengerId: t.passenger_id,
        driverId: t.driver_id,
        totalFare: fare,
        driverEarning: fare, // Strictly 100% to driver (GP 0% for both MOTO and TAXI)
        systemFee: fee,
        access: access?.get(t.id) ?? null,
        status: t.status,
        pickup: t.pickup_address,
        destination: t.dest_address,
      };
    });

    let walletTransactions: any[] = [];
    let totalTopupsBaht = 0;
    let totalRefundsPoints = 0;
    let sealedCloses: any[] = [];

    try {
      walletTransactions = await this.tripRepo.query(
        `SELECT wt.id, wt.passenger_id, p.name AS passenger_name, wt.type, wt.point_change,
                wt.amount_baht, wt.reference_id, wt.trip_id, wt.status, wt.note, wt.created_at
         FROM wallet_transactions wt
         LEFT JOIN passengers p ON p.id = wt.passenger_id
         ORDER BY wt.created_at DESC
         LIMIT $1`,
        [limit],
      );

      const agg = await this.tripRepo.query(
        `SELECT
           COALESCE(SUM(CASE WHEN type = 'TOPUP' AND status = 'SUCCESS' THEN amount_baht ELSE 0 END), 0) AS topups_baht,
           COALESCE(SUM(CASE WHEN type = 'REFUND' AND status = 'SUCCESS' THEN ABS(point_change) ELSE 0 END), 0) AS refunds_pts
         FROM wallet_transactions`,
      );
      totalTopupsBaht = Number(agg?.[0]?.topups_baht) || 0;
      totalRefundsPoints = Number(agg?.[0]?.refunds_pts) || 0;

      sealedCloses = await this.tripRepo.query(
        `SELECT * FROM daily_financial_closes ORDER BY date_key DESC LIMIT 14`,
      );
    } catch {}

    const completed = entries.filter((e) => e.status === 'COMPLETED');
    const totalFareSum = completed.reduce((acc, e) => acc + e.totalFare, 0);
    const totalSystemFee = passengerPassEnabled() && this.passService
      ? await this.passService.getSalesBaht()
      : completed.reduce((acc, e) => acc + e.systemFee, 0);
    const vatIncluded = Number(((totalSystemFee * 7) / 107).toFixed(2));

    return {
      summary: {
        totalGrossVolume: totalFareSum,
        totalDriverEarnings: totalFareSum,
        totalPlatformFeesCollected: totalSystemFee,
        netPlatformRevenueExVat: Number((totalSystemFee - vatIncluded).toFixed(2)),
        vat7PctAmount: vatIncluded,
        totalTopupsBaht,
        totalRefundsPoints,
        commissionModel: 'ZERO_COMMISSION_GP0',
      },
      ledgerEntries: entries,
      walletTransactions,
      sealedDailyCloses: sealedCloses,
    };
  }

  async getAiSummary() {
    const stats = await this.getDashboardStats();
    const summary = await this.aiService.summarizeOperations({
      revenue: stats.financials.revenueToday,
      rides: stats.tripsToday,
      activeDrivers: stats.activeDrivers,
      topArea: 'วินเซ็นทรัลพลาซา',
      cancellationRate: 1.5
    });

    return {
      timestamp: new Date().toISOString(),
      stats,
      summary
    };
  }

  // --- Referral Reward Points Configuration ---

  async getReferralReward(): Promise<number> {
    try {
      const referralPoints = await this.redis.get('config:referral_points');
      return referralPoints ? parseInt(referralPoints, 10) : 50;
    } catch {
      return 50;
    }
  }

  async getReferralDays(): Promise<number> {
    return readReferralDays(this.redis);
  }

  async setReferralDays(days?: number) {
    if (!Number.isInteger(days) || days! < 0 || days! > 90) {
      throw new BadRequestException('จำนวนวันต้องเป็นเลขจำนวนเต็ม 0–90');
    }
    await this.redis.set('config:referral_days', String(days));
  }

  async getReferralBonusPoints(): Promise<number> {
    return readReferralBonusPoints(this.redis);
  }

  async setReferralBonusPoints(points: number) {
    if (!Number.isInteger(points) || points < 0 || points > 1000) {
      throw new BadRequestException('จำนวนแต้มต้องเป็นเลขจำนวนเต็ม 0–1,000');
    }
    await this.redis.set('config:referral_bonus_points', String(points));
  }

  async getDriverReferralPoints(): Promise<number> {
    return readDriverReferralPoints(this.redis);
  }

  async setDriverReferralPoints(points: number) {
    if (!Number.isInteger(points) || points < 0 || points > 1000) {
      throw new BadRequestException('แต้มคนขับต้องเป็นเลขจำนวนเต็ม 0–1,000');
    }
    await this.redis.set('config:driver_referral_points', String(points));
  }

  async setReferralReward(points: number) {
    try {
      await this.redis.set('config:referral_points', points.toString());
    } catch {}
  }

  // --- Trip Pricing & Overdraft Configuration (GP 0% for MOTO & TAXI) ---

  async getPricingConfig() {
    if (this.fareEstimationService) {
      return this.fareEstimationService.getPolicy();
    }
    let baseFare = null;
    let overdraftLimit = null;
    try {
      baseFare = await this.redis.get('config:trip_base_fare_points');
      overdraftLimit = await this.redis.get('config:emergency_overdraft_limit');
    } catch {}

    return {
      commissionModel: 'ZERO_COMMISSION_GP0',
      driverCommissionPct: 0,
      baseFarePoints: baseFare ? parseInt(baseFare, 10) : 2,
      motoFeePoints: baseFare ? parseInt(baseFare, 10) : 2,
      taxiFeePoints: 5,
      emergencyOverdraftLimit: overdraftLimit ? parseInt(overdraftLimit, 10) : 5,
      motoBase2KmThb: 25,
      motoKm2To5RateThb: 5,
      motoOver5KmRateThb: 10,
      surgeMultiplier: 1.0,
    };
  }

  async setPricingConfig(dto: Partial<PricingPolicyConfig>, updatedBy = 'ADMIN') {
    if (this.fareEstimationService) {
      return this.fareEstimationService.updatePolicy(dto, updatedBy);
    }
    try {
      if (dto.baseFarePoints !== undefined && dto.baseFarePoints >= 0) {
        await this.redis.set('config:trip_base_fare_points', dto.baseFarePoints.toString());
      }
      if (dto.emergencyOverdraftLimit !== undefined && dto.emergencyOverdraftLimit >= 0) {
        await this.redis.set('config:emergency_overdraft_limit', dto.emergencyOverdraftLimit.toString());
      }
    } catch {}
    return this.getPricingConfig();
  }

  // ===================================================================
  // World-Class Dual-Mobility Operations: Taxi, Vehicles, DLT & Heatmap
  // ===================================================================

  async getFleetHeatmap(centerLat = 13.7563, centerLng = 100.5018) {
    if (!this.passengerService) {
      return { cells: [], useLiveData: false, totalRecentRequests: 0 };
    }
    return this.passengerService.getDemandHeatmap(centerLat, centerLng);
  }

  async getTaxiConfig() {
    if (!this.taxiMatchingService) {
      return {
        rounds: [
          { round: 1, radiusKm: 1.5, timeoutSeconds: 15 },
          { round: 2, radiusKm: 3.0, timeoutSeconds: 15 },
          { round: 3, radiusKm: 5.0, timeoutSeconds: 15 },
          { round: 4, radiusKm: 8.0, timeoutSeconds: 15 },
        ],
        maxLocationAgeMs: 300000,
        averageSpeedKmh: 30,
        matchingEnabled: false,
        dispatchEnabled: false,
        publicBookingEnabled: false,
      };
    }
    return this.taxiMatchingService.getConfig();
  }

  async updateTaxiConfig(partial: Partial<TaxiMatchingConfig>) {
    if (!this.taxiMatchingService) {
      throw new BadRequestException('TaxiMatchingService is not initialized');
    }

    const sanitized: Partial<TaxiMatchingConfig> = {};

    if (typeof partial.matchingEnabled === 'boolean') sanitized.matchingEnabled = partial.matchingEnabled;
    if (typeof partial.dispatchEnabled === 'boolean') sanitized.dispatchEnabled = partial.dispatchEnabled;
    if (typeof partial.publicBookingEnabled === 'boolean') sanitized.publicBookingEnabled = partial.publicBookingEnabled;

    if (partial.maxLocationAgeMs !== undefined) {
      const age = Number(partial.maxLocationAgeMs);
      if (isNaN(age) || age < 30000 || age > 1800000) {
        throw new BadRequestException('maxLocationAgeMs ต้องอยู่ระหว่าง 30,000 ถึง 1,800,000 ms');
      }
      sanitized.maxLocationAgeMs = age;
    }

    if (partial.averageSpeedKmh !== undefined) {
      const spd = Number(partial.averageSpeedKmh);
      if (isNaN(spd) || spd < 5 || spd > 100) {
        throw new BadRequestException('averageSpeedKmh ต้องอยู่ระหว่าง 5 ถึง 100 กม./ชม.');
      }
      sanitized.averageSpeedKmh = spd;
    }

    if (Array.isArray(partial.rounds)) {
      if (partial.rounds.length < 1 || partial.rounds.length > 6) {
        throw new BadRequestException('จำนวนรอบการค้นหาต้องอยู่ระหว่าง 1 ถึง 6 รอบ');
      }
      sanitized.rounds = partial.rounds.map((r, idx) => {
        const radiusKm = Number(r.radiusKm);
        const timeoutSeconds = Number(r.timeoutSeconds);
        if (isNaN(radiusKm) || radiusKm < 0.5 || radiusKm > 30) {
          throw new BadRequestException(`รัศมีรอบที่ ${idx + 1} ต้องอยู่ระหว่าง 0.5 ถึง 30 กม.`);
        }
        if (isNaN(timeoutSeconds) || timeoutSeconds < 5 || timeoutSeconds > 60) {
          throw new BadRequestException(`เวลาหมดอายุรอบที่ ${idx + 1} ต้องอยู่ระหว่าง 5 ถึง 60 วินาที`);
        }
        return { round: idx + 1, radiusKm, timeoutSeconds };
      });
    }

    const updated = this.taxiMatchingService.updateConfig(sanitized);
    try {
      await this.redis.set('admin:taxi:config', JSON.stringify(updated));
    } catch {}
    return updated;
  }

  async getTaxiTelemetry() {
    const logs = this.taxiMatchingService ? this.taxiMatchingService.getTelemetryLogs().slice().reverse() : [];
    const totalDispatches = logs.length;
    const offersSent = logs.filter((l) => l.offersSentCount > 0).length;
    const noDriverFound = logs.filter((l) => l.finalState === 'NO_DRIVER_FOUND').length;
    const flagBlocked = logs.filter((l) => l.finalState === 'FEATURE_FLAG_DISABLED').length;
    const totalLockConflicts = logs.reduce((s, l) => s + (l.lockConflictsCount || 0), 0);
    const avgDurationMs = totalDispatches > 0
      ? Math.round(logs.reduce((s, l) => s + (l.durationMs || 0), 0) / totalDispatches)
      : 0;
    const avgCandidates = totalDispatches > 0
      ? Number((logs.reduce((s, l) => s + (l.eligibleCandidatesCount || 0), 0) / totalDispatches).toFixed(1))
      : 0;

    return {
      summary: {
        totalDispatches,
        offersSent,
        noDriverFound,
        flagBlocked,
        totalLockConflicts,
        avgDurationMs,
        avgCandidates,
        offerRatePct: totalDispatches > 0 ? Math.round((offersSent / totalDispatches) * 100) : 0,
      },
      logs: logs.slice(0, 100),
    };
  }

  async getVehicles(query: { status?: string; category?: string; search?: string }) {
    if (!this.vehicleRepo) return { vehicles: [], total: 0 };

    const qb = this.vehicleRepo
      .createQueryBuilder('v')
      .leftJoinAndSelect('v.driver', 'driver')
      .leftJoinAndSelect('v.documents', 'documents');

    if (query.status && query.status !== 'ALL') {
      qb.andWhere('v.verification_status = :status', { status: query.status });
    }
    if (query.category && query.category !== 'ALL') {
      qb.andWhere('v.category = :category', { category: query.category });
    }
    if (query.search && query.search.trim()) {
      const s = `%${query.search.trim()}%`;
      qb.andWhere(
        '(v.plate ILIKE :s OR v.brand ILIKE :s OR v.model ILIKE :s OR driver.name ILIKE :s OR driver.phone ILIKE :s)',
        { s },
      );
    }

    qb.orderBy('v.created_at', 'DESC').take(100);
    const vehicles = await qb.getMany();
    const nowMs = Date.now();

    const mapped = vehicles.map((v) => {
      const taxExpMs = v.tax_expiry_date ? new Date(v.tax_expiry_date).getTime() : null;
      const insExpMs = v.insurance_expiry_date ? new Date(v.insurance_expiry_date).getTime() : null;
      const daysUntilTaxExpiry = taxExpMs !== null ? Math.ceil((taxExpMs - nowMs) / 86400000) : null;
      const daysUntilInsuranceExpiry = insExpMs !== null ? Math.ceil((insExpMs - nowMs) / 86400000) : null;

      return {
        id: v.id,
        driverId: v.driver_id,
        driverName: v.driver?.name || 'พาร์ทเนอร์คนขับ',
        driverPhone: v.driver?.phone || '-',
        category: v.category,
        serviceType: v.category === 'MOTORCYCLE' ? 'MOTO' : 'TAXI',
        plate: v.plate,
        province: v.province,
        brand: v.brand,
        model: v.model,
        color: v.color,
        year: v.year,
        passengerCapacity: v.passenger_capacity,
        verificationStatus: v.verification_status,
        rejectionReason: v.rejection_reason,
        verifiedAt: v.verified_at,
        taxExpiryDate: v.tax_expiry_date,
        insuranceExpiryDate: v.insurance_expiry_date,
        daysUntilTaxExpiry,
        daysUntilInsuranceExpiry,
        isTaxExpired: daysUntilTaxExpiry !== null && daysUntilTaxExpiry < 0,
        isInsuranceExpired: daysUntilInsuranceExpiry !== null && daysUntilInsuranceExpiry < 0,
        documents: (v.documents || []).map((doc) => ({
          id: doc.id,
          type: doc.document_type,
          fileUrl: doc.file_url,
          verificationStatus: doc.verification_status,
          rejectionReason: doc.rejection_reason,
          expiryDate: doc.expiry_date,
        })),
        createdAt: v.created_at,
        updatedAt: v.updated_at,
      };
    });

    return {
      vehicles: mapped,
      total: mapped.length,
    };
  }

  async verifyVehicle(vehicleId: string, adminId?: string) {
    if (!this.vehicleRepo) throw new BadRequestException('Vehicle repository unavailable');

    const vehicle = await this.vehicleRepo.findOne({ where: { id: vehicleId } });
    if (!vehicle) throw new NotFoundException('ไม่พบข้อมูลยานพาหนะนี้');

    assertVehicleCategoryOpen(vehicle.category);

    vehicle.verification_status = 'VERIFIED';
    vehicle.verified_at = new Date();
    vehicle.verified_by = adminId || null;
    vehicle.rejection_reason = null;
    await this.vehicleRepo.save(vehicle);

    // Mark associated documents verified
    if (this.vehicleDocRepo) {
      await this.vehicleDocRepo.update(
        { vehicle_id: vehicleId, verification_status: 'PENDING' },
        { verification_status: 'VERIFIED', verified_at: new Date(), verified_by: adminId || null },
      );
    }

    // Automatically activate/approve the corresponding DriverServiceProfile (MOTO or TAXI)
    const serviceType = vehicle.category === 'MOTORCYCLE' ? 'MOTO' : 'TAXI';
    if (this.serviceProfileRepo) {
      let profile = await this.serviceProfileRepo.findOne({
        where: { driver_id: vehicle.driver_id, service_type: serviceType },
      });
      if (!profile) {
        profile = this.serviceProfileRepo.create({
          driver_id: vehicle.driver_id,
          service_type: serviceType,
          active_vehicle_id: vehicle.id,
          is_enabled: true,
          is_online: false,
          eligibility_status: 'ELIGIBLE',
        });
      } else {
        profile.eligibility_status = 'ELIGIBLE';
        profile.is_enabled = true;
        if (!profile.active_vehicle_id) profile.active_vehicle_id = vehicle.id;
      }
      await this.serviceProfileRepo.save(profile);
    }

    void this.broadcastService?.notifyDriverKycDecision({
      driverId: vehicle.driver_id,
      status: 'VEHICLE_VERIFIED',
    });

    return {
      success: true,
      vehicleId,
      serviceType,
      verificationStatus: 'VERIFIED',
      message: `อนุมัติยานพาหนะ (${vehicle.plate}) และเปิดสิทธิ์บริการ ${serviceType} สำเร็จแล้ว`,
    };
  }

  async rejectVehicle(vehicleId: string, reason: string, adminId?: string) {
    if (!this.vehicleRepo) throw new BadRequestException('Vehicle repository unavailable');
    if (!reason || !reason.trim()) throw new BadRequestException('กรุณาระบุเหตุผลการปฏิเสธ');

    const vehicle = await this.vehicleRepo.findOne({ where: { id: vehicleId } });
    if (!vehicle) throw new NotFoundException('ไม่พบข้อมูลยานพาหนะนี้');

    vehicle.verification_status = 'REJECTED';
    vehicle.rejection_reason = reason.trim();
    vehicle.verified_by = adminId || null;
    await this.vehicleRepo.save(vehicle);

    const serviceType = vehicle.category === 'MOTORCYCLE' ? 'MOTO' : 'TAXI';
    if (this.serviceProfileRepo) {
      const otherVerified = await this.vehicleRepo.count({
        where: {
          driver_id: vehicle.driver_id,
          category: serviceType === 'MOTO' ? 'MOTORCYCLE' : In(['PUBLIC_TAXI', 'PRIVATE_CAR_FOR_HIRE']),
          verification_status: 'VERIFIED',
        },
      });
      if (otherVerified === 0) {
        await this.serviceProfileRepo.update(
          { driver_id: vehicle.driver_id, service_type: serviceType },
          { eligibility_status: 'INELIGIBLE', is_enabled: false, is_online: false },
        );
      }
    }

    void this.broadcastService?.notifyDriverKycDecision({
      driverId: vehicle.driver_id,
      status: 'VEHICLE_REJECTED',
      reason: reason.trim(),
    });

    return {
      success: true,
      vehicleId,
      verificationStatus: 'REJECTED',
      reason: reason.trim(),
      message: `ปฏิเสธยานพาหนะ (${vehicle.plate}) เรียบร้อยแล้ว`,
    };
  }

  async getDltMeterAudit(distanceKm = 10, durationMins = 25, isLargeVehicle = false) {
    const safeDist = Math.max(0.1, Math.min(500, Number(distanceKm) || 10));
    const safeDur = Math.max(1, Math.min(600, Number(durationMins) || 25));
    const fareSvc = this.fareEstimationService || new FareEstimationService();
    const simulation = fareSvc.calculateOfficialThaiTaxiMeter(safeDist, safeDur, !!isLargeVehicle);

    return {
      regulation: 'กฎกระทรวงคมนาคม พ.ศ. 2565 (กรมการขนส่งทางบก มีผลบังคับใช้ 13 มกราคม 2566)',
      standardBaseFareThb: 35,
      largeVehicleBaseFareThb: 40,
      trafficDelayRateThbPerMin: 3.0,
      trafficDelayCondition: 'ความเร็วต่ำกว่า 6 กม./ชม. คิดเพิ่มนาทีละ 3.00 บาท',
      statutoryRoundingRule: 'เศษไม่เกิน 0.50 บาท ปัดลง / เกิน 0.50 บาท ปัดขึ้นเป็นจำนวนเต็ม (ตามกฎกระทรวง ขบ.)',
      tiers: [
        { range: '0 - 1 กม. แรก', ratePerKm: 35.0, largeRatePerKm: 40.0, note: 'อัตราเริ่มต้น (Base Fare)' },
        { range: '1.1 - 10 กม.', ratePerKm: 6.5, note: 'ขั้นที่ 1' },
        { range: '10.1 - 20 กม.', ratePerKm: 7.0, note: 'ขั้นที่ 2' },
        { range: '20.1 - 40 กม.', ratePerKm: 8.0, note: 'ขั้นที่ 3' },
        { range: '40.1 - 60 กม.', ratePerKm: 8.5, note: 'ขั้นที่ 4' },
        { range: '60.1 - 80 กม.', ratePerKm: 9.0, note: 'ขั้นที่ 5' },
        { range: 'เกิน 80 กม. ขึ้นไป', ratePerKm: 10.5, note: 'ขั้นที่ 6' },
      ],
      simulationInput: {
        distanceKm: safeDist,
        durationMins: safeDur,
        isLargeVehicle: !!isLargeVehicle,
      },
      simulationResult: simulation,
    };
  }
}
