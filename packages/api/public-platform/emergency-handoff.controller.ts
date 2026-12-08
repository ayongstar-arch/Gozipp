import { Controller, Post, Body, Req, UseGuards } from '@nestjs/common';
import {
  NetworkEnabledGuard,
  NetworkJwtFamilyGuard,
  NetworkTokenFamilies,
} from './network-tenant.guards';
import { EmergencyHandoffService } from './emergency-handoff.service';
import { Emergency1669HandoffDto } from './r1-foundation.dtos';

/**
 * ADR-003 Citizen 1669 Coordinate Card & Handoff Controller.
 * Explicitly restricted to PASSENGER JWTs; commercial DRIVER tokens are blocked.
 */
@Controller('network/citizen/emergency')
@UseGuards(NetworkEnabledGuard, NetworkJwtFamilyGuard)
@NetworkTokenFamilies('PASSENGER')
export class NetworkEmergencyController {
  constructor(private readonly emergencyService: EmergencyHandoffService) {}

  @Post('1669-handoff')
  handoff1669(@Body() dto: Emergency1669HandoffDto, @Req() req: any) {
    return this.emergencyService.create1669Handoff(req.user.id, dto);
  }
}
