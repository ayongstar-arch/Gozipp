import {
  Controller,
  Get,
  Post,
  Param,
  Query,
  Body,
  Req,
  Res,
  UseGuards,
  ParseUUIDPipe,
} from '@nestjs/common';
import {
  NetworkEnabledGuard,
  NetworkJwtFamilyGuard,
  NetworkTokenFamilies,
  TenantGuard,
  OrgRolesGuard,
  OrgRoles,
} from './network-tenant.guards';
import { OrgPortalService, OrgActorContext } from './org-portal.service';
import {
  CreateShuttleRouteDto,
  CreateShuttleStopDto,
  CreateOrgProviderDto,
  ReviewCitizenMembershipDto,
  CreateOrgVehicleDto,
  VerifyOrgVehicleDto,
  CreateOrgServiceAreaDto,
  UpdateOrgServiceAreaDto,
  ManualAssignRequestDto,
  OrgCancelRequestDto,
} from './r1-foundation.dtos';
import { Patch } from '@nestjs/common';

/**
 * Tenant-scoped Organization Portal API (/api/v1/network/org/*).
 * Enforces KillSwitch -> JWT Family (MFA required) -> TenantGuard -> OrgRolesGuard + RLS.
 */
@Controller('network/org')
@UseGuards(NetworkEnabledGuard, NetworkJwtFamilyGuard, TenantGuard, OrgRolesGuard)
@NetworkTokenFamilies('NETWORK_ORG_STAFF')
export class NetworkOrgController {
  constructor(private readonly orgPortal: OrgPortalService) {}

  private actor(req: any): OrgActorContext {
    return {
      organizationId: req.tenant.organizationId,
      actorId: req.user.id,
      actorRole: req.user.role,
    };
  }

  @Get('service-areas')
  @OrgRoles('ORG_VIEWER')
  listServiceAreas(@Req() req: any) {
    return this.orgPortal.listServiceAreas(req.tenant.organizationId);
  }

  @Post('service-areas')
  @OrgRoles('ORG_ADMIN')
  createServiceArea(@Body() dto: CreateOrgServiceAreaDto, @Req() req: any) {
    return this.orgPortal.createServiceArea(this.actor(req), dto);
  }

  @Patch('service-areas/:areaId')
  @OrgRoles('ORG_ADMIN')
  updateServiceArea(
    @Param('areaId', ParseUUIDPipe) areaId: string,
    @Body() dto: UpdateOrgServiceAreaDto,
    @Req() req: any,
  ) {
    return this.orgPortal.updateServiceArea(this.actor(req), areaId, dto);
  }

  @Get('vehicles')
  @OrgRoles('ORG_DISPATCHER')
  listVehicles(@Req() req: any) {
    return this.orgPortal.listVehicles(req.tenant.organizationId);
  }

  @Post('vehicles')
  @OrgRoles('ORG_ADMIN')
  createVehicle(@Body() dto: CreateOrgVehicleDto, @Req() req: any) {
    return this.orgPortal.createVehicle(this.actor(req), dto);
  }

  @Post('vehicles/:vehicleId/verify')
  @OrgRoles('ORG_ADMIN')
  verifyVehicle(
    @Param('vehicleId', ParseUUIDPipe) vehicleId: string,
    @Body() dto: VerifyOrgVehicleDto,
    @Req() req: any,
  ) {
    return this.orgPortal.verifyVehicle(this.actor(req), vehicleId, dto);
  }

  @Get('routes')
  @OrgRoles('ORG_VIEWER')
  listRoutes(@Req() req: any) {
    return this.orgPortal.listRoutes(req.tenant.organizationId);
  }

  @Post('routes')
  @OrgRoles('ORG_ADMIN')
  createRoute(@Body() dto: CreateShuttleRouteDto, @Req() req: any) {
    return this.orgPortal.createRoute(this.actor(req), dto);
  }

  @Post('routes/:routeId/stops')
  @OrgRoles('ORG_ADMIN')
  addStop(
    @Param('routeId', ParseUUIDPipe) routeId: string,
    @Body() dto: CreateShuttleStopDto,
    @Req() req: any,
  ) {
    return this.orgPortal.addStop(this.actor(req), routeId, dto);
  }

  @Get('providers')
  @OrgRoles('ORG_DISPATCHER')
  listProviders(@Req() req: any) {
    return this.orgPortal.listProviders(req.tenant.organizationId);
  }

  @Post('providers')
  @OrgRoles('ORG_ADMIN')
  createProvider(@Body() dto: CreateOrgProviderDto, @Req() req: any) {
    return this.orgPortal.createProvider(this.actor(req), dto);
  }

  @Get('memberships')
  @OrgRoles('ORG_DISPATCHER')
  listMemberships(@Req() req: any) {
    return this.orgPortal.listMemberships(req.tenant.organizationId);
  }

  @Post('memberships/:membershipId/review')
  @OrgRoles('ORG_DISPATCHER')
  reviewMembership(
    @Param('membershipId', ParseUUIDPipe) membershipId: string,
    @Body() dto: ReviewCitizenMembershipDto,
    @Req() req: any,
  ) {
    return this.orgPortal.reviewMembership(this.actor(req), membershipId, dto);
  }

  @Get('dispatch/live')
  @OrgRoles('ORG_VIEWER')
  getLiveDispatch(@Req() req: any) {
    return this.orgPortal.getLiveDispatch(req.tenant.organizationId, req.user.role);
  }

  @Post('requests/:requestId/assign')
  @OrgRoles('ORG_DISPATCHER')
  manualAssignRequest(
    @Param('requestId', ParseUUIDPipe) requestId: string,
    @Body() dto: ManualAssignRequestDto,
    @Req() req: any,
  ) {
    return this.orgPortal.manualAssignRequest(this.actor(req), requestId, dto);
  }

  @Post('requests/:requestId/cancel')
  @OrgRoles('ORG_DISPATCHER')
  cancelRequestByOrg(
    @Param('requestId', ParseUUIDPipe) requestId: string,
    @Body() dto: OrgCancelRequestDto,
    @Req() req: any,
  ) {
    return this.orgPortal.cancelRequestByOrg(this.actor(req), requestId, dto);
  }

  @Get('audit-logs')
  @OrgRoles('ORG_VIEWER')
  listAuditLogs(
    @Req() req: any,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ) {
    return this.orgPortal.listAuditLogs(
      req.tenant.organizationId,
      cursor,
      limit ? Number(limit) : undefined,
    );
  }

  @Get('reports/funding-utilization')
  @OrgRoles('ORG_VIEWER')
  async getFundingReport(
    @Req() req: any,
    @Res({ passthrough: true }) res: any,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('format') format = 'json',
  ) {
    const report = await this.orgPortal.getFundingUtilizationReport(
      req.tenant.organizationId,
      from,
      to,
    );
    if (format === 'csv' && res) {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="funding-utilization.csv"');
      return this.orgPortal.formatFundingReportCsv(report);
    }
    return report;
  }
}
