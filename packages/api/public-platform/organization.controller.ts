import { Body, Controller, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AuthGuard, RolesGuard } from '../common/guards';
import { Roles } from '../common/decorators';
import { OrganizationRegistryService } from './organization-registry.service';
import { CreateOrganizationDto, UpdateOrganizationStatusDto, AddOrganizationMemberDto } from './dtos';

const NETWORK_ADMIN_ROLES = ['ADMIN', 'OPERATIONS', 'SUPER_ADMIN'];

/** GOZIPP Public — Organization Registry. Admin-managed for now; tenant self-service portal is a later stage. */
@Controller('network/organizations')
@UseGuards(AuthGuard, RolesGuard)
export class NetworkOrganizationController {
  constructor(private readonly orgs: OrganizationRegistryService) {}

  @Post()
  @Roles(...NETWORK_ADMIN_ROLES)
  create(@Body() dto: CreateOrganizationDto, @Req() req: any) {
    return this.orgs.create(dto, req.user.sub);
  }

  @Get()
  @Roles(...NETWORK_ADMIN_ROLES, 'AUDITOR', 'SUPPORT')
  list(@Query('status') status?: string, @Query('domain') domain?: string) {
    return this.orgs.list({ status, domain });
  }

  @Get(':id')
  @Roles(...NETWORK_ADMIN_ROLES, 'AUDITOR', 'SUPPORT')
  findOne(@Param('id') id: string) {
    return this.orgs.findOne(id);
  }

  @Post(':id/status')
  @Roles(...NETWORK_ADMIN_ROLES)
  setStatus(@Param('id') id: string, @Body() dto: UpdateOrganizationStatusDto, @Req() req: any) {
    return this.orgs.setStatus(id, dto.status, req.user.sub, dto.reason);
  }

  @Post(':id/members')
  @Roles(...NETWORK_ADMIN_ROLES)
  addMember(@Param('id') id: string, @Body() dto: AddOrganizationMemberDto, @Req() req: any) {
    return this.orgs.addMember(id, dto, req.user.sub);
  }

  @Get(':id/members')
  @Roles(...NETWORK_ADMIN_ROLES, 'AUDITOR', 'SUPPORT')
  listMembers(@Param('id') id: string) {
    return this.orgs.listMembers(id);
  }
}
