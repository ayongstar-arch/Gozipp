import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  NetworkEnabledGuard,
  NetworkJwtFamilyGuard,
  NetworkTokenFamilies,
} from '../public-platform/network-tenant.guards';
import { DisasterIncidentService } from './disaster-incident.service';
import { DisasterAlertService } from './disaster-alert.service';
import { DisasterInboxService } from './disaster-inbox.service';
import { DisasterPushService } from './disaster-push.service';
import { CreateIncidentDto } from './disaster-response.dtos';

/**
 * Citizen disaster assistance API (DAR §5).
 *
 * PASSENGER tokens only: a commercial DRIVER token must never be able to file
 * or read a citizen's assistance request. Citizens can only ever see incidents
 * they created themselves.
 */
@Controller('disaster/me')
@UseGuards(NetworkEnabledGuard, NetworkJwtFamilyGuard)
@NetworkTokenFamilies('PASSENGER')
export class DisasterCitizenController {
  constructor(
    private readonly incidents: DisasterIncidentService,
    private readonly alerts: DisasterAlertService,
    private readonly inbox: DisasterInboxService,
    private readonly push: DisasterPushService,
  ) {}

  @Post('requests')
  create(@Req() req: any, @Body() dto: CreateIncidentDto) {
    return this.incidents.create(req.user?.id, dto);
  }

  @Get('requests')
  list(@Req() req: any) {
    return this.incidents.listForCitizen(req.user?.id);
  }

  @Get('requests/:incidentId')
  async getOne(@Req() req: any, @Param('incidentId', ParseUUIDPipe) incidentId: string) {
    const incident = await this.incidents.getById(incidentId);
    if (incident.requesterUserId && incident.requesterUserId !== req.user?.id) {
      // Same answer as "not found": never confirm that someone else's request exists.
      return this.incidents.getById('00000000-0000-0000-0000-000000000000');
    }
    return incident;
  }

  /* ------------------------------------------------- in-app notifications */

  /**
   * The citizen's own inbox. Only the requester's user id is ever addressed, so
   * one passenger can never read another passenger's disaster messages.
   */
  @Get('notifications')
  listNotifications(@Req() req: any, @Query('limit') limit?: string) {
    const parsed = Number(limit);
    return this.inbox.list(
      { kind: 'USER', id: String(req.user?.id) },
      Number.isFinite(parsed) && parsed > 0 ? parsed : 50,
    );
  }

  @Post('notifications/read-all')
  readAllNotifications(@Req() req: any) {
    return this.inbox.markAllRead({ kind: 'USER', id: String(req.user?.id) });
  }

  @Post('notifications/:notificationId/read')
  readNotification(@Req() req: any, @Param('notificationId') notificationId: string) {
    return this.inbox.markRead({ kind: 'USER', id: String(req.user?.id) }, notificationId);
  }

  /* ------------------------------------------------------------- push tokens */

  /**
   * Registers this browser for Disaster Web Push (FCM). The token is bound to
   * the authenticated passenger, so one user can never register a device onto
   * someone else's requests.
   */
  @Post('push-token')
  async registerPushToken(@Req() req: any, @Body() body: { token?: string }) {
    const token = String(body?.token || '').trim();
    if (token.length < 20 || token.length > 4096) return { success: false };
    await this.push.addToken('user', String(req.user?.id), token);
    return { success: true };
  }

  @Post('push-token/remove')
  async removePushToken(@Req() req: any, @Body() body: { token?: string }) {
    if (body?.token) {
      await this.push.removeToken('user', String(req.user?.id), String(body.token));
    }
    return { success: true };
  }

  /* ----------------------------------------------------- public alert feed */
  /** Published, public, unexpired alerts. The same feed the map/banner uses. */
  @Get('alerts')
  listAlerts(@Query('category') category?: string, @Query('limit') limit?: string) {
    const parsed = Number(limit);
    return this.alerts.listPublic(
      category,
      Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 200) : 20,
    );
  }
}
