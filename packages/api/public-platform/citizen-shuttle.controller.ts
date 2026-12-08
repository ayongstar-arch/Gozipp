import {
  Controller,
  Get,
  Post,
  Param,
  Query,
  Body,
  Headers,
  Req,
  UseGuards,
  ParseUUIDPipe,
} from '@nestjs/common';
import {
  NetworkEnabledGuard,
  NetworkJwtFamilyGuard,
  NetworkTokenFamilies,
} from './network-tenant.guards';
import { CitizenShuttleService } from './citizen-shuttle.service';
import {
  CreateCitizenShuttleRequestDto,
  CancelCitizenRequestDto,
  JoinOrganizationMembershipDto,
} from './r1-shuttle.dtos';

/**
 * Citizen Community Shuttle API (/api/v1/network/citizen/*).
 * Strictly PASSENGER JWTs — commercial DRIVER tokens are rejected (ADR-001).
 */
@Controller('network/citizen')
@UseGuards(NetworkEnabledGuard, NetworkJwtFamilyGuard)
@NetworkTokenFamilies('PASSENGER')
export class NetworkCitizenShuttleController {
  constructor(private readonly citizenService: CitizenShuttleService) {}

  @Get('memberships')
  listMemberships(@Req() req: any) {
    return this.citizenService.listMemberships(req.user.id);
  }

  @Post('memberships/join')
  joinMembership(@Body() dto: JoinOrganizationMembershipDto, @Req() req: any) {
    return this.citizenService.joinMembership(req.user.id, dto);
  }

  @Get('organizations/nearby')
  discoverNearby(@Query('lat') lat: string, @Query('lng') lng: string) {
    return this.citizenService.discoverNearbyOrganizations(parseFloat(lat), parseFloat(lng));
  }

  @Get('organizations/:orgId/routes')
  listOrgRoutes(@Param('orgId', ParseUUIDPipe) orgId: string, @Req() req: any) {
    return this.citizenService.listOrgRoutes(orgId, req.user.id);
  }

  @Get('routes/:routeId/live')
  getRouteLive(@Param('routeId', ParseUUIDPipe) routeId: string, @Req() req: any) {
    return this.citizenService.getRouteLive(routeId, req.user.id);
  }

  @Post('requests')
  createRequest(
    @Body() dto: CreateCitizenShuttleRequestDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: any,
  ) {
    return this.citizenService.createShuttleRequest(req.user.id, idempotencyKey, dto);
  }

  @Get('requests/:id')
  getRequest(@Param('id', ParseUUIDPipe) id: string, @Req() req: any) {
    return this.citizenService.getCitizenRequest(req.user.id, id);
  }

  @Post('requests/:id/cancel')
  cancelRequest(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CancelCitizenRequestDto,
    @Req() req: any,
  ) {
    return this.citizenService.cancelCitizenRequest(req.user.id, id, dto?.reason);
  }
}
