import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import {
  NetworkEnabledGuard,
  NetworkJwtFamilyGuard,
  NetworkTokenFamilies,
} from '../public-platform/network-tenant.guards';
import { DisasterAvailabilityService } from './disaster-availability.service';
import { DisasterCapabilityService } from './disaster-capability.service';
import { DisasterDispatchService } from './disaster-dispatch.service';
import { DisasterInboxService } from './disaster-inbox.service';
import { DisasterPushService } from './disaster-push.service';
import { DeclareProviderId } from './disaster-controller.util';
import {
  AssignmentProgressDto,
  DeclineOfferDto,
  SetAvailabilityDto,
} from './disaster-response.dtos';

/**
 * Rescue / volunteer team API (DAR §4, §6, §12).
 *
 * NETWORK_PROVIDER tokens only. A team can see and answer only assignments that
 * belong to its own provider id — it never receives another team's offers.
 */
@Controller('disaster/provider')
@UseGuards(NetworkEnabledGuard, NetworkJwtFamilyGuard)
@NetworkTokenFamilies('NETWORK_PROVIDER')
export class DisasterProviderController {
  constructor(
    private readonly dispatch: DisasterDispatchService,
    private readonly availability: DisasterAvailabilityService,
    private readonly capabilities: DisasterCapabilityService,
    private readonly inbox: DisasterInboxService,
    private readonly push: DisasterPushService,
  ) {}

  @Get('offers')
  listOffers(@Req() req: any) {
    return this.dispatch.listOffersForProvider(DeclareProviderId(req));
  }

  @Post('offers/:assignmentId/accept')
  accept(@Req() req: any, @Param('assignmentId', ParseUUIDPipe) assignmentId: string) {
    return this.dispatch.respond(assignmentId, 'ACCEPT', undefined, DeclareProviderId(req));
  }

  @Post('offers/:assignmentId/decline')
  decline(
    @Req() req: any,
    @Param('assignmentId', ParseUUIDPipe) assignmentId: string,
    @Body() dto: DeclineOfferDto,
  ) {
    return this.dispatch.respond(assignmentId, 'DECLINE', dto.reason, DeclareProviderId(req));
  }

  @Post('assignments/:assignmentId/progress')
  progress(
    @Req() req: any,
    @Param('assignmentId', ParseUUIDPipe) assignmentId: string,
    @Body() dto: AssignmentProgressDto,
  ) {
    return this.dispatch.progress(assignmentId, dto, DeclareProviderId(req));
  }

  @Get('availability')
  getAvailability(@Req() req: any) {
    return this.availability.get(DeclareProviderId(req));
  }

  @Post('availability')
  setAvailability(@Req() req: any, @Body() dto: SetAvailabilityDto) {
    const providerId = DeclareProviderId(req);
    return this.availability.set(providerId, dto, providerId);
  }

  @Get('capabilities')
  listCapabilities(@Req() req: any) {
    return this.capabilities.list(DeclareProviderId(req));
  }

  /* ------------------------------------------------- in-app notifications */

  /** The team's own inbox: offers, expiries and dispatch decisions. */
  @Get('notifications')
  listNotifications(@Req() req: any, @Query('limit') limit?: string) {
    const parsed = Number(limit);
    return this.inbox.list(
      { kind: 'PROVIDER', id: DeclareProviderId(req) },
      Number.isFinite(parsed) && parsed > 0 ? parsed : 50,
    );
  }

  @Post('notifications/read-all')
  readAllNotifications(@Req() req: any) {
    return this.inbox.markAllRead({ kind: 'PROVIDER', id: DeclareProviderId(req) });
  }

  @Post('notifications/:notificationId/read')
  readNotification(@Req() req: any, @Param('notificationId') notificationId: string) {
    return this.inbox.markRead(
      { kind: 'PROVIDER', id: DeclareProviderId(req) },
      notificationId,
    );
  }

  /* ------------------------------------------------------------- push tokens */

  /** Background Web Push for this team's devices, so an offer is not missed. */
  @Post('push-token')
  async registerPushToken(@Req() req: any, @Body() body: { token?: string }) {
    const token = String(body?.token || '').trim();
    if (token.length < 20 || token.length > 4096) return { success: false };
    await this.push.addToken('provider', DeclareProviderId(req), token);
    return { success: true };
  }

  @Post('push-token/remove')
  async removePushToken(@Req() req: any, @Body() body: { token?: string }) {
    if (body?.token) {
      await this.push.removeToken('provider', DeclareProviderId(req), String(body.token));
    }
    return { success: true };
  }
}
