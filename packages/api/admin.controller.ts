import { Controller, Post, Get, Delete, Body, Query, Param, Req, UseGuards, Optional } from '@nestjs/common';
import { AdminService } from './admin.service';
import { PromotionService } from './promotion.service';
import { DriverService } from './driver.service';
import { AuthService } from './auth/auth.service';
import { SosService } from './sos.service';
import { ServiceZoneService, GeoRolloutMode } from './service-zone.service';
import { OverrideQueueDto, DateRangeDto, DailyCloseDto, CreateInviteCodeDto } from './dtos';
import { AuthGuard, RolesGuard } from './common/guards';
import { Roles } from './common/decorators';
import { AuditLogService, AdminAction } from './common/audit-log.service';

@Controller('admin')
@UseGuards(AuthGuard, RolesGuard)
export class AdminController {
  constructor(
    private readonly adminService: AdminService,
    private readonly promotionService: PromotionService,
    private readonly driverService: DriverService,
    private readonly auditLogService: AuditLogService,
    private readonly authService: AuthService,
    private readonly sosService: SosService,
    @Optional()
    private readonly serviceZoneService?: ServiceZoneService,
  ) { }

  @Get('queue')
  @Roles('ADMIN')
  async getQueue(@Query('winId') winId: string) {
    return this.adminService.getQueue(winId);
  }

  @Post('override')
  @Roles('ADMIN')
  async overrideQueue(@Body() body: OverrideQueueDto, @Req() req: any) {
    const result = await this.adminService.overrideQueue(body);

    // Audit log the queue override
    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: req.user?.roles?.[0] || 'UNKNOWN',
      action: AdminAction.QUEUE_OVERRIDE,
      resourceType: 'QUEUE',
      resourceId: body.winId,
      metadata: { driverId: body.driverId, ...body },
      ipAddress: req.ip,
    });

    return result;
  }

  @Get('report')
  @Roles('ADMIN')
  async getReport(@Query() query: DateRangeDto) {
    return this.adminService.getReport(query.startDate, query.endDate);
  }

  @Get('financial-stats')
  @Roles('ADMIN')
  async getFinancialStats() {
    return this.adminService.getFinancialStats();
  }

  @Get('ai-summary')
  @Roles('ADMIN')
  async getAiSummary() {
    return this.adminService.getAiSummary();
  }

  @Post('daily-close')
  @Roles('ADMIN')
  async performDailyClose(@Body() body: DailyCloseDto, @Req() req: any) {
    const result = await this.adminService.performDailyClose(body);

    // Audit log the daily close
    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: req.user?.roles?.[0] || 'UNKNOWN',
      action: AdminAction.DAILY_CLOSE,
      resourceType: 'FINANCE',
      resourceId: body.date,
      metadata: { confirmedBy: body.confirmedBy },
      ipAddress: req.ip,
    });

    return result;
  }

  @Post('analyze-promotions')
  @Roles('ADMIN')
  async analyzePromotions() {
    return this.promotionService.analyzePromotions();
  }

  // --- Invite Code Management ---

  @Post('invite-codes')
  @Roles('ADMIN')
  async createInviteCode(@Body() body: CreateInviteCodeDto) {
    return this.driverService.createInviteCode(body);
  }

  @Get('invite-codes')
  @Roles('ADMIN')
  async getInviteCodes() {
    return this.driverService.getAllInviteCodes();
  }

  // --- Driver Directory Management ---

  @Get('drivers')
  @Roles('ADMIN')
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
  @Roles('ADMIN')
  async updateDriverStatus(
    @Body() body: { driverId: string; status: string },
    @Req() req: any
  ) {
    const result = await this.adminService.updateDriverStatus(body.driverId, body.status);

    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: req.user?.roles?.[0] || 'ADMIN',
      action: AdminAction.DRIVER_SUSPENDED,
      resourceType: 'DRIVER',
      resourceId: body.driverId,
      metadata: { newStatus: body.status },
      ipAddress: req.ip,
    });

    return result;
  }

  // --- Passenger Directory & Adjustments ---

  @Get('passengers')
  @Roles('ADMIN')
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
  @Roles('ADMIN')
  async adjustPassengerPoints(
    @Body() body: { passengerId: string; pointsDelta: number; reason: string },
    @Req() req: any
  ) {
    const result = await this.adminService.adjustPassengerPoints(
      body.passengerId,
      body.pointsDelta,
      body.reason
    );

    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: req.user?.roles?.[0] || 'ADMIN',
      action: AdminAction.POINT_ADJUSTMENT,
      resourceType: 'PASSENGER',
      resourceId: body.passengerId,
      metadata: { pointsDelta: body.pointsDelta, reason: body.reason },
      ipAddress: req.ip,
    });

    return result;
  }

  // --- Active Win Queues ---

  @Get('queues/active')
  @Roles('ADMIN')
  async getActiveQueues() {
    return this.adminService.getActiveQueues();
  }

  // --- Live Fleet Operations & Trip Controls ---

  @Get('fleet/live')
  @Roles('ADMIN')
  async getLiveFleet() {
    return this.adminService.getLiveFleet();
  }

  @Post('trips/:tripId/cancel')
  @Roles('ADMIN')
  async cancelTripByAdmin(
    @Param('tripId') tripId: string,
    @Body() body: { reason?: string },
    @Req() req: any
  ) {
    const result = await this.adminService.cancelTripByAdmin(tripId, body?.reason || 'ยกเลิกโดยศูนย์ควบคุม');

    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: req.user?.roles?.[0] || 'ADMIN',
      action: AdminAction.QUEUE_OVERRIDE,
      resourceType: 'TRIP',
      resourceId: tripId,
      metadata: { reason: body?.reason },
      ipAddress: req.ip,
    });

    return result;
  }

  @Post('trips/:tripId/complete')
  @Roles('ADMIN')
  async completeTripByAdmin(
    @Param('tripId') tripId: string,
    @Req() req: any
  ) {
    const result = await this.adminService.completeTripByAdmin(tripId);

    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: req.user?.roles?.[0] || 'ADMIN',
      action: AdminAction.QUEUE_OVERRIDE,
      resourceType: 'TRIP',
      resourceId: tripId,
      metadata: { action: 'FORCE_COMPLETE' },
      ipAddress: req.ip,
    });

    return result;
  }

  // --- Win Station & Geofence Management ---

  @Get('stations')
  @Roles('ADMIN')
  async getStations() {
    return this.adminService.getStations();
  }

  @Post('stations')
  @Roles('ADMIN')
  async saveStation(
    @Body() body: { id: string; name: string; area?: string; lat: number; lng: number; radius_m: number; isActive?: boolean },
    @Req() req: any
  ) {
    const result = await this.adminService.saveStation(body);

    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: req.user?.roles?.[0] || 'ADMIN',
      action: AdminAction.CONFIG_CHANGED,
      resourceType: 'STATION',
      resourceId: body.id,
      metadata: body,
      ipAddress: req.ip,
    });

    return result;
  }

  @Delete('stations/:id')
  @Roles('ADMIN')
  async deleteStation(
    @Param('id') id: string,
    @Req() req: any
  ) {
    const result = await this.adminService.deleteStation(id);

    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: req.user?.roles?.[0] || 'ADMIN',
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
  @Roles('ADMIN', 'SECURITY', 'SUPERADMIN')
  async getSosEvents(@Query('status') status?: string) {
    return this.sosService.getAllEvents(status);
  }

  @Post('sos/:id/resolve')
  @Roles('ADMIN', 'SECURITY', 'SUPERADMIN')
  async resolveSosEvent(
    @Param('id') eventId: string,
    @Body() body: { status?: 'RESOLVED' | 'FALSE_ALARM'; notes?: string },
    @Req() req: any
  ) {
    const resolvedBy = req.user?.username || req.user?.id || 'admin';
    const result = await this.sosService.resolveEvent(eventId, resolvedBy, body?.status || 'RESOLVED');

    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: req.user?.roles?.[0] || 'ADMIN',
      action: AdminAction.QUEUE_OVERRIDE,
      resourceType: 'SOS_EVENT',
      resourceId: eventId,
      metadata: { status: body?.status, notes: body?.notes },
      ipAddress: req.ip,
    });

    return result;
  }

  // --- Fraud & Anomaly Alerts ---

  @Get('fraud/anomalies')
  @Roles('ADMIN', 'SECURITY', 'SUPERADMIN')
  async getFraudAnomalies() {
    return this.adminService.getFraudAnomalies();
  }

  // --- Financial Ledger ---

  @Get('finance/ledger')
  @Roles('ADMIN', 'SUPERADMIN')
  async getFinancialLedger(@Query('limit') limit?: string) {
    return this.adminService.getFinancialLedger(limit ? parseInt(limit, 10) : 50);
  }

  // --- Driver Approval Management ---

  @Get('drivers/pending')
  @Roles('ADMIN')
  async getPendingDrivers() {
    return this.adminService.getPendingDrivers();
  }

  @Post('drivers/approve')
  @Roles('ADMIN')
  async approveDriver(@Body() body: { driverId: string }, @Req() req: any) {
    const result = await this.adminService.approveDriver(body.driverId);

    // Audit log the driver approval
    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: req.user?.roles?.[0] || 'UNKNOWN',
      action: AdminAction.DRIVER_APPROVED,
      resourceType: 'DRIVER',
      resourceId: body.driverId,
      metadata: {},
      ipAddress: req.ip,
    });

    return result;
  }

  @Post('drivers/reject')
  @Roles('ADMIN')
  async rejectDriver(@Body() body: { driverId: string, reason: string }, @Req() req: any) {
    const result = await this.adminService.rejectDriver(body.driverId, body.reason);

    // Audit log the driver rejection
    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: req.user?.roles?.[0] || 'UNKNOWN',
      action: AdminAction.DRIVER_REJECTED,
      resourceType: 'DRIVER',
      resourceId: body.driverId,
      metadata: { reason: body.reason },
      ipAddress: req.ip,
    });

    return result;
  }

  @Post('drivers/reupload')
  @Roles('ADMIN')
  async requestReupload(@Body() body: { driverId: string, documentType: string, reason: string }) {
    return this.adminService.requestReupload(body.driverId, body.documentType, body.reason);
  }

  // --- Referral Reward Points Configuration ---

  @Get('config/referral')
  @Roles('ADMIN')
  async getReferralReward() {
    const referralPoints = await this.adminService.getReferralReward();
    return { referralPoints };
  }

  @Post('config/referral')
  @Roles('ADMIN')
  async setReferralReward(@Body() body: { points: number }, @Req() req: any) {
    await this.adminService.setReferralReward(body.points);

    // Audit log the config change
    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: req.user?.roles?.[0] || 'UNKNOWN',
      action: AdminAction.CONFIG_CHANGED,
      resourceType: 'CONFIG',
      resourceId: 'referral_points',
      metadata: { newValue: body.points },
      ipAddress: req.ip,
    });

    return { success: true, message: 'Referral reward points updated successfully.' };
  }

  // --- Trip Pricing & Overdraft Configuration ---

  @Get('config/pricing')
  @Roles('ADMIN')
  async getPricingConfig() {
    return this.adminService.getPricingConfig();
  }

  @Post('config/pricing')
  @Roles('ADMIN')
  async setPricingConfig(
    @Body() body: { baseFarePoints?: number; emergencyOverdraftLimit?: number },
    @Req() req: any
  ) {
    const updated = await this.adminService.setPricingConfig(body);

    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: req.user?.roles?.[0] || 'ADMIN',
      action: AdminAction.CONFIG_CHANGED,
      resourceType: 'CONFIG',
      resourceId: 'trip_pricing',
      metadata: body,
      ipAddress: req.ip,
    });

    return { success: true, message: 'บันทึกการตั้งค่าค่าบริการหักแต้มสำเร็จ', config: updated };
  }

  // ===================================================================
  // Phase 5: Dashboard & Audit Log Endpoints
  // ===================================================================

  /**
   * GET /admin/dashboard/stats
   * Aggregated KPIs for the admin dashboard from real database and Redis.
   */
  @Get('dashboard/stats')
  @Roles('ADMIN')
  async getDashboardStats() {
    return this.adminService.getDashboardStats();
  }

  /**
   * GET /admin/dashboard/activity
   * Recent activity events for the admin dashboard feed.
   */
  @Get('dashboard/activity')
  @Roles('ADMIN')
  async getDashboardActivity() {
    // Fetch recent audit logs as activity feed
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

  /**
   * GET /admin/audit-logs
   * Paginated audit logs — restricted to SECURITY and SUPER roles.
   */
  @Get('audit-logs')
  @Roles('SECURITY', 'SUPER', 'SUPERADMIN', 'SUPER_ADMIN', 'AUDITOR', 'ADMIN')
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

  /**
   * POST /admin/pin-recovery/issue
   * Admin-assisted PIN recovery for users who lost phone/SIM access.
   * Admin verifies identity OFFLINE, issues a single-use ticket (shown ONCE),
   * and hands it to the user. Admin never sees or sets the PIN itself.
   */
  @Post('pin-recovery/issue')
  @Roles('ADMIN')
  async issuePinRecovery(
    @Body() body: { phoneNumber: string, role: 'PASSENGER' | 'DRIVER' },
    @Req() req: any,
  ) {
    const role = body.role === 'DRIVER' ? 'DRIVER' : 'PASSENGER';
    return this.authService.issuePinRecovery(
      req.user?.sub || req.user?.id,
      req.user?.role || (req.user?.roles?.[0] || 'ADMIN'),
      body.phoneNumber,
      role,
      req.ip,
    );
  }

  // ===================================================================
  // Phase 6: World-Class Dual-Mobility Operations (Taxi, DLT KYC, Heatmap)
  // ===================================================================

  @Get('fleet/heatmap')
  @Roles('ADMIN', 'OPERATIONS', 'SUPER_ADMIN')
  async getFleetHeatmap(
    @Query('lat') lat?: string,
    @Query('lng') lng?: string,
  ) {
    return this.adminService.getFleetHeatmap(
      lat ? parseFloat(lat) : 13.7563,
      lng ? parseFloat(lng) : 100.5018,
    );
  }

  @Get('taxi/config')
  @Roles('ADMIN', 'OPERATIONS', 'SUPER_ADMIN')
  async getTaxiConfig() {
    return this.adminService.getTaxiConfig();
  }

  @Post('taxi/config')
  @Roles('ADMIN', 'OPERATIONS', 'SUPER_ADMIN')
  async updateTaxiConfig(@Body() body: any, @Req() req: any) {
    const updated = await this.adminService.updateTaxiConfig(body);
    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: req.user?.roles?.[0] || 'ADMIN',
      action: AdminAction.CONFIG_CHANGED,
      resourceType: 'TAXI_CONFIG',
      resourceId: 'taxi_matching',
      metadata: body,
      ipAddress: req.ip,
    });
    return { success: true, config: updated };
  }

  @Get('taxi/telemetry')
  @Roles('ADMIN', 'OPERATIONS', 'SUPER_ADMIN')
  async getTaxiTelemetry() {
    return this.adminService.getTaxiTelemetry();
  }

  @Get('vehicles')
  @Roles('ADMIN', 'OPERATIONS', 'SAFETY', 'SUPER_ADMIN')
  async getVehicles(
    @Query('status') status?: string,
    @Query('category') category?: string,
    @Query('search') search?: string,
  ) {
    return this.adminService.getVehicles({ status, category, search });
  }

  @Post('vehicles/:vehicleId/verify')
  @Roles('ADMIN', 'OPERATIONS', 'SAFETY', 'SUPER_ADMIN')
  async verifyVehicle(@Param('vehicleId') vehicleId: string, @Req() req: any) {
    const result = await this.adminService.verifyVehicle(vehicleId, req.user?.id);
    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: req.user?.roles?.[0] || 'ADMIN',
      action: AdminAction.DRIVER_APPROVED,
      resourceType: 'VEHICLE',
      resourceId: vehicleId,
      metadata: { serviceType: result.serviceType },
      ipAddress: req.ip,
    });
    return result;
  }

  @Post('vehicles/:vehicleId/reject')
  @Roles('ADMIN', 'OPERATIONS', 'SAFETY', 'SUPER_ADMIN')
  async rejectVehicle(
    @Param('vehicleId') vehicleId: string,
    @Body() body: { reason: string },
    @Req() req: any,
  ) {
    const result = await this.adminService.rejectVehicle(vehicleId, body?.reason || 'เอกสารไม่ครบถ้วน', req.user?.id);
    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: req.user?.roles?.[0] || 'ADMIN',
      action: AdminAction.DRIVER_REJECTED,
      resourceType: 'VEHICLE',
      resourceId: vehicleId,
      metadata: { reason: body?.reason },
      ipAddress: req.ip,
    });
    return result;
  }

  @Get('pricing/dlt-meter')
  @Roles('ADMIN', 'OPERATIONS', 'FINANCE', 'SUPER_ADMIN')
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

  @Get('promotions')
  @Roles('ADMIN', 'MARKETING', 'FINANCE', 'SUPER_ADMIN')
  async getPromotions() {
    return { promotions: this.promotionService.getAllPromotions() };
  }

  @Post('promotions')
  @Roles('ADMIN', 'MARKETING', 'SUPER_ADMIN')
  async createPromotion(@Body() body: any, @Req() req: any) {
    const promo = this.promotionService.createPromotion(body);
    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: req.user?.roles?.[0] || 'ADMIN',
      action: AdminAction.CONFIG_CHANGED,
      resourceType: 'PROMOTION',
      resourceId: promo.id,
      metadata: { name: promo.name, type: promo.type },
      ipAddress: req.ip,
    });
    return { success: true, promotion: promo };
  }

  @Post('promotions/:id/toggle')
  @Roles('ADMIN', 'MARKETING', 'SUPER_ADMIN')
  async togglePromotion(@Param('id') id: string, @Req() req: any) {
    const promo = this.promotionService.togglePromotion(id);
    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: req.user?.roles?.[0] || 'ADMIN',
      action: AdminAction.CONFIG_CHANGED,
      resourceType: 'PROMOTION',
      resourceId: id,
      metadata: { active: promo?.active },
      ipAddress: req.ip,
    });
    return { success: true, promotion: promo };
  }

  // ===================================================================
  // Phase 7: Geo-Fenced Pilot Rollout & Service Zones Control
  // ===================================================================

  @Get('zones')
  @Roles('ADMIN', 'OPERATIONS', 'REGIONAL_ADMIN', 'SUPER_ADMIN')
  async getServiceZones() {
    return this.serviceZoneService?.getConfig() || { mode: 'ALL_THAILAND', zones: [], presets: [], outOfZoneSummary: { totalAttempts: 0, hotspots: [], recent: [] } };
  }

  @Post('zones/mode')
  @Roles('ADMIN', 'OPERATIONS', 'SUPER_ADMIN')
  async setGeoRolloutMode(@Body() body: { mode: GeoRolloutMode }, @Req() req: any) {
    const result = await this.serviceZoneService.setRolloutMode(body.mode);
    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: req.user?.roles?.[0] || 'ADMIN',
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
    const zone = await this.serviceZoneService.upsertZone(body);
    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: req.user?.roles?.[0] || 'ADMIN',
      action: AdminAction.CONFIG_CHANGED,
      resourceType: 'SERVICE_ZONE',
      resourceId: zone.id,
      metadata: { name: zone.name, province: zone.province, radiusKm: zone.radiusKm, isActive: zone.isActive },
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
    const zone = await this.serviceZoneService.toggleZone(id, body || {});
    await this.auditLogService.logAdminAction({
      actorId: req.user?.id,
      actorRole: req.user?.roles?.[0] || 'ADMIN',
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
      actorRole: req.user?.roles?.[0] || 'ADMIN',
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
}

