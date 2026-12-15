import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../common/guards';
import { RouteRequestDto } from './routing.dto';
import { RoutingService } from './routing.service';

/**
 * Routing + display-only ETA (RTP Phase 3).
 * Route: POST /api/v1/routing/route
 * Authenticated only; returns a routed polyline and ETA with `appliesToFare:false`.
 */
@Controller('routing')
export class RoutingController {
  constructor(private readonly routingService: RoutingService) {}

  @Post('route')
  @UseGuards(AuthGuard)
  async route(@Body() body: RouteRequestDto) {
    return this.routingService.getRoute(body);
  }
}
