import {
  Controller,
  Get,
  Post,
  Param,
  Body,
  Req,
  UseGuards,
  ParseUUIDPipe,
} from '@nestjs/common';
import {
  NetworkEnabledGuard,
  NetworkJwtFamilyGuard,
  NetworkTokenFamilies,
  TenantGuard,
} from './network-tenant.guards';
import { ProviderPortalService, ProviderContext } from './provider-portal.service';
import {
  StartProviderShiftDto,
  ProviderLocationDto,
  RecordBoardingsDto,
  ProviderPushTokenDto,
} from './r1-shuttle.dtos';

/**
 * Self-service Public Provider endpoints (/api/v1/network/provider/*).
 * Enforces KillSwitch -> NETWORK_PROVIDER JWT -> TenantGuard (ADR-001 isolated).
 */
@Controller('network/provider')
@UseGuards(NetworkEnabledGuard, NetworkJwtFamilyGuard, TenantGuard)
@NetworkTokenFamilies('NETWORK_PROVIDER')
export class NetworkProviderPortalController {
  constructor(private readonly providerPortal: ProviderPortalService) {}

  private ctx(req: any): ProviderContext {
    return {
      providerId: req.user.id,
      organizationId: req.tenant.organizationId,
    };
  }

  @Get('catalog')
  getCatalog(@Req() req: any) {
    return this.providerPortal.getCatalog(req.tenant.organizationId);
  }

  @Get('offers/pending')
  listPendingOffers(@Req() req: any) {
    return this.providerPortal.listPendingOffers(this.ctx(req));
  }

  @Get('requests/active')
  getActiveRequest(@Req() req: any) {
    return this.providerPortal.getActiveRequest(this.ctx(req));
  }

  @Post('shifts/start')
  startShift(@Body() dto: StartProviderShiftDto, @Req() req: any) {
    return this.providerPortal.startShift(this.ctx(req), dto);
  }

  @Post('shifts/end')
  endShift(@Req() req: any) {
    return this.providerPortal.endShift(this.ctx(req));
  }

  @Post('location')
  updateLocation(@Body() dto: ProviderLocationDto, @Req() req: any) {
    return this.providerPortal.updateLocation(this.ctx(req), dto);
  }

  @Post('runs/:shiftId/stops/:stopId/arrive')
  arriveAtStop(
    @Param('shiftId', ParseUUIDPipe) shiftId: string,
    @Param('stopId', ParseUUIDPipe) stopId: string,
    @Body() dto: ProviderLocationDto,
    @Req() req: any,
  ) {
    return this.providerPortal.arriveAtStop(this.ctx(req), shiftId, stopId, dto.lat, dto.lng);
  }

  @Post('runs/:shiftId/boardings')
  recordBoardings(
    @Param('shiftId', ParseUUIDPipe) shiftId: string,
    @Body() dto: RecordBoardingsDto,
    @Req() req: any,
  ) {
    return this.providerPortal.recordBoardings(this.ctx(req), shiftId, dto.deltaCount);
  }

  @Post('offers/:offerId/accept')
  acceptOffer(@Param('offerId', ParseUUIDPipe) offerId: string, @Req() req: any) {
    return this.providerPortal.acceptOffer(this.ctx(req), offerId);
  }

  @Post('offers/:offerId/reject')
  rejectOffer(@Param('offerId', ParseUUIDPipe) offerId: string, @Req() req: any) {
    return this.providerPortal.rejectOffer(this.ctx(req), offerId);
  }

  @Post('requests/:requestId/arrive')
  arriveAtPickup(
    @Param('requestId', ParseUUIDPipe) requestId: string,
    @Body() dto: ProviderLocationDto,
    @Req() req: any,
  ) {
    return this.providerPortal.arriveAtPickup(this.ctx(req), requestId, dto.lat, dto.lng);
  }

  @Post('requests/:requestId/board')
  boardPassenger(@Param('requestId', ParseUUIDPipe) requestId: string, @Req() req: any) {
    return this.providerPortal.boardPassenger(this.ctx(req), requestId);
  }

  @Post('requests/:requestId/complete')
  completeRequest(@Param('requestId', ParseUUIDPipe) requestId: string, @Req() req: any) {
    return this.providerPortal.completeRequest(this.ctx(req), requestId);
  }

  @Post('requests/:requestId/no-show')
  markNoShow(@Param('requestId', ParseUUIDPipe) requestId: string, @Req() req: any) {
    return this.providerPortal.markNoShow(this.ctx(req), requestId);
  }

  @Post('push-token')
  registerPushToken(@Body() dto: ProviderPushTokenDto, @Req() req: any) {
    return this.providerPortal.registerPushToken(this.ctx(req), dto.token);
  }
}
