import { PassengerPassService } from './passenger-pass.service';
import {
  Injectable,
  BadRequestException,
  NotFoundException,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { CreditService } from './credit.service';
import { BroadcastService } from './broadcast.service';

export interface SupportTicketRecord {
  id: string;
  ticketNo: string;
  reporterId: string;
  reporterRole: 'PASSENGER' | 'DRIVER' | 'ADMIN';
  tripId?: string;
  category: string;
  priority: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
  subject: string;
  description: string;
  status: 'OPEN' | 'INVESTIGATING' | 'RESOLVED' | 'REJECTED';
  assignedTo?: string;
  resolutionNote?: string;
  refundedPoints: number;
  resolvedAt?: string;
  createdAt: string;
  updatedAt: string;
}

@Injectable()
export class SupportGovernanceService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SupportGovernanceService.name);
  private ticketsFallback: SupportTicketRecord[] = [];
  private speedAnomalies: Array<{
    id: string;
    driverId: string;
    speedKmh: number;
    fromLat: number;
    fromLng: number;
    toLat: number;
    toLng: number;
    timestamp: string;
  }> = [];
  private lastDriverPos = new Map<string, { lat: number; lng: number; ts: number }>();
  private sweepTimer: NodeJS.Timeout | null = null;

  constructor(
    @Optional() private readonly dataSource?: DataSource,
    @Optional() private readonly creditService?: CreditService,
    @Optional() private readonly broadcastService?: BroadcastService,
    @Optional() private readonly passService?: PassengerPassService,
  ) {}

  async onModuleInit() {
    // Run initial automated DLT tax & compulsory insurance expiry sweep, then every 6 hours
    void this.runDltComplianceSweep().catch(() => {});
    this.sweepTimer = setInterval(() => {
      void this.runDltComplianceSweep().catch(() => {});
    }, 6 * 60 * 60 * 1000);
    if (this.sweepTimer.unref) this.sweepTimer.unref();
  }

  onModuleDestroy() {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
  }

  // --- 1. CS HELPDESK TICKETS & DISPUTES ---

  async createTicket(dto: {
    reporterId: string;
    reporterRole?: 'PASSENGER' | 'DRIVER' | 'ADMIN';
    tripId?: string;
    category?: string;
    priority?: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
    subject: string;
    description?: string;
  }): Promise<SupportTicketRecord> {
    const subject = String(dto.subject || '').trim();
    if (!subject) throw new BadRequestException('กรุณาระบุหัวข้อปัญหาที่ต้องการแจ้ง');

    const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const ticketNo = `TKT-${datePart}-${Math.floor(1000 + Math.random() * 9000)}`;
    const priority = dto.priority || (dto.category === 'SAFETY' || dto.category === 'OVERCHARGE' ? 'HIGH' : 'MEDIUM');

    let id = `local-${Date.now()}`;
    if (this.dataSource) {
      try {
        const rows = await this.dataSource.query(
          `INSERT INTO support_tickets
             (ticket_no, reporter_id, reporter_role, trip_id, category, priority, subject, description, status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'OPEN')
           RETURNING id, created_at, updated_at`,
          [
            ticketNo,
            dto.reporterId || 'UNKNOWN',
            dto.reporterRole || 'PASSENGER',
            dto.tripId || null,
            dto.category || 'GENERAL',
            priority,
            subject,
            dto.description || '',
          ],
        );
        if (rows?.[0]?.id) id = rows[0].id;
      } catch (err: any) {
        this.logger.warn(`Fallback ticket storage used: ${err?.message}`);
      }
    }

    const record: SupportTicketRecord = {
      id,
      ticketNo,
      reporterId: dto.reporterId || 'UNKNOWN',
      reporterRole: dto.reporterRole || 'PASSENGER',
      tripId: dto.tripId,
      category: dto.category || 'GENERAL',
      priority,
      subject,
      description: dto.description || '',
      status: 'OPEN',
      refundedPoints: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    this.ticketsFallback.unshift(record);
    return record;
  }

  async listTickets(filters: { status?: string; priority?: string; search?: string } = {}): Promise<SupportTicketRecord[]> {
    if (this.dataSource) {
      try {
        const params: any[] = [];
        const conds: string[] = [];
        if (filters.status && filters.status !== 'ALL') {
          params.push(filters.status);
          conds.push(`status = $${params.length}`);
        }
        if (filters.priority && filters.priority !== 'ALL') {
          params.push(filters.priority);
          conds.push(`priority = $${params.length}`);
        }
        if (filters.search && filters.search.trim()) {
          params.push(`%${filters.search.trim()}%`);
          conds.push(`(ticket_no ILIKE $${params.length} OR subject ILIKE $${params.length} OR reporter_id ILIKE $${params.length})`);
        }
        const whereSql = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
        const rows = await this.dataSource.query(
          `SELECT * FROM support_tickets ${whereSql} ORDER BY created_at DESC LIMIT 100`,
          params,
        );
        if (Array.isArray(rows)) {
          return rows.map((r: any) => ({
            id: r.id,
            ticketNo: r.ticket_no,
            reporterId: r.reporter_id,
            reporterRole: r.reporter_role,
            tripId: r.trip_id || undefined,
            category: r.category,
            priority: r.priority,
            subject: r.subject,
            description: r.description || '',
            status: r.status,
            assignedTo: r.assigned_to || undefined,
            resolutionNote: r.resolution_note || undefined,
            refundedPoints: Number(r.refunded_points) || 0,
            resolvedAt: r.resolved_at ? new Date(r.resolved_at).toISOString() : undefined,
            createdAt: r.created_at ? new Date(r.created_at).toISOString() : new Date().toISOString(),
            updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : new Date().toISOString(),
          }));
        }
      } catch {}
    }
    return this.ticketsFallback;
  }

  async resolveTicket(
    ticketId: string,
    dto: {
      status: 'INVESTIGATING' | 'RESOLVED' | 'REJECTED';
      resolutionNote: string;
      refundPoints?: number;
      compensationDays?: number;
      passengerId?: string;
      adminActor: string;
    },
  ) {
    if (dto.compensationDays && dto.compensationDays > 0) {
      dto = { ...dto, resolutionNote: await this.compensateDays(ticketId, dto.compensationDays, dto.resolutionNote, dto.adminActor) };
    }
    let refunded = 0;
    if (dto.refundPoints && dto.refundPoints > 0 && dto.passengerId && this.creditService) {
      const ticketRow = this.dataSource
        ? await this.dataSource
            .query(`SELECT trip_id FROM support_tickets WHERE id::text = $1 OR ticket_no = $1 LIMIT 1`, [ticketId])
            .catch(() => [])
        : [];
      const tripId = ticketRow?.[0]?.trip_id || undefined;
      await this.creditService.adminRefundPoints({
        passengerId: dto.passengerId,
        tripId,
        points: Number(dto.refundPoints),
        reason: `แก้ไขเคสซัพพอร์ต ${ticketId}: ${dto.resolutionNote}`,
        adminActor: dto.adminActor,
      });
      refunded = Number(dto.refundPoints);
    }

    if (this.dataSource) {
      try {
        const result = await this.dataSource.query(
          `UPDATE support_tickets
           SET status = $2::varchar,
               assigned_to = $3,
               resolution_note = $4,
               refunded_points = refunded_points + $5,
               resolved_at = CASE WHEN $2::varchar IN ('RESOLVED', 'REJECTED') THEN NOW() ELSE resolved_at END,
               updated_at = NOW()
           WHERE id::text = $1 OR ticket_no = $1
           RETURNING *`,
          [ticketId, dto.status, dto.adminActor, dto.resolutionNote || '', refunded],
        );
        const rows = Array.isArray(result?.[0]) ? result[0] : result; // TypeORM returns [rows, count] for UPDATE
        if (rows?.length) {
          return {
            success: true,
            ticketNo: rows[0].ticket_no,
            status: rows[0].status,
            refundedPoints: Number(rows[0].refunded_points) || 0,
            message: `อัปเดตเคส ${rows[0].ticket_no} เป็น ${dto.status} สำเร็จ`,
          };
        }
      } catch {}
    }

    const mem = this.ticketsFallback.find((t) => t.id === ticketId || t.ticketNo === ticketId);
    if (!mem) throw new NotFoundException(`ไม่พบตั๋วซัพพอร์ตรหัส ${ticketId}`);
    mem.status = dto.status;
    mem.assignedTo = dto.adminActor;
    mem.resolutionNote = dto.resolutionNote;
    mem.refundedPoints += refunded;
    mem.updatedAt = new Date().toISOString();
    return { success: true, ticketNo: mem.ticketNo, status: mem.status, refundedPoints: mem.refundedPoints };
  }

  /** Pass days for the passenger who reported the case; the reporter comes from the ticket, one grant per ticket. */
  private async compensateDays(ticketId: string, days: number, note: string, actor: string): Promise<string> {
    const [ticket] = (await this.dataSource?.query(
      `SELECT ticket_no, reporter_id, reporter_role FROM support_tickets WHERE id::text = $1 OR ticket_no = $1 LIMIT 1`,
      [ticketId],
    )) ?? [];
    if (!ticket || ticket.reporter_role !== 'PASSENGER' || !this.passService) {
      throw new BadRequestException('ชดเชยวันใช้งานได้เฉพาะเคสที่ผู้โดยสารเป็นผู้แจ้ง');
    }
    if (!/^[0-9a-f-]{36}$/i.test(String(ticket.reporter_id))) {
      throw new BadRequestException('เคสนี้ไม่ได้ผูกกับบัญชีผู้โดยสาร กรุณาเพิ่มวันจากหน้าทำเนียบผู้ใช้');
    }
    const { applied } = await this.passService.adminAdjustDays({
      passengerId: ticket.reporter_id,
      days,
      reason: `เคส ${ticket.ticket_no}: ${note || 'ชดเชย'}`,
      actor,
      referenceId: `ADM-TICKET-${ticket.ticket_no}`,
    });
    if (!applied) throw new BadRequestException('เคสนี้ชดเชยวันใช้งานไปแล้ว');
    return `${note || ''} (ชดเชย ${days} วัน)`.trim();
  }

  // --- 2. TRIP TIMELINE REPLAY & CHAT INSPECTOR (PDPA AUDITED) ---

  async inspectTripTimeline(tripId: string) {
    if (!this.dataSource) throw new BadRequestException('Database unavailable');
    const tripRows = await this.dataSource.query(`SELECT * FROM trips WHERE id::text = $1 LIMIT 1`, [tripId]);
    if (!tripRows?.length) {
      throw new NotFoundException(`ไม่พบข้อมูลการเดินทางรหัส ${tripId}`);
    }
    const t = tripRows[0];

    const [paxRows, drvRows, chatRows, walletRows] = await Promise.all([
      t.passenger_id
        ? this.dataSource.query(`SELECT id, name, phone, points_balance, account_status FROM passengers WHERE id = $1`, [t.passenger_id]).catch(() => [])
        : Promise.resolve([]),
      t.driver_id
        ? this.dataSource.query(`SELECT id, name, phone, plate, station_id, rating, current_status FROM drivers WHERE id = $1`, [t.driver_id]).catch(() => [])
        : Promise.resolve([]),
      this.dataSource
        .query(`SELECT id, sender_id, sender_role, message, created_at FROM chat_messages WHERE trip_id = $1 ORDER BY created_at ASC`, [t.id])
        .catch(() => []),
      this.dataSource
        .query(`SELECT id, type, point_change, reference_id, note, created_at FROM wallet_transactions WHERE trip_id = $1 ORDER BY created_at ASC`, [t.id])
        .catch(() => []),
    ]);

    const timeline: Array<{ stage: string; timestamp: string; detail: string }> = [];
    if (t.requested_at) timeline.push({ stage: 'REQUESTED', timestamp: t.requested_at, detail: `ผู้โดยสารกดเรียกรถ (${t.service_type || 'MOTO'})` });
    if (t.accepted_at) timeline.push({ stage: 'ACCEPTED', timestamp: t.accepted_at, detail: `คนขับรับงาน` });
    if (t.arrived_at) timeline.push({ stage: 'DRIVER_ARRIVED', timestamp: t.arrived_at, detail: `ถึงจุดรับ (${t.arrival_verification_status || 'UNVERIFIED'})` });
    if (t.started_at) timeline.push({ stage: 'IN_PROGRESS', timestamp: t.started_at, detail: 'เริ่มออกเดินทาง' });
    if (t.completed_at) timeline.push({ stage: 'COMPLETED', timestamp: t.completed_at, detail: `จบงาน (ค่าโดยสาร ฿${t.fare} คนขับรับ 100%)` });
    if (t.cancelled_at) timeline.push({ stage: 'CANCELLED', timestamp: t.cancelled_at, detail: `ยกเลิก: ${t.cancel_reason || '-'}` });

    return {
      trip: {
        id: t.id,
        serviceType: t.service_type || 'MOTO',
        status: t.status,
        pickupAddress: t.pickup_address,
        destAddress: t.dest_address,
        pickupLat: t.pickup_lat,
        pickupLng: t.pickup_lng,
        destLat: t.dest_lat,
        destLng: t.dest_lng,
        distanceKm: Number(t.distance_km) || 0,
        fare: Number(t.fare) || 0,
        creditsUsed: Number(t.credits_used) || 0,
        passengerRating: t.passenger_rating,
        passengerNote: t.passenger_note,
      },
      passenger: paxRows?.[0] || null,
      driver: drvRows?.[0] || null,
      timeline,
      chatTranscript: chatRows || [],
      financialEntries: walletRows || [],
    };
  }

  // --- 3. PASSENGER ACCOUNT GOVERNANCE (ACTIVE / SUSPENDED / BANNED) ---

  async updatePassengerAccountStatus(passengerId: string, status: 'ACTIVE' | 'SUSPENDED' | 'BANNED', reason?: string) {
    if (!['ACTIVE', 'SUSPENDED', 'BANNED'].includes(status)) {
      throw new BadRequestException('สถานะบัญชีผู้โดยสารไม่ถูกต้อง');
    }
    if (!this.dataSource) throw new BadRequestException('Database unavailable');

    const rows = await this.dataSource.query(
      `UPDATE passengers
       SET account_status = $2,
           suspension_reason = $3,
           updated_at = NOW()
       WHERE id = $1
       RETURNING id, name, phone, account_status, suspension_reason`,
      [passengerId, status, status === 'ACTIVE' ? null : reason || 'ระงับโดยผู้ดูแลระบบ'],
    );
    if (!rows?.length) throw new NotFoundException('ไม่พบข้อมูลผู้โดยสาร');

    // Revoke active refresh tokens if suspended/banned
    if (status !== 'ACTIVE') {
      try {
        await this.dataSource.query(
          `UPDATE refresh_tokens SET is_revoked = TRUE WHERE user_id = $1 AND user_type = 'PASSENGER'`,
          [passengerId],
        );
      } catch {}
    }

    return {
      success: true,
      passenger: rows[0],
      message:
        status === 'ACTIVE'
          ? `ปลดระงับบัญชีผู้โดยสาร ${rows[0].name} สำเร็จ`
          : `เปลี่ยนสถานะบัญชีผู้โดยสาร ${rows[0].name} เป็น ${status} สำเร็จ`,
    };
  }

  // --- 4. AUTOMATED DLT VEHICLE TAX & INSURANCE EXPIRY SWEEP ---

  async runDltComplianceSweep() {
    if (!this.dataSource) {
      return { expiredVehiclesLocked: 0, expiringSoonCount: 0, expiredVehicles: [], expiringSoonVehicles: [] };
    }

    try {
      const expiredRows = await this.dataSource.query(
        `SELECT v.id, v.driver_id, v.plate, v.category, v.tax_expiry_date, v.insurance_expiry_date, d.name AS driver_name, d.phone
         FROM driver_vehicles v
         LEFT JOIN drivers d ON d.id = v.driver_id
         WHERE v.verification_status = 'VERIFIED'
           AND (
             (v.tax_expiry_date IS NOT NULL AND v.tax_expiry_date < CURRENT_DATE)
             OR (v.insurance_expiry_date IS NOT NULL AND v.insurance_expiry_date < CURRENT_DATE)
           )`,
      );

      let lockedCount = 0;
      for (const v of expiredRows) {
        const svcType = v.category === 'MOTORCYCLE' ? 'MOTO' : 'TAXI';
        await this.dataSource.query(
          `UPDATE driver_service_profiles
           SET eligibility_status = 'INELIGIBLE', is_enabled = FALSE, is_online = FALSE, updated_at = NOW()
           WHERE driver_id = $1 AND service_type = $2 AND active_vehicle_id = $3`,
          [v.driver_id, svcType, v.id],
        );
        lockedCount++;
        void this.broadcastService?.notifyDriverKycDecision({
          driverId: v.driver_id,
          phone: v.phone,
          status: 'VEHICLE_REJECTED',
          reason: `ภาษีรถยนต์หรือ พ.ร.บ. ทะเบียน ${v.plate} หมดอายุ ระบบระงับการรับงานอัตโนมัติตามเกณฑ์ ขบ.`,
        });
      }

      const expiringSoonRows = await this.dataSource.query(
        `SELECT v.id, v.driver_id, v.plate, v.category, v.tax_expiry_date, v.insurance_expiry_date, d.name AS driver_name, d.phone
         FROM driver_vehicles v
         LEFT JOIN drivers d ON d.id = v.driver_id
         WHERE v.verification_status = 'VERIFIED'
           AND (
             (v.tax_expiry_date >= CURRENT_DATE AND v.tax_expiry_date <= CURRENT_DATE + INTERVAL '30 days')
             OR (v.insurance_expiry_date >= CURRENT_DATE AND v.insurance_expiry_date <= CURRENT_DATE + INTERVAL '30 days')
           )`,
      );

      if (lockedCount > 0) {
        this.logger.warn(`DLT Auto-Compliance Sweep locked ${lockedCount} expired vehicles.`);
      }

      return {
        sweptAt: new Date().toISOString(),
        expiredVehiclesLocked: lockedCount,
        expiringSoonCount: expiringSoonRows.length,
        expiredVehicles: expiredRows,
        expiringSoonVehicles: expiringSoonRows,
      };
    } catch (err: any) {
      return {
        sweptAt: new Date().toISOString(),
        expiredVehiclesLocked: 0,
        expiringSoonCount: 0,
        expiredVehicles: [],
        expiringSoonVehicles: [],
        note: err?.message,
      };
    }
  }

  // --- 5. GPS SPOOFING / VELOCITY TELEPORT DETECTION ---

  recordDriverPingAndDetectTeleport(driverId: string, lat: number, lng: number, nowMs = Date.now()) {
    const prev = this.lastDriverPos.get(driverId);
    this.lastDriverPos.set(driverId, { lat, lng, ts: nowMs });
    if (!prev) return null;

    const dtHours = (nowMs - prev.ts) / 3600000;
    if (dtHours <= 0 || dtHours > 0.5) return null;

    const R = 6371;
    const dLat = ((lat - prev.lat) * Math.PI) / 180;
    const dLon = ((lng - prev.lng) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos((prev.lat * Math.PI) / 180) * Math.cos((lat * Math.PI) / 180) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const distKm = R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    const speedKmh = distKm / dtHours;

    if (distKm > 1.0 && speedKmh > 165) {
      const anomaly = {
        id: `ANOM-GPS-${driverId.slice(0, 6)}-${nowMs}`,
        driverId,
        speedKmh: Math.round(speedKmh),
        fromLat: prev.lat,
        fromLng: prev.lng,
        toLat: lat,
        toLng: lng,
        timestamp: new Date(nowMs).toISOString(),
      };
      this.speedAnomalies.unshift(anomaly);
      if (this.speedAnomalies.length > 100) this.speedAnomalies.pop();
      return anomaly;
    }
    return null;
  }

  getSpeedAnomalies() {
    return [...this.speedAnomalies];
  }
}
