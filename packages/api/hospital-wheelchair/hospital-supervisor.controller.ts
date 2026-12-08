import {
  Body,
  Controller,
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

  private actor(req: any): OrgActorContext {
    return {
      organizationId: req.tenant.organizationId,
      actorId: req.user.id,
      actorRole: req.user.role,
    };
  }

  @Get('board')
  @OrgRoles('ORG_VIEWER')
  getBoard(@Req() req: any) {
    return this.dispatch.getSupervisorBoard(req.tenant.organizationId, req.user.role);
  }

  @Get('topology')
  @OrgRoles('ORG_VIEWER')
  getTopology(@Req() req: any) {
    return this.topology.listTopology(req.tenant.organizationId);
  }

  @Post('requests')
  @OrgRoles('ORG_DISPATCHER')
  createAssistedRequest(
    @Body() dto: CreateSupervisorAssistedRequestDto,
    @Req() req: any,
  ) {
    return this.dispatch.supervisorCreateAssistedRequest(this.actor(req), dto);
  }

  @Post('requests/:id/assign')
  @OrgRoles('ORG_DISPATCHER')
  manualAssign(
    @Param('id', ParseUUIDPipe) requestId: string,
    @Body() dto: SupervisorManualAssignDto,
    @Req() req: any,
  ) {
    return this.dispatch.supervisorManualAssign(this.actor(req), requestId, dto);
  }

  @Post('requests/:id/cancel')
  @OrgRoles('ORG_DISPATCHER')
  cancelRequest(
    @Param('id', ParseUUIDPipe) requestId: string,
    @Body() dto: SupervisorCancelRequestDto,
    @Req() req: any,
  ) {
    return this.dispatch.supervisorCancelRequest(this.actor(req), requestId, dto);
  }
}
