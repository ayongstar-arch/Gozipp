import { Body, Controller, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AuthGuard, RolesGuard } from '../common/guards';
import { Roles } from '../common/decorators';
import { ServiceAreaService } from './service-area.service';
import { CreateServiceAreaDto } from './dtos';

const NETWORK_ADMIN_ROLES = ['ADMIN', 'OPERATIONS', 'REGIONAL_ADMIN', 'SUPER_ADMIN'];

/** GOZIPP Public — Service Areas. Center+radius for Foundation; boundary polygon is reserved for later. */
@Controller('network/service-areas')
@UseGuards(AuthGuard, RolesGuard)
export class NetworkServiceAreaController {
  constructor(private readonly areas: ServiceAreaService) {}

  @Post()
  @Roles(...NETWORK_ADMIN_ROLES)
  create(@Body() dto: CreateServiceAreaDto, @Req() req: any) {
    return this.areas.create(dto, req.user.sub);
  }

  @Get()
  @Roles(...NETWORK_ADMIN_ROLES, 'AUDITOR', 'SUPPORT')
  list(@Query('organizationId') organizationId?: string, @Query('serviceTypeId') serviceTypeId?: string, @Query('activeOnly') activeOnly?: string) {
    return this.areas.list({ organizationId, serviceTypeId, activeOnly: activeOnly === 'true' });
  }

  @Get('contains')
  @Roles(...NETWORK_ADMIN_ROLES, 'AUDITOR', 'SUPPORT')
  findContaining(@Query('lat') lat: string, @Query('lng') lng: string) {
    return this.areas.findContaining(parseFloat(lat), parseFloat(lng));
  }

  @Patch(':id/active')
  @Roles(...NETWORK_ADMIN_ROLES)
  setActive(@Param('id') id: string, @Body('isActive') isActive: boolean, @Req() req: any) {
    return this.areas.setActive(id, !!isActive, req.user.sub);
  }
}
