import {
  Controller, Post, Get, Body, Query, Param,
  UseGuards, Req, HttpCode, HttpStatus, Logger,
  Delete, Res, BadRequestException
} from '@nestjs/common';
import { Response } from 'express';
import { Throttle } from '@nestjs/throttler';
import { PassengerService } from './passenger.service';
import {
  RideRequestDto, PassengerRequestOtpDto,
  PassengerVerifyOtpDto, PassengerRegisterDto,
  FareEstimateDto
} from './dtos';
import { AuthGuard, RolesGuard } from './common/guards';
import { otpContextFrom } from './common/otp-guard';
import { Roles } from './common/decorators';
import { setAuthCookies } from './common/cookie.util';

// ===== PASSENGER AUTH & PROFILE =====
@Controller('passenger')
export class PassengerController {
  private readonly logger = new Logger(PassengerController.name);

  constructor(private readonly passengerService: PassengerService) { }

  // --- PUBLIC ENDPOINTS (No Auth Required) ---

  /** GET /api/v1/passenger/pricing-config */
  @Get('pricing-config')
  async getPricingConfig() {
    return this.passengerService.getPricingConfig();
  }

  /** POST /api/v1/passenger/otp */
  @Post('otp')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 3, ttl: 900000 } }) // Max 3 OTPs per 15 minutes
  async requestOtp(@Body() body: PassengerRequestOtpDto, @Req() req: any) {
    return this.passengerService.requestOtp(body.phoneNumber, 'REGISTER', otpContextFrom(req, body));
  }

  /** POST /api/v1/passenger/request-otp (legacy alias) */
  @Post('request-otp')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 3, ttl: 900000 } })
  async requestOtpLegacy(@Body() body: PassengerRequestOtpDto, @Req() req: any) {
    return this.passengerService.requestOtp(body.phoneNumber, 'REGISTER', otpContextFrom(req, body));
  }

  /** POST /api/v1/passenger/login */
  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(@Body() body: PassengerVerifyOtpDto, @Req() req: any, @Res({ passthrough: true }) res: Response) {
    return this.passengerService.login(body.phoneNumber, body.otp, {
      ipAddress: req.ip,
      deviceId: req.headers['x-device-id'],
      deviceName: req.headers['x-device-name'],
    });
  }

  /** POST /api/v1/passenger/register */
  @Post('register')
  async register(@Body() body: PassengerRegisterDto, @Req() req: any, @Res({ passthrough: true }) res: Response) {
    const result = await this.passengerService.register(body, {
      ipAddress: req.ip,
      deviceId: req.headers['x-device-id'],
      deviceName: req.headers['x-device-name'],
    });
    if (result.accessToken) {
      setAuthCookies(res, result.accessToken, result.refreshToken);
      delete result.accessToken;
      delete result.refreshToken;
    }
    return result;
  }

  // --- PROTECTED ENDPOINTS (Auth Required) ---

  /** GET /api/v1/passenger/me */
  @Get('me')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('PASSENGER')
  async getMe(@Req() req: any) {
    // This allows the frontend to restore session state from the HttpOnly cookie
    const profile = await this.passengerService.getProfile(req.user.sub);
    return {
      success: true,
      user: {
        id: profile.id,
        name: profile.name,
        phone: profile.phone,
        email: profile.email,
        pointsBalance: profile.pointsBalance,
        freeRidesRemaining: profile.freeRidesRemaining,
      }
    };
  }

  /** GET /api/v1/passenger/profile */
  @Get('profile')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('PASSENGER')
  async getProfile(@Req() req: any) {
    return this.passengerService.getProfile(req.user.sub);
  }

  /** GET /api/v1/passenger/trips?page=1&limit=10 */
  @Get('trips')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('PASSENGER')
  async getMyTrips(
    @Req() req: any,
    @Query('page') page = '1',
    @Query('limit') limit = '10',
  ) {
    return this.passengerService.getPassengerTrips(
      req.user.sub,
      parseInt(page),
      parseInt(limit),
    );
  }

  /** GET /api/v1/passenger/drivers/search?q=... */
  @Get('drivers/search')
  async searchDrivers(@Query('q') query: string) {
    return this.passengerService.lookupDrivers(query || '');
  }

  /** GET /api/v1/passenger/drivers/candidates?stationId=... */
  @Get('drivers/candidates')
  async getFavoriteCandidates(@Query('stationId') stationId?: string) {
    return this.passengerService.getFavoriteCandidates(stationId);
  }

  /** GET /api/v1/passenger/nearby-drivers?lat=...&lng=...&radiusKm=5&serviceType=MOTO|TAXI */
  @Get('nearby-drivers')
  async getNearbyDrivers(
    @Query('lat') lat: string,
    @Query('lng') lng: string,
    @Query('radiusKm') radiusKm = '5',
    @Query('serviceType') serviceType?: 'MOTO' | 'TAXI',
  ) {
    return this.passengerService.getNearbyDrivers(
      parseFloat(lat),
      parseFloat(lng),
      parseFloat(radiusKm) || 5,
      serviceType,
    );
  }

  /** GET /api/v1/passenger/demand-heatmap?lat=...&lng=... */
  @Get('demand-heatmap')
  async getDemandHeatmap(@Query('lat') lat: string, @Query('lng') lng: string) {
    return this.passengerService.getDemandHeatmap(parseFloat(lat), parseFloat(lng));
  }

  /** GET /api/v1/passenger/service-availability?lat=...&lng=...&serviceType=MOTO|TAXI */
  @Get('service-availability')
  async getServiceAvailability(
    @Query('lat') lat: string,
    @Query('lng') lng: string,
    @Query('serviceType') serviceType?: string,
  ) {
    return this.passengerService.checkServiceAvailability(parseFloat(lat), parseFloat(lng), serviceType);
  }
}

// ===== RIDE OPERATIONS =====
@Controller('passenger/ride')
export class RideController {
  private readonly logger = new Logger(RideController.name);

  constructor(private readonly passengerService: PassengerService) { }

  /** POST /api/v1/passenger/ride/fare-estimate (Stage 4) */
  @Post('fare-estimate')
  @UseGuards(AuthGuard)
  async getFareEstimate(@Body() body: FareEstimateDto) {
    return this.passengerService.getFareEstimate(body);
  }

  /** POST /api/v1/passenger/ride/request */
  @Post('request')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('PASSENGER')
  async requestRide(@Body() body: RideRequestDto, @Req() req: any) {
    try {
      // Inject Idempotency-Key from headers if present
      const idempotencyKey = req.headers['idempotency-key'] || req.headers['x-idempotency-key'];
      if (idempotencyKey && typeof idempotencyKey === 'string') {
        body.idempotencyKey = idempotencyKey;
      }

      // Inject passengerId from JWT token (don't trust client-sent ID)
      const tokenSub = req.user?.sub || req.user?.id;
      const clientSentId = body.passengerId && typeof body.passengerId === 'string' && body.passengerId.trim() !== '' ? body.passengerId.trim() : undefined;
      body.passengerId = tokenSub || clientSentId;
      if (!body.passengerId) {
        throw new BadRequestException('ไม่พบรหัสผู้โดยสาร กรุณาเข้าสู่ระบบใหม่อีกครั้ง');
      }
      // Coupon: validated here on the server; the discount travels on a field the client cannot set.
      let promo: any = null;
      if (body.promoCode && this.promotionService) {
        promo = await this.promotionService.validateAndRedeemCode({
          code: body.promoCode, passengerId: body.passengerId, serviceType: body.serviceType, commitRedemption: false,
        });
        (body as any).promoDiscountPoints = Number(promo?.discountPoints) || 0;
      }
      const ride: any = await this.passengerService.requestRide(body);
      if (promo && ride?.tripId) {
        await this.promotionService!.validateAndRedeemCode({
          code: body.promoCode!, passengerId: body.passengerId, serviceType: body.serviceType, commitRedemption: true, tripId: ride.tripId,
        }).catch((e: any) => this.logger.warn(`Promo commit failed for ${ride.tripId}: ${e?.message || e}`));
        return { ...ride, promoCodeApplied: String(body.promoCode).toUpperCase(), promoDiscountPoints: (body as any).promoDiscountPoints };
      }
      return ride;
    } catch (err: any) {
      this.logger.error(`Failed to request ride: ${err?.message || err}`, err?.stack);
      if (err instanceof BadRequestException) throw err;
      throw new BadRequestException(err?.message || 'ไม่สามารถดำเนินการเรียกรถได้ กรุณาลองใหม่อีกครั้ง');
    }
  }

  /** GET /api/v1/passenger/ride/:tripId/status */
  @Get(':tripId/status')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('PASSENGER')
  async getRideStatus(@Param('tripId') tripId: string, @Req() req: any) {
    return this.passengerService.getRideStatus(tripId, req.user.sub);
  }

  /** POST /api/v1/passenger/ride/:tripId/cancel */
  @Post(':tripId/cancel')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('PASSENGER')
  @HttpCode(HttpStatus.OK)
  async cancelRide(@Param('tripId') tripId: string, @Req() req: any) {
    return this.passengerService.cancelRide(tripId, req.user.sub);
  }

  /** POST /api/v1/passenger/ride/:tripId/share — create public live-tracking link */
  @Post(':tripId/share')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('PASSENGER')
  @HttpCode(HttpStatus.OK)
  async shareRide(@Param('tripId') tripId: string, @Req() req: any) {
    return this.passengerService.createTripShareLink(tripId, req.user.sub);
  }

  /** POST /api/v1/passenger/ride/:tripId/rate */
  @Post(':tripId/rate')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('PASSENGER')
  @HttpCode(HttpStatus.OK)
  async rateRide(
    @Param('tripId') tripId: string,
    @Body() body: { rating: number; note?: string },
    @Req() req: any,
  ) {
    return this.passengerService.rateRide(tripId, req.user.sub, body.rating, body.note);
  }
}

// ===== PUBLIC LIVE TRIP TRACKING (no login, share-token based) =====
@Controller('public/track')
export class PublicTrackController {
  constructor(private readonly passengerService: PassengerService) { }

  /** GET /api/v1/public/track/:token — read-only live trip view for family/friends */
  @Get(':token')
  @Throttle({ default: { limit: 60, ttl: 60000 } }) // polling every ~5s is well within this
  async getSharedTrip(@Param('token') token: string) {
    return this.passengerService.getSharedTrip(token);
  }
}
