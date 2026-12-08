import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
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
import { HospitalTopologyService } from './hospital-topology.service';
import { HospitalStaffService } from './hospital-staff.service';
import { HospitalAssetService } from './hospital-asset.service';
import { HospitalDispatchService } from './hospital-dispatch.service';
import {
  CreateHospitalBuildingDto,
  CreateHospitalFloorDto,
  CreateHospitalPickupPointDto,
  CreateHospitalStaffDto,
  CreateHospitalZoneDto,
  CreateWheelchairAssetDto,
  InviteHospitalStaffDto,
  UpdateHospitalStaffStatusDto,
  UpdateWheelchairAssetStatusDto,
} from './hospital-wheelchair.dtos';

@Controller(['hospital-wheelchair/admin', 'network/hospital-wheelchair/admin'])
@UseGuards(NetworkEnabledGuard, NetworkJwtFamilyGuard, TenantGuard, OrgRolesGuard)
@NetworkTokenFamilies('NETWORK_ORG_STAFF')
export class HospitalAdminController {
  constructor(
    private readonly topology: HospitalTopologyService,
    private readonly staff: HospitalStaffService,
    private readonly assets: HospitalAssetService,
    private readonly dispatch: HospitalDispatchService,
  ) {}

  private actor(req: any): OrgActorContext {
    return {
      organizationId: req.tenant.organizationId,
      actorId: req.user.id,
      actorRole: req.user.role,
    };
  }

  @Get('topology')
  @OrgRoles('ORG_VIEWER')
  listTopology(@Req() req: any) {
    return this.topology.listTopology(req.tenant.organizationId);
  }

  @Post('topology/buildings')
  @OrgRoles('ORG_ADMIN')
  createBuilding(@Body() dto: CreateHospitalBuildingDto, @Req() req: any) {
    return this.topology.createBuilding(this.actor(req), dto);
  }

  @Post('topology/floors')
  @OrgRoles('ORG_ADMIN')
  createFloor(@Body() dto: CreateHospitalFloorDto, @Req() req: any) {
    return this.topology.createFloor(this.actor(req), dto);
  }

  @Post('topology/zones')
  @OrgRoles('ORG_ADMIN')
  createZone(@Body() dto: CreateHospitalZoneDto, @Req() req: any) {
    return this.topology.createZone(this.actor(req), dto);
  }

  @Post('topology/pickup-points')
  @OrgRoles('ORG_ADMIN')
  createPickupPoint(@Body() dto: CreateHospitalPickupPointDto, @Req() req: any) {
    return this.topology.createPickupPoint(this.actor(req), dto);
  }

  @Post('topology/pickup-points/:id/regenerate-qr')
  @OrgRoles('ORG_ADMIN')
  regenerateQr(@Param('id', ParseUUIDPipe) id: string, @Req() req: any) {
    return this.topology.regeneratePickupQr(this.actor(req), id);
  }

  @Get('staff')
  @OrgRoles('ORG_DISPATCHER')
  listStaff(@Req() req: any) {
    return this.staff.listStaff(req.tenant.organizationId);
  }

  @Post('staff')
  @OrgRoles('ORG_ADMIN')
  createStaff(@Body() dto: CreateHospitalStaffDto, @Req() req: any) {
    return this.staff.createStaff(this.actor(req), dto);
  }

  @Post('staff/:id/invite')
  @OrgRoles('ORG_ADMIN')
  inviteStaff(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: InviteHospitalStaffDto,
    @Req() req: any,
  ) {
    return this.staff.inviteStaff(this.actor(req), id, dto);
  }

  @Patch('staff/:id/status')
  @OrgRoles('ORG_ADMIN')
  updateStaffStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateHospitalStaffStatusDto,
    @Req() req: any,
  ) {
    return this.staff.updateStaffStatus(this.actor(req), id, dto);
  }

  @Get('wheelchairs')
  @OrgRoles('ORG_DISPATCHER')
  listAssets(@Req() req: any) {
    return this.assets.listAssets(req.tenant.organizationId);
  }

  @Post('wheelchairs')
  @OrgRoles('ORG_ADMIN')
  createAsset(@Body() dto: CreateWheelchairAssetDto, @Req() req: any) {
    return this.assets.createAsset(this.actor(req), dto);
  }

  @Patch('wheelchairs/:id/status')
  @OrgRoles('ORG_ADMIN')
  updateAssetStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateWheelchairAssetStatusDto,
    @Req() req: any,
  ) {
    return this.assets.updateAssetStatus(this.actor(req), id, dto);
  }

  @Get('reports/sla')
  @OrgRoles('ORG_DISPATCHER')
  getSlaReport(
    @Req() req: any,
    @Query('from') fromIso?: string,
    @Query('to') toIso?: string,
  ) {
    return this.dispatch.getSlaReport(req.tenant.organizationId, fromIso, toIso);
  }
}
