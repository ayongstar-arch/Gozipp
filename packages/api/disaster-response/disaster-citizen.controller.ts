import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import {
  NetworkEnabledGuard,
  NetworkJwtFamilyGuard,
  NetworkTokenFamilies,
} from '../public-platform/network-tenant.guards';
import { DisasterIncidentService } from './disaster-incident.service';
import { CreateIncidentDto } from './disaster-response.dtos';

/**
 * Citizen disaster assistance API (DAR §5).
 *
 * PASSENGER tokens only: a commercial DRIVER token must never be able to file
 * or read a citizen's assistance request. Citizens can only ever see incidents
 * they created themselves.
 */
@Controller('disaster/me')
@UseGuards(NetworkEnabledGuard, NetworkJwtFamilyGuard)
@NetworkTokenFamilies('PASSENGER')
export class DisasterCitizenController {
  constructor(private readonly incidents: DisasterIncidentService) {}

  @Post('requests')
  create(@Req() req: any, @Body() dto: CreateIncidentDto) {
    return this.incidents.create(req.user?.id, dto);
  }

  @Get('requests')
  list(@Req() req: any) {
    return this.incidents.listForCitizen(req.user?.id);
  }

  @Get('requests/:incidentId')
  async getOne(@Req() req: any, @Param('incidentId', ParseUUIDPipe) incidentId: string) {
    const incident = await this.incidents.getById(incidentId);
    if (incident.requesterUserId && incident.requesterUserId !== req.user?.id) {
      // Same answer as "not found": never confirm that someone else's request exists.
      return this.incidents.getById('00000000-0000-0000-0000-000000000000');
    }
    return incident;
  }
}
