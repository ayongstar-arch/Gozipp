import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard, RolesGuard } from '../common/guards';
import { Roles } from '../common/decorators';
import { DisasterIncidentService } from './disaster-incident.service';
import { DisasterAlertService } from './disaster-alert.service';
import { DisasterHazardService } from './disaster-hazard.service';
import { DisasterLocationService } from './disaster-location.service';
import { DisasterCapabilityService } from './disaster-capability.service';
import { DisasterAvailabilityService } from './disaster-availability.service';
import { DisasterDispatchService } from './disaster-dispatch.service';
import { DisasterMapService } from './disaster-map.service';
import { DisasterInboxService } from './disaster-inbox.service';
import { DisasterPushService } from './disaster-push.service';
import {
  AssignIncidentDto,
  CloseIncidentDto,
  CreateAlertDto,
  CreateHazardZoneDto,
  CreateShelterDto,
  IncidentListQueryDto,
  ReferIncidentDto,
  RevokeCapabilityDto,
  UpdateShelterStatusDto,
  UpsertCapabilityDto,
  VerifyIncidentDto,
} from './disaster-response.dtos';

/** Roles allowed to operate the disaster desk. Mirrors ADMIN_ROLES minus legacy aliases. */
const DISASTER_ADMIN_ROLES = ['SUPER_ADMIN', 'ADMIN', 'OPERATIONS', 'SAFETY', 'REGIONAL_ADMIN'];
const DISASTER_READ_ROLES = [...DISASTER_ADMIN_ROLES, 'AUDITOR', 'SUPPORT'];

/**
 * GOZIPP Disaster Response — dispatcher/admin surface (DAR §7, §16).
 *
 * Citizens file requests through `disaster/me`; providers work offers through
 * `disaster/provider`. Everything that needs a human decision — verifying a
 * report, publishing an alert, assigning a team, standing up a shelter — lives
 * here and is restricted to admin roles. A DRIVER or PASSENGER token is never
 * accepted on these routes.
 */
@Controller('admin/disaster')
@UseGuards(AuthGuard, RolesGuard)
export class DisasterAdminController {
  constructor(
    private readonly incidents: DisasterIncidentService,
    private readonly alerts: DisasterAlertService,
    private readonly hazards: DisasterHazardService,
    private readonly locations: DisasterLocationService,
    private readonly capabilities: DisasterCapabilityService,
    private readonly availability: DisasterAvailabilityService,
    private readonly dispatch: DisasterDispatchService,
    private readonly map: DisasterMapService,
    private readonly inbox: DisasterInboxService,
    private readonly push: DisasterPushService,
  ) {}

  /* ------------------------------------------------------- notifications */

  /**
   * The dispatch desk's own inbox. Socket events are instant but ephemeral; a
   * dispatcher who opens the console after an incident was filed still needs to
   * see it.
   */
  @Get('notifications')
  @Roles(...DISASTER_READ_ROLES)
  listNotifications(@Query('limit') limit?: string) {
    const parsed = Number(limit);
    return this.inbox.list(
      { kind: 'ADMIN' },
      Number.isFinite(parsed) && parsed > 0 ? parsed : 50,
    );
  }

  @Post('notifications/read-all')
  @Roles(...DISASTER_ADMIN_ROLES)
  readAllNotifications() {
    return this.inbox.markAllRead({ kind: 'ADMIN' });
  }

  @Post('notifications/:notificationId/read')
  @Roles(...DISASTER_ADMIN_ROLES)
  readNotification(@Param('notificationId') notificationId: string) {
    return this.inbox.markRead({ kind: 'ADMIN' }, notificationId);
  }

  /** Background Web Push for the dispatch desk (closed tab still alerts). */
  @Post('push-token')
  @Roles(...DISASTER_ADMIN_ROLES)
  async registerPushToken(@Req() req: any, @Body() body: { token?: string }) {
    const token = String(body?.token || '').trim();
    if (token.length < 20 || token.length > 4096) return { success: false };
    await this.push.addToken('admin', undefined, token);
    return { success: true };
  }

  @Post('push-token/remove')
  @Roles(...DISASTER_ADMIN_ROLES)
  async removePushToken(@Body() body: { token?: string }) {
    if (body?.token) await this.push.removeToken('admin', undefined, String(body.token));
    return { success: true };
  }

  /* ------------------------------------------------------------ overview */

  @Get('overview')
  @Roles(...DISASTER_READ_ROLES)
  async overview() {
    const [counters, layers] = await Promise.all([this.map.counters(), this.map.layers()]);
    return { counters, layers };
  }

  /* ----------------------------------------------------------- incidents */

  @Get('incidents')
  @Roles(...DISASTER_READ_ROLES)
  listIncidents(
    @Query() query: IncidentListQueryDto,
    @Query('organizationId') organizationId?: string,
  ) {
    return this.incidents.list({
      organizationId: organizationId ?? null,
      category: query.category,
      priority: query.priority,
      state: query.state,
    });
  }

  @Get('incidents/:id')
  @Roles(...DISASTER_READ_ROLES)
  getIncident(@Param('id', ParseUUIDPipe) id: string) {
    return this.incidents.getById(id);
  }

  @Post('incidents/:id/verify')
  @Roles(...DISASTER_ADMIN_ROLES)
  verifyIncident(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: VerifyIncidentDto,
    @Req() req: any,
  ) {
    return this.incidents.verify(id, dto, req.user?.sub);
  }

  @Post('incidents/:id/refer')
  @Roles(...DISASTER_ADMIN_ROLES)
  referIncident(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReferIncidentDto,
    @Req() req: any,
  ) {
    return this.incidents.refer(id, dto, req.user?.sub);
  }

  @Post('incidents/:id/close')
  @Roles(...DISASTER_ADMIN_ROLES)
  closeIncident(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CloseIncidentDto,
    @Req() req: any,
  ) {
    return this.incidents.close(id, dto, req.user?.sub);
  }

  /** Ranked dispatch proposals with explainable scores (DAR §7.3). */
  @Get('incidents/:id/proposals')
  @Roles(...DISASTER_READ_ROLES)
  proposals(@Param('id', ParseUUIDPipe) id: string, @Query('limit') limit?: string) {
    const parsed = Number(limit);
    return this.dispatch.proposals(id, Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 25) : 10);
  }

  /**
   * Assign a team. The safety gate still applies: an unconfirmed gate rejects
   * the assignment unless a dispatcher records a written override reason, and
   * every override is audited.
   */
  @Post('incidents/:id/assign')
  @Roles(...DISASTER_ADMIN_ROLES)
  assign(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AssignIncidentDto,
    @Req() req: any,
  ) {
    return this.dispatch.assign(id, dto, req.user?.sub);
  }

  /* -------------------------------------------------------------- alerts */

  @Get('alerts')
  @Roles(...DISASTER_READ_ROLES)
  listAlerts(@Query('status') status?: string) {
    return this.alerts.listForAdmin(status);
  }

  @Post('alerts')
  @Roles(...DISASTER_ADMIN_ROLES)
  createAlert(@Body() dto: CreateAlertDto, @Req() req: any) {
    return this.alerts.create(dto, req.user?.sub);
  }

  @Post('alerts/:id/publish')
  @Roles(...DISASTER_ADMIN_ROLES)
  publishAlert(@Param('id', ParseUUIDPipe) id: string, @Req() req: any) {
    return this.alerts.publish(id, req.user?.sub);
  }

  @Post('alerts/:id/retract')
  @Roles(...DISASTER_ADMIN_ROLES)
  retractAlert(@Param('id', ParseUUIDPipe) id: string, @Req() req: any) {
    return this.alerts.retract(id, req.user?.sub);
  }

  /* ------------------------------------------------------------- hazards */

  @Get('hazards')
  @Roles(...DISASTER_READ_ROLES)
  listHazards() {
    return this.hazards.listActive();
  }

  @Post('hazards')
  @Roles(...DISASTER_ADMIN_ROLES)
  createHazard(@Body() dto: CreateHazardZoneDto, @Req() req: any) {
    return this.hazards.create(dto, req.user?.sub);
  }

  /* ------------------------------------------------------------ shelters */

  @Get('shelters')
  @Roles(...DISASTER_READ_ROLES)
  listShelters(@Query('kind') kind?: string, @Query('status') status?: string) {
    return this.locations.list({ kind, status });
  }

  @Post('shelters')
  @Roles(...DISASTER_ADMIN_ROLES)
  createShelter(@Body() dto: CreateShelterDto, @Req() req: any) {
    return this.locations.create(dto, req.user?.sub);
  }

  @Post('shelters/:id/status')
  @Roles(...DISASTER_ADMIN_ROLES)
  updateShelterStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateShelterStatusDto,
    @Req() req: any,
  ) {
    return this.locations.updateStatus(id, dto.status, dto.occupancy, req.user?.sub);
  }

  /* ------------------------------------------------------------ providers */

  @Get('providers/available')
  @Roles(...DISASTER_READ_ROLES)
  availableProviders() {
    return this.availability.listAvailable();
  }

  @Get('providers/:providerId/capabilities')
  @Roles(...DISASTER_READ_ROLES)
  listCapabilities(@Param('providerId', ParseUUIDPipe) providerId: string) {
    return this.capabilities.list(providerId);
  }

  /**
   * Capability approval. Setting ACTIVE requires evidence (certificate ref or
   * expiry) — that rule lives in the service so every caller, not just HTTP,
   * is held to it.
   */
  @Post('providers/:providerId/capabilities')
  @Roles(...DISASTER_ADMIN_ROLES)
  upsertCapability(
    @Param('providerId', ParseUUIDPipe) providerId: string,
    @Body() dto: UpsertCapabilityDto,
    @Req() req: any,
  ) {
    return this.capabilities.upsert(providerId, dto, req.user?.sub);
  }

  @Delete('providers/:providerId/capabilities/:capability')
  @Roles(...DISASTER_ADMIN_ROLES)
  revokeCapability(
    @Param('providerId', ParseUUIDPipe) providerId: string,
    @Param('capability') capability: string,
    @Body() dto: RevokeCapabilityDto,
    @Req() req: any,
  ) {
    return this.capabilities.revoke(providerId, capability, dto.reason, req.user?.sub);
  }
}
