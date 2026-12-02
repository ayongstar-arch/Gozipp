import { Body, Controller, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AuthGuard, RolesGuard } from '../common/guards';
import { Roles } from '../common/decorators';
import { ServiceCatalogService } from './service-catalog.service';
import { CreateServiceTypeDto } from './dtos';

const NETWORK_ADMIN_ROLES = ['ADMIN', 'OPERATIONS', 'SUPER_ADMIN'];

/** GOZIPP Public — Service Catalog (what each domain offers, and what verifying it requires). */
@Controller('network/service-types')
@UseGuards(AuthGuard, RolesGuard)
export class NetworkServiceCatalogController {
  constructor(private readonly catalog: ServiceCatalogService) {}

  @Post()
  @Roles(...NETWORK_ADMIN_ROLES)
  create(@Body() dto: CreateServiceTypeDto, @Req() req: any) {
    return this.catalog.create(dto, req.user.sub);
  }

  @Get()
  @Roles(...NETWORK_ADMIN_ROLES, 'AUDITOR', 'SUPPORT', 'MARKETING')
  list(@Query('domain') domain?: string, @Query('activeOnly') activeOnly?: string) {
    return this.catalog.list({ domain, activeOnly: activeOnly === 'true' });
  }

  @Patch(':id/active')
  @Roles(...NETWORK_ADMIN_ROLES)
  setActive(@Param('id') id: string, @Body('isActive') isActive: boolean, @Req() req: any) {
    return this.catalog.setActive(id, !!isActive, req.user.sub);
  }
}
