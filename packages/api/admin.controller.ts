import { Controller, Post, Get, Delete, Body, Query, Param, Req, UseGuards, Optional, ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { AdminService } from './admin.service';
import { PromotionService } from './promotion.service';
import { DriverService } from './driver.service';
import { AuthService } from './auth/auth.service';
import { AdminAuthService, ADMIN_ROLES } from './auth/admin-auth.service';
import { SosService } from './sos.service';
import { ServiceZoneService, GeoRolloutMode } from './service-zone.service';
import { CreditService } from './credit.service';
import { BroadcastService } from './broadcast.service';
import { SupportGovernanceService } from './support-governance.service';
import { RouteDeviationService } from './route-deviation.service';
import {
  OverrideQueueDto,
  DateRangeDto,
  DailyCloseDto,
  CreateInviteCodeDto,
  AdminRefundDto,
  AdminPaymentRefundDto,
  AdminAdjustPointsDto,
  UpdatePassengerStatusDto,
  ResolveSupportTicketDto,
  CreateAdminStaffDto,
  UpdateAdminStaffDto,
  SetOtpProviderDto,
} from './dtos';
import { AuthGuard, RolesGuard } from './common/guards';
import { Roles } from './common/decorators';
import { AuditLogService, AdminAction } from './common/audit-log.service';
import { OtpProviderService } from './common/otp-provider.service';
import { PassengerService } from './passenger.service';

@Controller('admin')
@UseGuards(AuthGuard, RolesGuard)
export class AdminController {
  constructor(
    private readonly adminService: AdminService,
    private readonly promotionService: PromotionService,
    private readonly driverService: DriverService,
    private readonly passengerService: PassengerService,
    private readonly auditLogService: AuditLogService,
    private readonly authService: AuthService,
    private readonly sosService: SosService,
    @Optional()
    private readonly serviceZoneService?: ServiceZoneService,
    @Optional()
    private readonly creditService?: CreditService,
    @Optional()
    private readonly broadcastService?: BroadcastService,
    @Optional()
    private readonly supportService?: SupportGovernanceService,
    @Optional()
    private readonly adminAuthService?: AdminAuthService,
    @Optional()
    private readonly routeDeviationService?: RouteDeviationService,
    @Optional()
    private readonly otpProviderService?: OtpProviderService,
  ) {}

  private actorRole(req: any): string {
    return req.user?.role || req.user?.roles?.[0] || 'ADMIN';
  }

  // --- Queue & Station Operations (Jurisdiction Scoped for REGIONAL_ADMIN / WIN_LEADER) ---

  @Get('queue')
  @Roles('ADMIN', 'OPERATIONS', 'REGIONAL_ADMIN', 'WIN_LEADER', 'SUPPORT', 'AUDITOR', 'SUPER_ADMIN')
  async getQueue(@Query('winId') winId: string) {
    return this.adminService.getQueue(winId);
  }

  @Post('override')
  @Roles('ADMIN', 'OPERATIONS', 'REGIONAL_ADMIN', 'WIN_LEADER', 'SUPER_ADMIN')
  async overrideQueue(@Body() body: OverrideQueueDto, @Req() req: any) {
    if (this.adminAuthService) {
      await this.adminAuthService.enforceJurisdiction(req.user?.id, this.actorRole(req), { stationId: body.winId });
    }
    const result = await this.adminService.overrideQueue(body);

    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: this.actorRole(req),
      action: AdminAction.QUEUE_OVERRIDE,
      resourceType: 'QUEUE',
      resourceId: body.winId,
      metadata: { driverId: body.driverId, ...body },
      ipAddress: req.ip,
    });

    return result;
  }

  @Get('report')
  @Roles(...ADMIN_ROLES)
  async getReport(@Query() query: DateRangeDto) {
    return this.adminService.getReport(query.startDate, query.endDate);
  }

  @Get('financial-stats')
  @Roles('ADMIN', 'FINANCE', 'AUDITOR', 'MARKETING', 'SUPER_ADMIN')
  async getFinancialStats() {
    return this.adminService.getFinancialStats();
  }

  @Get('ai-summary')
  @Roles('ADMIN', 'OPERATIONS', 'FINANCE', 'MARKETING', 'SUPER_ADMIN')
  async getAiSummary() {
    return this.adminService.getAiSummary();
  }

  @Post('daily-close')
  @Roles('ADMIN', 'FINANCE', 'SUPER_ADMIN')
  async performDailyClose(@Body() body: DailyCloseDto, @Req() req: any) {
    const result = await this.adminService.performDailyClose(body);

    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: this.actorRole(req),
      action: AdminAction.DAILY_CLOSE,
      resourceType: 'FINANCE',
      resourceId: body.date,
      metadata: { confirmedBy: body.confirmedBy },
      ipAddress: req.ip,
    });

    return result;
  }

  @Post('analyze-promotions')
  @Roles('ADMIN', 'MARKETING', 'FINANCE', 'SUPER_ADMIN')
  async analyzePromotions() {
    return this.promotionService.analyzePromotions();
  }

  // --- Share Event Tracking ---

  @Post('promotions/share-event')
  @Roles('ADMIN', 'MARKETING', 'SUPER_ADMIN')
  async trackShareEvent(
    @Body() body: {
      sharerId: string;
      shareeId: string;
      shareeRole: 'PASSENGER' | 'DRIVER';
      shareType: 'TRIP' | 'RECRUIT';
    },
    @Req() req: any
  ) {
    const result = await this.passengerService.addSharePoints(
      body.sharerId,
      body.shareeId,
      body.shareeRole,
      body.shareType
    );

    // บันทึกการกระทำของแอดมินลง Log
    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: this.actorRole(req),
      action: AdminAction.SHARE_EVENT,
      resourceType: 'PROMOTION',
      resourceId: `${body.sharerId}:${body.shareType}`,
      metadata: {
        sharerId: body.sharerId,
        shareeId: body.shareeId,
        shareType: body.shareType,
        shareeRole: body.shareeRole,
      },
      ipAddress: req.ip,
    });

    return {
      success: true,
      message: 'บันทึกเหตุการณ์การแชร์สำเร็จ',
      shareResult: result,
    };
  }

  // --- Invite Code Management ---

  @Post('invite-codes')
  @Roles('ADMIN', 'OPERATIONS', 'REGIONAL_ADMIN', 'MARKETING', 'WIN_LEADER', 'SUPER_ADMIN')
  async createInviteCode(@Body() body: CreateInviteCodeDto, @Req() req: any) {
    if (this.adminAuthService && body?.winId) {
      await this.adminAuthService.enforceJurisdiction(req.user?.id, this.actorRole(req), { stationId: body.winId });
    }
    return this.driverService.createInviteCode(body);
  }

  @Get('invite-codes')
  @Roles('ADMIN', 'OPERATIONS', 'REGIONAL_ADMIN', 'MARKETING', 'SUPPORT', 'WIN_LEADER', 'SUPER_ADMIN')
  async getInviteCodes() {
    return this.driverService.getAllInviteCodes();
  }

  // --- Driver & Passenger Directory Management ---

  @Get('drivers')
  @Roles('ADMIN', 'OPERATIONS', 'REGIONAL_ADMIN', 'WIN_LEADER', 'SAFETY', 'SECURITY', 'SUPPORT', 'MARKETING', 'AUDITOR', 'SUPER_ADMIN')
  async getAllDrivers(
    @Query('search') search?: string,
    @Query('status') status?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.adminService.getAllDrivers({
      search,
      status,
      page: page ? parseInt(page, 10) : 1,
      limit: limit ? parseInt(limit, 10) : 20,
    });
  }

  @Post('drivers/status')
  @Roles('ADMIN', 'OPERATIONS', 'SAFETY', 'SECURITY', 'REGIONAL_ADMIN', 'SUPER_ADMIN')
  async updateDriverStatus(
    @Body() body: { driverId: string; status: string },
    @Req() req: any,
  ) {
    const result = await this.adminService.updateDriverStatus(body.driverId, body.status);

    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: this.actorRole(req),
      action: AdminAction.DRIVER_SUSPENDED,
      resourceType: 'DRIVER',
      resourceId: body.driverId,
      metadata: { newStatus: body.status },
      ipAddress: req.ip,
    });

    return result;
  }

  @Post('drivers/vest-number')
  @Roles('ADMIN', 'OPERATIONS', 'SAFETY', 'SECURITY', 'REGIONAL_ADMIN', 'SUPER_ADMIN')
  async updateDriverVestNumber(@Body() body: { driverId: string; vestNumber: string }, @Req() req: any) {
    const result = await this.adminService.updateDriverVestNumber(body.driverId, body.vestNumber);
    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: this.actorRole(req),
      action: AdminAction.DRIVER_UPDATED,
      resourceType: 'DRIVER',
      resourceId: body.driverId,
      metadata: { field: 'vest_number', from: result.previous, to: result.vestNumber },
      ipAddress: req.ip,
    });
    return { success: true, vestNumber: result.vestNumber };
  }

  @Get('passengers')
  @Roles('ADMIN', 'OPERATIONS', 'REGIONAL_ADMIN', 'SUPPORT', 'MARKETING', 'FINANCE', 'SAFETY', 'AUDITOR', 'SUPER_ADMIN')
  async getAllPassengers(
    @Query('search') search?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.adminService.getAllPassengers({
      search,
      page: page ? parseInt(page, 10) : 1,
      limit: limit ? parseInt(limit, 10) : 20,
    });
  }

  @Post('passengers/adjust-points')
  @Roles('ADMIN', 'FINANCE', 'SUPPORT', 'MARKETING', 'SUPER_ADMIN')
  async adjustPassengerPoints(
    @Body() body: AdminAdjustPointsDto,
    @Req() req: any,
  ) {
    const actor = req.user?.username || req.user?.id || 'ADMIN';
    const result = await this.adminService.adjustPassengerPoints(
      body.passengerId,
      body.pointsDelta,
      body.reason,
      actor,
    );

    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: this.actorRole(req),
      action: AdminAction.POINT_ADJUSTMENT,
      resourceType: 'PASSENGER',
      resourceId: body.passengerId,
      metadata: { pointsDelta: body.pointsDelta, reason: body.reason },
      ipAddress: req.ip,
    });

    return result;
  }

  @Post('passengers/status')
  @Roles('ADMIN', 'OPERATIONS', 'SAFETY', 'SECURITY', 'SUPPORT', 'SUPER_ADMIN')
  async updatePassengerStatus(
    @Body() body: UpdatePassengerStatusDto,
    @Req() req: any,
  ) {
    const result = await this.supportService.updatePassengerAccountStatus(body.passengerId, body.status, body.reason);
    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: this.actorRole(req),
      action: AdminAction.DRIVER_SUSPENDED,
      resourceType: 'PASSENGER',
      resourceId: body.passengerId,
      metadata: { status: body.status, reason: body.reason },
      ipAddress: req.ip,
    });
    return result;
  }

  // --- Active Win Queues & Live Fleet War Room ---

  @Get('queues/active')
  @Roles('ADMIN', 'OPERATIONS', 'REGIONAL_ADMIN', 'WIN_LEADER', 'SUPPORT', 'AUDITOR', 'SUPER_ADMIN')
  async getActiveQueues() {
    return this.adminService.getActiveQueues();
  }

  @Get('fleet/live')
  @Roles('ADMIN', 'OPERATIONS', 'REGIONAL_ADMIN', 'SAFETY', 'SECURITY', 'SUPPORT', 'SUPER_ADMIN')
  async getLiveFleet() {
    return this.adminService.getLiveFleet();
  }

  private async assertTripJurisdiction(tripId: string, req: any): Promise<void> {
    const role = this.actorRole(req);
    if (!this.adminAuthService || !['REGIONAL_ADMIN', 'WIN_LEADER'].includes(role)) return;
    const inspect: any =
      typeof (this.adminService as any)?.getTripJurisdiction === 'function'
        ? await (this.adminService as any).getTripJurisdiction(tripId).catch(() => null)
        : typeof this.supportService?.inspectTripTimeline === 'function'
          ? await this.supportService.inspectTripTimeline(tripId).catch(() => null)
          : null;
    if (inspect) {
      await this.adminAuthService.enforceJurisdiction(req.user?.id, role, {
        province: inspect?.province || inspect?.trip?.province || inspect?.station?.province,
        stationId: inspect?.stationId || inspect?.driver?.station_id || inspect?.station?.id,
      });
    }
  }

  @Post('trips/:tripId/cancel')
  @Roles('ADMIN', 'OPERATIONS', 'SAFETY', 'SUPPORT', 'REGIONAL_ADMIN', 'SUPER_ADMIN')
  async cancelTripByAdmin(
    @Param('tripId') tripId: string,
    @Body() body: { reason?: string },
    @Req() req: any,
  ) {
    await this.assertTripJurisdiction(tripId, req);
    const actor = req.user?.username || req.user?.id || 'ADMIN';
    const result = await this.adminService.cancelTripByAdmin(tripId, body?.reason || 'ยกเลิกโดยศูนย์ควบคุม', actor);

    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: this.actorRole(req),
      action: AdminAction.QUEUE_OVERRIDE,
      resourceType: 'TRIP',
      resourceId: tripId,
      metadata: { reason: body?.reason, refundedPoints: result.refundedPoints },
      ipAddress: req.ip,
    });

    return result;
  }

  @Post('trips/:tripId/complete')
  @Roles('ADMIN', 'OPERATIONS', 'SUPPORT', 'REGIONAL_ADMIN', 'SUPER_ADMIN')
  async completeTripByAdmin(@Param('tripId') tripId: string, @Req() req: any) {
    await this.assertTripJurisdiction(tripId, req);
    const actor = req.user?.username || req.user?.id || 'ADMIN';
    const result = await this.adminService.completeTripByAdmin(tripId, actor);

    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: this.actorRole(req),
      action: AdminAction.QUEUE_OVERRIDE,
      resourceType: 'TRIP',
      resourceId: tripId,
      metadata: { action: 'FORCE_COMPLETE' },
      ipAddress: req.ip,
    });

    return result;
  }

  @Post('trips/:tripId/assign')
  @Roles('ADMIN', 'OPERATIONS', 'REGIONAL_ADMIN', 'SUPER_ADMIN')
  async assignTripByAdmin(
    @Param('tripId') tripId: string,
    @Body() body: { driverId: string },
    @Req() req: any,
  ) {
    await this.assertTripJurisdiction(tripId, req);
    const result = await this.adminService.assignTripByAdmin(
      tripId,
      body?.driverId,
      req.user?.username || req.user?.id || 'ADMIN',
    );

    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: this.actorRole(req),
      action: AdminAction.QUEUE_OVERRIDE,
      resourceType: 'TRIP',
      resourceId: tripId,
      metadata: { action: 'MANUAL_DISPATCH', driverId: body?.driverId },
      ipAddress: req.ip,
    });

    return result;
  }

  @Get('trips/:tripId/inspect')
  @Roles('ADMIN', 'OPERATIONS', 'SAFETY', 'SECURITY', 'SUPPORT', 'AUDITOR', 'SUPER_ADMIN')
  async inspectTripTimeline(@Param('tripId') tripId: string, @Req() req: any) {
    const data = await this.supportService.inspectTripTimeline(tripId);
    // PDPA Mandatory Audit Log whenever an admin views trip chat/route replay
    await this.auditLogService.log(
      {
        actorId: req.user?.id,
        actorRole: this.actorRole(req),
        action: 'PDPA_TRIP_CHAT_INSPECTED',
        resourceType: 'TRIP',
        resourceId: tripId,
        metadata: { chatMessagesCount: data.chatTranscript?.length || 0 },
        ipAddress: req.ip,
      },
      { failClosed: true },
    );

    // Off-route / back-on-route audit trail for support teams.
    if (this.routeDeviationService) {
      try {
        return {
          ...data,
          routeEvents: await this.routeDeviationService.getRecentEvents(tripId, 50),
        };
      } catch {
        // Audit lookup must never block the inspection response.
      }
    }
    return data;
  }

  // --- Win Station & Geofence Management ---

  @Get('stations')
  @Roles(...ADMIN_ROLES)
  async getStations() {
    return this.adminService.getStations();
  }

  @Post('stations')
  @Roles('ADMIN', 'OPERATIONS', 'REGIONAL_ADMIN', 'WIN_LEADER', 'SUPER_ADMIN')
  async saveStation(
    @Body() body: { id: string; name: string; area?: string; province?: string; lat: number; lng: number; radius_m: number; isActive?: boolean },
    @Req() req: any,
  ) {
    if (this.adminAuthService) {
      await this.adminAuthService.enforceJurisdiction(req.user?.id, this.actorRole(req), {
        province: body.province || body.area,
        stationId: body.id,
      });
    }
    const result = await this.adminService.saveStation(body);

    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: this.actorRole(req),
      action: AdminAction.CONFIG_CHANGED,
      resourceType: 'STATION',
      resourceId: body.id,
      metadata: body,
      ipAddress: req.ip,
    });

    return result;
  }

  @Delete('stations/:id')
  @Roles('ADMIN', 'OPERATIONS', 'REGIONAL_ADMIN', 'SUPER_ADMIN')
  async deleteStation(@Param('id') id: string, @Req() req: any) {
    if (this.adminAuthService) {
      await this.adminAuthService.enforceJurisdiction(req.user?.id, this.actorRole(req), { stationId: id });
    }
    const result = await this.adminService.deleteStation(id);

    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: this.actorRole(req),
      action: AdminAction.CONFIG_CHANGED,
      resourceType: 'STATION',
      resourceId: id,
      metadata: { action: 'DELETE' },
      ipAddress: req.ip,
    });

    return result;
  }

  // --- SOS Alert & Trust & Safety Center ---

  @Get('sos')
  @Roles('ADMIN', 'OPERATIONS', 'SAFETY', 'SECURITY', 'SUPPORT', 'REGIONAL_ADMIN', 'AUDITOR', 'SUPER_ADMIN')
  async getSosEvents(@Query('status') status?: string) {
    return this.sosService.getAllEvents(status);
  }

  @Post('sos/:id/resolve')
  @Roles('ADMIN', 'OPERATIONS', 'SAFETY', 'SECURITY', 'SUPPORT', 'SUPER_ADMIN')
  async resolveSosEvent(
    @Param('id') eventId: string,
    @Body() body: { status?: 'RESOLVED' | 'FALSE_ALARM'; notes?: string },
    @Req() req: any,
  ) {
    const resolvedBy = req.user?.username || req.user?.id || 'admin';
    const result = await this.sosService.resolveEvent(eventId, resolvedBy, body?.status || 'RESOLVED');

    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: this.actorRole(req),
      action: AdminAction.QUEUE_OVERRIDE,
      resourceType: 'SOS_EVENT',
      resourceId: eventId,
      metadata: { status: body?.status, notes: body?.notes },
      ipAddress: req.ip,
    });

    return result;
  }

  @Get('fraud/anomalies')
  @Roles('ADMIN', 'OPERATIONS', 'SAFETY', 'SECURITY', 'SUPPORT', 'AUDITOR', 'SUPER_ADMIN')
  async getFraudAnomalies() {
    return this.adminService.getFraudAnomalies();
  }

  // --- Financial Ledger, Top-ups, Refunds & Reconciliation ---

  @Get('finance/ledger')
  @Roles('ADMIN', 'FINANCE', 'AUDITOR', 'MARKETING', 'SUPER_ADMIN')
  async getFinancialLedger(@Query('limit') limit?: string) {
    return this.adminService.getFinancialLedger(limit ? parseInt(limit, 10) : 50);
  }

  @Get('finance/topups')
  @Roles('ADMIN', 'FINANCE', 'AUDITOR', 'SUPPORT', 'SUPER_ADMIN')
  async getAdminTopups(@Query('status') status?: string, @Query('limit') limit?: string) {
    const items = await this.creditService?.listAdminTopups(status, limit ? parseInt(limit, 10) : 50);
    return { topups: items || [] };
  }

  /** Read-only. The payout bank account itself is changed only in the Stripe Dashboard, behind Stripe's own 2FA. */
  @Get('finance/stripe')
  @Roles('FINANCE', 'SUPER_ADMIN')
  async getStripeMoney() {
    return this.creditService.stripeOverview();
  }

  @Post('finance/topups/:paymentRef/verify')
  @Roles('ADMIN', 'FINANCE', 'SUPER_ADMIN')
  async verifyAdminTopup(
    @Param('paymentRef') paymentRef: string,
    @Body() body: { note?: string },
    @Req() req: any,
  ) {
    const actor = req.user?.username || req.user?.id || 'ADMIN';
    const result = await this.creditService.adminVerifyTopup(paymentRef, actor, body?.note);
    await this.auditLogService.log(
      {
        actorId: req.user?.id,
        actorRole: this.actorRole(req),
        action: AdminAction.WALLET_ADJUSTMENT,
        resourceType: 'PAYMENT_TOPUP',
        resourceId: paymentRef,
        metadata: { action: 'VERIFY_TOPUP', note: body?.note },
        ipAddress: req.ip,
      },
      { failClosed: true },
    );
    return result;
  }

  @Post('finance/topups/:paymentRef/reject')
  @Roles('ADMIN', 'FINANCE', 'SUPER_ADMIN')
  async rejectAdminTopup(
    @Param('paymentRef') paymentRef: string,
    @Body() body: { reason?: string },
    @Req() req: any,
  ) {
    const actor = req.user?.username || req.user?.id || 'ADMIN';
    const result = await this.creditService.adminRejectTopup(paymentRef, actor, body?.reason || 'หลักฐานไม่ถูกต้อง');
    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: this.actorRole(req),
      action: AdminAction.WALLET_ADJUSTMENT,
      resourceType: 'PAYMENT_TOPUP',
      resourceId: paymentRef,
      metadata: { action: 'REJECT_TOPUP', reason: body?.reason },
      ipAddress: req.ip,
    });
    return result;
  }

  @Post('finance/topups/:paymentRef/refund')
  @Roles('ADMIN', 'FINANCE', 'SUPER_ADMIN')
  async refundAdminPayment(
    @Param('paymentRef') paymentRef: string,
    @Body() body: AdminPaymentRefundDto,
    @Req() req: any,
  ) {
    const actor = req.user?.username || req.user?.id || 'ADMIN';
    const audit = (action: string) => this.auditLogService.log(
      {
        actorId: req.user?.id,
        actorRole: this.actorRole(req),
        action: AdminAction.WALLET_ADJUSTMENT,
        resourceType: 'PAYMENT_TOPUP',
        resourceId: paymentRef,
        metadata: { action, reason: body.reason },
        ipAddress: req.ip,
      },
      { failClosed: true },
    );
    await audit('REFUND_PAYMENT_REQUESTED'); // before any money moves
    const result = await this.creditService.adminRefundPayment({ paymentRef, email: body.email, reason: body.reason, adminActor: actor });
    await audit(`REFUND_PAYMENT_${result.status}`);
    return result;
  }

  @Post('finance/refund')
  @Roles('ADMIN', 'FINANCE', 'SUPPORT', 'SUPER_ADMIN')
  async refundPoints(
    @Body() body: AdminRefundDto,
    @Req() req: any,
  ) {
    const actor = req.user?.username || req.user?.id || 'ADMIN';
    const result = await this.creditService.adminRefundPoints({
      passengerId: body.passengerId,
      tripId: body.tripId,
      points: Number(body.points),
      reason: body.reason,
      adminActor: actor,
    });
    await this.auditLogService.log(
      {
        actorId: req.user?.id,
        actorRole: this.actorRole(req),
        action: AdminAction.WALLET_ADJUSTMENT,
        resourceType: 'PASSENGER_WALLET',
        resourceId: body.passengerId,
        metadata: { action: 'REFUND', tripId: body.tripId, points: body.points, reason: body.reason },
        ipAddress: req.ip,
      },
      { failClosed: true },
    );
    return result;
  }

  @Get('finance/reconcile')
  @Roles('ADMIN', 'FINANCE', 'AUDITOR', 'SUPER_ADMIN')
  async reconcileWallets(@Query('autoHeal') autoHeal?: string, @Req() req?: any) {
    const heal = autoHeal === 'true';
    if (heal && this.actorRole(req) === 'AUDITOR') {
      throw new ForbiddenException('AUDITOR มีสิทธิ์ตรวจสอบรายงานเท่านั้น ไม่สามารถรัน Auto-Heal เพื่อแก้ไขยอดเงินได้');
    }
    return this.creditService?.reconcileAllWallets(heal);
  }

  // --- Driver KYC & Vehicle Approval Management ---

  @Get('drivers/pending')
  @Roles('ADMIN', 'OPERATIONS', 'SAFETY', 'REGIONAL_ADMIN', 'WIN_LEADER', 'SUPER_ADMIN')
  async getPendingDrivers() {
    return this.adminService.getPendingDrivers();
  }

  @Post('drivers/approve')
  @Roles('ADMIN', 'OPERATIONS', 'SAFETY', 'REGIONAL_ADMIN', 'WIN_LEADER', 'SUPER_ADMIN')
  async approveDriver(@Body() body: { driverId: string }, @Req() req: any) {
    const result = await this.adminService.approveDriver(body.driverId);

    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: this.actorRole(req),
      action: AdminAction.DRIVER_APPROVED,
      resourceType: 'DRIVER',
      resourceId: body.driverId,
      metadata: {},
      ipAddress: req.ip,
    });

    return result;
  }

  @Post('drivers/reject')
  @Roles('ADMIN', 'OPERATIONS', 'SAFETY', 'REGIONAL_ADMIN', 'WIN_LEADER', 'SUPER_ADMIN')
  async rejectDriver(@Body() body: { driverId: string; reason: string }, @Req() req: any) {
    const result = await this.adminService.rejectDriver(body.driverId, body.reason);

    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: this.actorRole(req),
      action: AdminAction.DRIVER_REJECTED,
      resourceType: 'DRIVER',
      resourceId: body.driverId,
      metadata: { reason: body.reason },
      ipAddress: req.ip,
    });

    return result;
  }

  @Post('drivers/reupload')
  @Roles('ADMIN', 'OPERATIONS', 'SAFETY', 'REGIONAL_ADMIN', 'WIN_LEADER', 'SUPER_ADMIN')
  async requestReupload(@Body() body: { driverId: string; documentType: string; reason: string }) {
    return this.adminService.requestReupload(body.driverId, body.documentType, body.reason);
  }

  // --- Referral & GP 0% Pricing Policy Configuration ---

  @Get('config/referral')
  @Roles(...ADMIN_ROLES)
  async getReferralReward() {
    const referralPoints = await this.adminService.getReferralReward();
    return {
      referralPoints,
      referralDays: await this.adminService.getReferralDays(),
      referralBonusPoints: await this.adminService.getReferralBonusPoints(),
      driverReferralPoints: await this.adminService.getDriverReferralPoints(),
    };
  }

  @Post('config/referral')
  @Roles('ADMIN', 'FINANCE', 'MARKETING', 'OPERATIONS', 'SUPER_ADMIN')
  async setReferralReward(@Body() body: { points?: number; days?: number; bonusPoints?: number; driverPoints?: number }, @Req() req: any) {
    const inDays = body.days !== undefined;
    if (body.bonusPoints !== undefined) await this.adminService.setReferralBonusPoints(body.bonusPoints);
    if (body.driverPoints !== undefined) await this.adminService.setDriverReferralPoints(body.driverPoints);
    if (inDays) await this.adminService.setReferralDays(body.days);
    else await this.adminService.setReferralReward(body.points);

    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: this.actorRole(req),
      action: AdminAction.CONFIG_CHANGED,
      resourceType: 'CONFIG',
      resourceId: inDays ? 'referral_days' : 'referral_points',
      metadata: { newValue: inDays ? body.days : body.points, bonusPoints: body.bonusPoints, driverPoints: body.driverPoints },
      ipAddress: req.ip,
    });

    return { success: true, message: inDays ? 'อัปเดตวันรางวัลชวนเพื่อนสำเร็จ' : 'Referral reward points updated successfully.' };
  }

  @Get('config/pricing')
  @Roles(...ADMIN_ROLES)
  async getPricingConfig() {
    return this.adminService.getPricingConfig();
  }

  @Post('config/pricing')
  @Roles('ADMIN', 'FINANCE', 'OPERATIONS', 'SUPER_ADMIN')
  async setPricingConfig(@Body() body: Record<string, any>, @Req() req: any) {
    // Prevent Maker-Checker bypass: MOTO/TAXI per-trip service fees (Points) must go through
    // the Pricing R1.0 Draft -> Approval workflow (/admin/pricing), never direct legacy overwrite.
    const triesMutatePoints =
      body.motoFeePoints !== undefined ||
      body.taxiFeePoints !== undefined ||
      body.baseFarePoints !== undefined;
    if (triesMutatePoints) {
      const cur = await this.adminService.getPricingConfig();
      const motoChanged =
        (body.motoFeePoints !== undefined && Number(body.motoFeePoints) !== Number(cur.motoFeePoints)) ||
        (body.baseFarePoints !== undefined && Number(body.baseFarePoints) !== Number(cur.baseFarePoints));
      const taxiChanged =
        body.taxiFeePoints !== undefined && Number(body.taxiFeePoints) !== Number(cur.taxiFeePoints);
      if (motoChanged || taxiChanged) {
        throw new ForbiddenException(
          'การเปลี่ยนแปลงค่าบริการต่อเที่ยว (MOTO/TAXI Points) ต้องดำเนินการผ่านระบบ Pricing R1.0 Maker–Checker Approval (/admin/pricing) เท่านั้น',
        );
      }
    }

    const sanitizedPayload: Record<string, any> = {};
    for (const key of [
      'emergencyOverdraftLimit',
      'motoBase2KmThb',
      'motoKm2To5RateThb',
      'motoOver5KmRateThb',
      'surgeMultiplier',
    ]) {
      if (body[key] !== undefined) sanitizedPayload[key] = body[key];
    }

    const updated = await this.adminService.setPricingConfig(sanitizedPayload, req.user?.username || req.user?.id || 'ADMIN');

    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: this.actorRole(req),
      action: AdminAction.CONFIG_CHANGED,
      resourceType: 'CONFIG',
      resourceId: 'trip_pricing',
      metadata: sanitizedPayload,
      ipAddress: req.ip,
    });

    return { success: true, message: 'บันทึกการตั้งค่านโยบายราคา GP 0% สำเร็จ', config: updated };
  }

  // --- Dashboard KPIs & Audit Trail (Accessible by all authenticated Admin roles) ---

  @Get('dashboard/stats')
  @Roles(...ADMIN_ROLES)
  async getDashboardStats() {
    return this.adminService.getDashboardStats();
  }

  @Get('dashboard/activity')
  @Roles(...ADMIN_ROLES)
  async getDashboardActivity() {
    const recentLogs = await this.auditLogService.getAuditLogs({
      limit: 20,
      page: 1,
    });

    return {
      activities: recentLogs.logs.map((log) => ({
        id: log.id,
        action: log.action,
        actor: log.actorId,
        actorRole: log.actorRole,
        resourceType: log.resourceType,
        resourceId: log.resourceId,
        timestamp: log.createdAt,
        metadata: log.metadata,
      })),
      total: recentLogs.total,
    };
  }

  @Get('audit-logs')
  @Roles('SECURITY', 'SAFETY', 'FINANCE', 'SUPER_ADMIN', 'AUDITOR', 'ADMIN')
  async getAuditLogs(
    @Query('action') action?: string,
    @Query('actorId') actorId?: string,
    @Query('resourceType') resourceType?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.auditLogService.getAuditLogs({
      action,
      actorId,
      resourceType,
      startDate,
      endDate,
      page: page ? parseInt(page, 10) : 1,
      limit: limit ? parseInt(limit, 10) : 20,
    });
  }

  @Post('pin-recovery/issue')
  @Roles('ADMIN', 'OPERATIONS', 'SAFETY', 'SECURITY', 'SUPPORT', 'SUPER_ADMIN')
  async issuePinRecovery(
    @Body() body: { phoneNumber: string; role: 'PASSENGER' | 'DRIVER' },
    @Req() req: any,
  ) {
    const role = body.role === 'DRIVER' ? 'DRIVER' : 'PASSENGER';
    return this.authService.issuePinRecovery(
      req.user?.sub || req.user?.id,
      this.actorRole(req),
      body.phoneNumber,
      role,
      req.ip,
    );
  }

  // --- Dual-Mobility Operations: Taxi, Vehicles, DLT & Heatmap ---

  @Get('fleet/heatmap')
  @Roles('ADMIN', 'OPERATIONS', 'REGIONAL_ADMIN', 'SAFETY', 'SECURITY', 'SUPPORT', 'SUPER_ADMIN')
  async getFleetHeatmap(@Query('lat') lat?: string, @Query('lng') lng?: string) {
    return this.adminService.getFleetHeatmap(
      lat ? parseFloat(lat) : 13.7563,
      lng ? parseFloat(lng) : 100.5018,
    );
  }

  @Get('taxi/config')
  @Roles('ADMIN', 'OPERATIONS', 'FINANCE', 'SUPER_ADMIN')
  async getTaxiConfig() {
    return this.adminService.getTaxiConfig();
  }

  @Post('taxi/config')
  @Roles('ADMIN', 'OPERATIONS', 'SUPER_ADMIN')
  async updateTaxiConfig(@Body() body: any, @Req() req: any) {
    const updated = await this.adminService.updateTaxiConfig(body);
    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: this.actorRole(req),
      action: AdminAction.CONFIG_CHANGED,
      resourceType: 'TAXI_CONFIG',
      resourceId: 'taxi_matching',
      metadata: body,
      ipAddress: req.ip,
    });
    return { success: true, config: updated };
  }

  @Get('taxi/telemetry')
  @Roles('ADMIN', 'OPERATIONS', 'AUDITOR', 'SUPER_ADMIN')
  async getTaxiTelemetry() {
    return this.adminService.getTaxiTelemetry();
  }

  @Get('vehicles')
  @Roles('ADMIN', 'OPERATIONS', 'SAFETY', 'REGIONAL_ADMIN', 'WIN_LEADER', 'AUDITOR', 'SUPER_ADMIN')
  async getVehicles(
    @Query('status') status?: string,
    @Query('category') category?: string,
    @Query('search') search?: string,
  ) {
    return this.adminService.getVehicles({ status, category, search });
  }

  @Post('vehicles/:vehicleId/verify')
  @Roles('ADMIN', 'OPERATIONS', 'SAFETY', 'REGIONAL_ADMIN', 'SUPER_ADMIN')
  async verifyVehicle(@Param('vehicleId') vehicleId: string, @Req() req: any) {
    const result = await this.adminService.verifyVehicle(vehicleId, req.user?.id);
    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: this.actorRole(req),
      action: AdminAction.DRIVER_APPROVED,
      resourceType: 'VEHICLE',
      resourceId: vehicleId,
      metadata: { serviceType: result.serviceType },
      ipAddress: req.ip,
    });
    return result;
  }

  @Post('vehicles/:vehicleId/reject')
  @Roles('ADMIN', 'OPERATIONS', 'SAFETY', 'REGIONAL_ADMIN', 'SUPER_ADMIN')
  async rejectVehicle(
    @Param('vehicleId') vehicleId: string,
    @Body() body: { reason: string },
    @Req() req: any,
  ) {
    const result = await this.adminService.rejectVehicle(vehicleId, body?.reason || 'เอกสารไม่ครบถ้วน', req.user?.id);
    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: this.actorRole(req),
      action: AdminAction.DRIVER_REJECTED,
      resourceType: 'VEHICLE',
      resourceId: vehicleId,
      metadata: { reason: body?.reason },
      ipAddress: req.ip,
    });
    return result;
  }

  @Get('pricing/dlt-meter')
  @Roles('ADMIN', 'OPERATIONS', 'FINANCE', 'AUDITOR', 'SUPER_ADMIN')
  async getDltMeterAudit(
    @Query('distanceKm') distanceKm?: string,
    @Query('durationMins') durationMins?: string,
    @Query('isLargeVehicle') isLargeVehicle?: string,
  ) {
    return this.adminService.getDltMeterAudit(
      distanceKm ? parseFloat(distanceKm) : 10,
      durationMins ? parseFloat(durationMins) : 25,
      isLargeVehicle === 'true',
    );
  }

  // --- Persistent Promotions & Broadcast CMS ---

  @Get('promotions')
  @Roles('ADMIN', 'MARKETING', 'FINANCE', 'AUDITOR', 'SUPER_ADMIN')
  async getPromotions() {
    return { promotions: this.promotionService.getAllPromotions() };
  }

  @Post('promotions')
  @Roles('ADMIN', 'MARKETING', 'FINANCE', 'SUPER_ADMIN')
  async createPromotion(@Body() body: any, @Req() req: any) {
    const promo = await this.promotionService.createPromotion(body);
    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: this.actorRole(req),
      action: AdminAction.CONFIG_CHANGED,
      resourceType: 'PROMOTION',
      resourceId: promo.id,
      metadata: { name: promo.name, type: promo.type, code: promo.code },
      ipAddress: req.ip,
    });
    return { success: true, promotion: promo };
  }

  @Post('promotions/:id/toggle')
  @Roles('ADMIN', 'MARKETING', 'FINANCE', 'SUPER_ADMIN')
  async togglePromotion(@Param('id') id: string, @Req() req: any) {
    const promo = await this.promotionService.togglePromotion(id);
    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: this.actorRole(req),
      action: AdminAction.CONFIG_CHANGED,
      resourceType: 'PROMOTION',
      resourceId: id,
      metadata: { active: promo?.active },
      ipAddress: req.ip,
    });
    return { success: true, promotion: promo };
  }

  @Delete('promotions/:id')
  @Roles('ADMIN', 'MARKETING', 'SUPER_ADMIN')
  async deletePromotion(@Param('id') id: string, @Req() req: any) {
    const res = await this.promotionService.deletePromotion(id);
    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: this.actorRole(req),
      action: AdminAction.CONFIG_CHANGED,
      resourceType: 'PROMOTION',
      resourceId: id,
      metadata: { action: 'DELETE' },
      ipAddress: req.ip,
    });
    return res;
  }

  @Get('broadcasts')
  @Roles('ADMIN', 'OPERATIONS', 'MARKETING', 'REGIONAL_ADMIN', 'SUPER_ADMIN')
  async getBroadcasts(@Query('limit') limit?: string) {
    return { broadcasts: (await this.broadcastService?.listBroadcasts(limit ? parseInt(limit, 10) : 30)) || [] };
  }

  @Post('broadcasts')
  @Roles('ADMIN', 'OPERATIONS', 'MARKETING', 'REGIONAL_ADMIN', 'SUPER_ADMIN')
  async sendBroadcast(@Body() body: any, @Req() req: any) {
    if (this.adminAuthService && body?.targetProvince) {
      await this.adminAuthService.enforceJurisdiction(req.user?.id, this.actorRole(req), { province: body.targetProvince });
    }
    const sentBy = req.user?.username || req.user?.id || 'ADMIN';
    const record = await this.broadcastService.sendBroadcast({ ...body, sentBy });
    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: this.actorRole(req),
      action: AdminAction.CONFIG_CHANGED,
      resourceType: 'BROADCAST',
      resourceId: record.id,
      metadata: { title: record.title, targetAudience: record.targetAudience, channel: record.channel },
      ipAddress: req.ip,
    });
    return { success: true, broadcast: record };
  }

  // --- Service Zones (Polygon + Circle + Operating Hours + Jurisdiction Scoped) ---

  @Get('zones')
  @Roles('ADMIN', 'OPERATIONS', 'REGIONAL_ADMIN', 'SAFETY', 'SUPPORT', 'MARKETING', 'SUPER_ADMIN')
  async getServiceZones() {
    return (
      this.serviceZoneService?.getConfig() || {
        mode: 'ALL_THAILAND',
        zones: [],
        presets: [],
        outOfZoneSummary: { totalAttempts: 0, hotspots: [], recent: [] },
      }
    );
  }

  @Post('zones/mode')
  @Roles('ADMIN', 'OPERATIONS', 'SUPER_ADMIN')
  async setGeoRolloutMode(@Body() body: { mode: GeoRolloutMode }, @Req() req: any) {
    const result = await this.serviceZoneService.setRolloutMode(body.mode);
    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: this.actorRole(req),
      action: AdminAction.CONFIG_CHANGED,
      resourceType: 'SERVICE_ZONE',
      resourceId: 'geo_rollout_mode',
      metadata: { mode: body.mode },
      ipAddress: req.ip,
    });
    return { success: true, ...result };
  }

  @Post('zones')
  @Roles('ADMIN', 'OPERATIONS', 'REGIONAL_ADMIN', 'SUPER_ADMIN')
  async upsertServiceZone(@Body() body: any, @Req() req: any) {
    if (this.adminAuthService && body?.province) {
      await this.adminAuthService.enforceJurisdiction(req.user?.id, this.actorRole(req), { province: body.province });
    }
    const zone = await this.serviceZoneService.upsertZone(body);
    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: this.actorRole(req),
      action: AdminAction.CONFIG_CHANGED,
      resourceType: 'SERVICE_ZONE',
      resourceId: zone.id,
      metadata: { name: zone.name, province: zone.province, shapeType: zone.shapeType, isActive: zone.isActive },
      ipAddress: req.ip,
    });
    return { success: true, zone };
  }

  @Post('zones/:id/toggle')
  @Roles('ADMIN', 'OPERATIONS', 'REGIONAL_ADMIN', 'SUPER_ADMIN')
  async toggleServiceZone(
    @Param('id') id: string,
    @Body() body: { isActive?: boolean; allowMoto?: boolean; allowTaxi?: boolean; isPilot?: boolean },
    @Req() req: any,
  ) {
    const existing = this.serviceZoneService?.getConfig()?.zones?.find((z) => z.id === id);
    if (this.adminAuthService && existing?.province) {
      await this.adminAuthService.enforceJurisdiction(req.user?.id, this.actorRole(req), { province: existing.province });
    }
    const zone = await this.serviceZoneService.toggleZone(id, body || {});
    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: this.actorRole(req),
      action: AdminAction.CONFIG_CHANGED,
      resourceType: 'SERVICE_ZONE',
      resourceId: id,
      metadata: body,
      ipAddress: req.ip,
    });
    return { success: true, zone };
  }

  @Delete('zones/:id')
  @Roles('ADMIN', 'OPERATIONS', 'SUPER_ADMIN')
  async deleteServiceZone(@Param('id') id: string, @Req() req: any) {
    const result = await this.serviceZoneService.deleteZone(id);
    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: this.actorRole(req),
      action: AdminAction.CONFIG_CHANGED,
      resourceType: 'SERVICE_ZONE',
      resourceId: id,
      metadata: { action: 'DELETE' },
      ipAddress: req.ip,
    });
    return result;
  }

  @Get('zones/out-of-zone-demand')
  @Roles('ADMIN', 'OPERATIONS', 'MARKETING', 'REGIONAL_ADMIN', 'SUPER_ADMIN')
  async getOutOfZoneDemand() {
    return this.serviceZoneService?.getOutOfZoneDemand() || { totalAttempts: 0, hotspots: [], recent: [] };
  }

  // --- Phase 5: CS Helpdesk Tickets & Automated DLT Compliance ---

  @Get('support/tickets')
  @Roles('ADMIN', 'OPERATIONS', 'SUPPORT', 'SAFETY', 'REGIONAL_ADMIN', 'SUPER_ADMIN')
  async listSupportTickets(
    @Query('status') status?: string,
    @Query('priority') priority?: string,
    @Query('search') search?: string,
  ) {
    const tickets = (await this.supportService?.listTickets({ status, priority, search })) || [];
    return { tickets };
  }

  @Post('support/tickets')
  @Roles('ADMIN', 'OPERATIONS', 'SUPPORT', 'SAFETY', 'REGIONAL_ADMIN', 'SUPER_ADMIN')
  async createSupportTicket(@Body() body: any) {
    const ticket = await this.supportService.createTicket(body);
    return { success: true, ticket };
  }

  @Post('support/tickets/:id/resolve')
  @Roles('ADMIN', 'OPERATIONS', 'SUPPORT', 'SAFETY', 'FINANCE', 'SUPER_ADMIN')
  async resolveSupportTicket(@Param('id') id: string, @Body() body: ResolveSupportTicketDto, @Req() req: any) {
    const adminActor = req.user?.username || req.user?.id || 'SUPPORT';
    const result = await this.supportService.resolveTicket(id, {
      status: body.status,
      resolutionNote: body.resolutionNote || '',
      refundPoints: body.refundPoints,
      compensationDays: body.compensationDays,
      adminActor,
    });
    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: this.actorRole(req),
      action: AdminAction.CONFIG_CHANGED,
      resourceType: 'SUPPORT_TICKET',
      resourceId: id,
      metadata: { status: body?.status, refundPoints: body?.refundPoints, compensationDays: body?.compensationDays },
      ipAddress: req.ip,
    });
    return result;
  }

  @Post('compliance/dlt-sweep')
  @Roles('ADMIN', 'OPERATIONS', 'SAFETY', 'SUPER_ADMIN')
  async triggerDltComplianceSweep(@Req() req: any) {
    const res = await this.supportService.runDltComplianceSweep();
    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: this.actorRole(req),
      action: AdminAction.CONFIG_CHANGED,
      resourceType: 'DLT_COMPLIANCE',
      resourceId: 'auto_sweep',
      metadata: { expiredVehiclesLocked: res.expiredVehiclesLocked },
      ipAddress: req.ip,
    });
    return res;
  }

  // --- Phase 6: Enterprise Admin Staff CRUD & Jurisdiction Assignment (SUPER_ADMIN Only) ---

  @Get('staff')
  @Roles('SUPER_ADMIN', 'SECURITY')
  async listAdminStaff() {
    const staff = (await this.adminAuthService?.listStaff()) || [];
    return { staff };
  }

  @Post('staff')
  @Roles('SUPER_ADMIN')
  async createAdminStaff(@Body() body: CreateAdminStaffDto, @Req() req: any) {
    const result = await this.adminAuthService.createStaff(body);
    await this.auditLogService.log(
      {
        actorId: req.user?.id,
        actorRole: this.actorRole(req),
        action: AdminAction.ROLE_CHANGED,
        resourceType: 'ADMIN_STAFF',
        resourceId: result.id,
        metadata: { action: 'CREATE_STAFF', username: result.username, role: result.role },
        ipAddress: req.ip,
      },
      { failClosed: true },
    );
    return result;
  }

  @Post('staff/:id')
  @Roles('SUPER_ADMIN')
  async updateAdminStaff(@Param('id') id: string, @Body() body: UpdateAdminStaffDto, @Req() req: any) {
    const result = await this.adminAuthService.updateStaff(id, body);
    await this.auditLogService.log(
      {
        actorId: req.user?.id,
        actorRole: this.actorRole(req),
        action: AdminAction.ROLE_CHANGED,
        resourceType: 'ADMIN_STAFF',
        resourceId: id,
        metadata: { role: body?.role, isActive: body?.isActive, assignedProvinces: body?.assignedProvinces },
        ipAddress: req.ip,
      },
      { failClosed: true },
    );
    return result;
  }

  @Post('staff/:id/reset-mfa')
  @Roles('SUPER_ADMIN', 'SECURITY')
  async resetStaffMfa(@Param('id') id: string, @Req() req: any) {
    const result = await this.adminAuthService.resetStaffMfaAndUnlock(id);
    await this.auditLogService.log(
      {
        actorId: req.user?.id,
        actorRole: this.actorRole(req),
        action: AdminAction.ROLE_CHANGED,
        resourceType: 'ADMIN_STAFF',
        resourceId: id,
        metadata: { action: 'RESET_MFA_AND_UNLOCK' },
        ipAddress: req.ip,
      },
      { failClosed: true },
    );
    return result;
  }

  // --- OTP Provider Runtime Toggle (SUPER_ADMIN Only) ---

  @Get('otp-provider')
  @Roles('SUPER_ADMIN')
  async getOtpProvider(@Query('checkCredit') checkCredit?: string) {
    if (!this.otpProviderService) {
      throw new ServiceUnavailableException('OtpProviderService is not available');
    }
    return this.otpProviderService.getAdminStatus({ checkCredit: checkCredit === 'true' });
  }

  @Post('otp-provider')
  @Roles('SUPER_ADMIN')
  async setOtpProvider(@Body() body: SetOtpProviderDto, @Req() req: any) {
    if (!this.otpProviderService) {
      throw new ServiceUnavailableException('OtpProviderService is not available');
    }
    const result = await this.otpProviderService.setActiveProvider(body.provider);
    await this.auditLogService.logAdminAction({
      actorId: req.user?.id || req.user?.sub,
      actorRole: this.actorRole(req),
      action: AdminAction.CONFIG_CHANGED,
      resourceType: 'OTP_PROVIDER',
      resourceId: body.provider,
      metadata: {
        previousProvider: result.previousProvider,
        newProvider: result.activeProvider,
      },
      ipAddress: req.ip,
    });
    return result;
  }
}
