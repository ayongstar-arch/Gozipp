import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  NetworkEnabledGuard,
  NetworkJwtFamilyGuard,
  NetworkTokenFamilies,
  OrgRoles,
  OrgRolesGuard,
  TenantGuard,
} from '../public-platform/network-tenant.guards';
import { OrgActorContext } from '../public-platform/org-portal.service';
import { HospitalDispatchService } from './hospital-dispatch.service';
import { HospitalTopologyService } from './hospital-topology.service';
import { HospitalOrgRequest } from './hospital-wheelchair.constants';
import {
  CreateSupervisorAssistedRequestDto,
  SupervisorCancelRequestDto,
  SupervisorManualAssignDto,
} from './hospital-wheelchair.dtos';

@Controller(['hospital-wheelchair/supervisor', 'network/hospital-wheelchair/supervisor'])
@UseGuards(NetworkEnabledGuard, NetworkJwtFamilyGuard, TenantGuard, OrgRolesGuard)
@NetworkTokenFamilies('NETWORK_ORG_STAFF')
export class HospitalSupervisorController {
  constructor(
    private readonly dispatch: HospitalDispatchService,
    private readonly topology: HospitalTopologyService,
  ) {}

  private orgId(req: HospitalOrgRequest): string {
    const id = req.tenant?.organizationId;
    if (!id) {
      throw new ForbiddenException('Missing verified hospital organization context');
    }
    return id;
  }

  private actor(req: HospitalOrgRequest): OrgActorContext {
    const organizationId = this.orgId(req);
    const actorId = req.user?.id;
    const actorRole = req.user?.role;
    if (!actorId || !actorRole) {
      throw new ForbiddenException('Missing verified organization actor context');
    }
    return { organizationId, actorId, actorRole };
  }

  @Get('board')
  @OrgRoles('ORG_VIEWER')
  getBoard(@Req() req: HospitalOrgRequest) {
    return this.dispatch.getSupervisorBoard(this.orgId(req), req.user?.role || 'ORG_VIEWER');
  }

  @Get('topology')
  @OrgRoles('ORG_VIEWER')
  getTopology(@Req() req: HospitalOrgRequest) {
    return this.topology.listTopology(this.orgId(req));
  }

  @Post('requests')
  @OrgRoles('ORG_DISPATCHER')
  createAssistedRequest(
    @Body() dto: CreateSupervisorAssistedRequestDto,
    @Req() req: HospitalOrgRequest,
  ) {
    return this.dispatch.supervisorCreateAssistedRequest(this.actor(req), dto);
  }

  @Post('requests/:id/assign')
  @OrgRoles('ORG_DISPATCHER')
  manualAssign(
    @Param('id', ParseUUIDPipe) requestId: string,
    @Body() dto: SupervisorManualAssignDto,
    @Req() req: HospitalOrgRequest,
  ) {
    return this.dispatch.supervisorManualAssign(this.actor(req), requestId, dto);
  }

  @Post('requests/:id/cancel')
  @OrgRoles('ORG_DISPATCHER')
  cancelRequest(
    @Param('id', ParseUUIDPipe) requestId: string,
    @Body() dto: SupervisorCancelRequestDto,
    @Req() req: HospitalOrgRequest,
  ) {
    return this.dispatch.supervisorCancelRequest(this.actor(req), requestId, dto);
  }
}
