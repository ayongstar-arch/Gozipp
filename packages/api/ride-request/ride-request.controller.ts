import { Controller, Post, Body, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../common/guards';
import { RideRequestService } from './ride-request.service';
import { RideRequestDto } from './ride-request.dto';

/**
 * Ride Request & Booking (RTP Stage 4 / Stage 4 Dual Mobility).
 *
 * Endpoints:
 *   POST /api/v1/ride-request/estimate  - fare estimation (display-only ETA)
 *   POST /api/v1/ride-request/request  - book a ride (ACID transaction + outbox)
 *
 * HARD INVARIANT: every response carries `appliesToFare: false`. The output here
 * is for display (map, booking screen) and MUST never feed pricing, the DLT meter
 * or the `trips.fare` / `trips.credits_used` columns.
 */
@Controller('ride-request')
export class RideRequestController {
  constructor(private readonly rideRequestService: RideRequestService) {}

  /** POST /api/v1/ride-request/estimate */
  @Post('estimate')
  @UseGuards(AuthGuard)
  async estimate(@Body() dto: RideRequestDto) {
    return this.rideRequestService.estimateFare(dto);
  }

  /** POST /api/v1/ride-request/request */
  @Post('request')
  @UseGuards(AuthGuard)
  async request(@Body() dto: RideRequestDto) {
    return this.rideRequestService.requestRide(dto);
  }
}