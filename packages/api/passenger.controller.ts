import { passengerPassEnabled } from './payments/pass-packages';
import {
  Controller, Post, Get, Body, Query, Param,
  UseGuards, Req, HttpCode, HttpStatus, Logger,
  Delete, Res, BadRequestException, Optional
} from '@nestjs/common';
import { Response } from 'express';
import { Throttle } from '@nestjs/throttler';
import { PassengerService } from './passenger.service';
import { PromotionService } from './promotion.service';
import { BroadcastService } from './broadcast.service';
import { SupportGovernanceService } from './support-governance.service';
import {
  RideRequestDto, PassengerRequestOtpDto,
  PassengerVerifyOtpDto, PassengerRegisterDto,
  FareEstimateDto, ChangePickupDto
} from './dtos';
import { AuthGuard, RolesGuard } from './common/guards';
import { otpContextFrom } from './common/otp-guard';
import { Roles } from './common/decorators';
import { setAuthCookies } from './common/cookie.util';
import { DriverService } from './driver.service';
import { PassengerLocationService } from './passenger-location.service';

// ===== PASSENGER AUTH & PROFILE =====
@Controller('passenger')
export class PassengerController {
  private readonly logger = new Logger(PassengerController.name);

  constructor(
    private readonly passengerService: PassengerService,
    @Optional() private readonly promotionService?: PromotionService,
    @Optional() private readonly broadcastService?: BroadcastService,
    @Optional() private readonly supportService?: SupportGovernanceService,
  ) { }

  // --- PUBLIC ENDPOINTS (No Auth Required) ---

  /** GET /api/v1/passenger/pricing-config */
  @Get('pricing-config')
  async getPricingConfig(@Query('zoneId') zoneId?: string) {
    return this.passengerService.getPricingConfig(zoneId);
  }

  /** GET /api/v1/passenger/stations — Live unified Win stations configured in Admin */
  @Get('stations')
  async getActiveStations() {
    return this.passengerService.getActiveStations();
  }

  /** GET /api/v1/passenger/announcements — Active broadcast announcements */
  @Get('announcements')
  async getAnnouncements() {
    return { announcements: (await this.broadcastService?.listBroadcasts(10)) || [] };
  }

  /** POST /api/v1/passenger/promotions/validate — Validate promo/voucher code */
  @Post('promotions/validate')
  @UseGuards(AuthGuard)
  async validatePromoCode(
    @Body() body: { code: string; serviceType?: string; zoneId?: string },
    @Req() req: any,
  ) {
    if (!this.promotionService) throw new BadRequestException('ระบบโปรโมชันไม่พร้อมใช้งาน');
    return this.promotionService.validateAndRedeemCode({
      code: body.code,
      passengerId: req.user?.sub || req.user?.id,
      serviceType: body.serviceType,
      zoneId: body.zoneId,
      commitRedemption: false,
    });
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

  /** POST /api/v1/passenger/support/tickets — Passenger submits CS issue / lost item / dispute */
  @Post('support/tickets')
  @UseGuards(AuthGuard)
  async submitSupportTicket(
    @Body() body: { tripId?: string; category?: string; subject: string; description?: string },
    @Req() req: any,
  ) {
    if (!this.supportService) throw new BadRequestException('ระบบรับเรื่องร้องเรียนไม่พร้อมใช้งาน');
    return this.supportService.createTicket({
      reporterId: req.user?.sub || req.user?.id,
      reporterRole: 'PASSENGER',
      tripId: body.tripId,
      category: body.category,
      subject: body.subject,
      description: body.description,
    });
  }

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
        hasPin: profile.hasPin,
        referralCode: profile.referralCode,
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
  @UseGuards(AuthGuard)
  async searchDrivers(@Query('q') query: string) {
    return this.passengerService.lookupDrivers(query || '');
  }

  /** GET /api/v1/passenger/drivers/status?ids=a,b: live status of the passenger's saved drivers */
  @Get('drivers/status')
  @UseGuards(AuthGuard)
  async getSavedDriverStatus(@Req() req: any, @Query('ids') ids?: string) {
    return this.passengerService.getSavedDriverStatus(req.user?.sub || req.user?.id, String(ids || '').split(','));
  }

  /** GET /api/v1/passenger/drivers/candidates?stationId=... */
  @Get('drivers/candidates')
  @UseGuards(AuthGuard)
  async getFavoriteCandidates(@Query('stationId') stationId?: string) {
    return this.passengerService.getFavoriteCandidates(stationId);
  }

  /** GET /api/v1/passenger/nearby-drivers?lat=...&lng=...&radiusKm=5&serviceType=MOTO|TAXI */
  @Get('nearby-drivers')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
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

  constructor(
    private readonly passengerService: PassengerService,
    @Optional() private readonly promotionService?: PromotionService,
    @Optional() private readonly broadcastService?: BroadcastService,
    @Optional() private readonly supportService?: SupportGovernanceService,
    @Optional() private readonly driverService?: DriverService,
    @Optional() private readonly locationService?: PassengerLocationService,
  ) { }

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
      await this.driverService?.stopWorkForOwnRide(body.passengerId, body);
      // Coupon: validated here on the server; the discount travels on a field the client cannot set.
      let promo: any = null;
      if (body.promoCode && this.promotionService && !passengerPassEnabled()) {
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

  /** GET /api/v1/passenger/ride/active — the ride to return to when the app is opened again */
  @Get('active')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('PASSENGER')
  async getActiveRide(@Req() req: any) {
    const { trip } = await this.passengerService.getActiveRide(req.user.sub);
    if (!trip) return { trip: null };
    const driver = await this.driverService?.getPublicDriver(trip.driverId, trip.vehicleId, trip.serviceType as 'MOTO' | 'TAXI');
    return { trip, driver: driver || null };
  }

  /** GET /api/v1/passenger/ride/live-location — is live sharing available, and has this passenger agreed to it */
  @Get('live-location')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('PASSENGER')
  async liveLocationOptions(@Req() req: any) {
    return this.locationService?.liveOptions(req.user.sub) ?? { enabled: false, consented: false };
  }

  /** POST /api/v1/passenger/ride/live-location/withdraw — takes the consent back and stops a running share */
  @Post('live-location/withdraw')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('PASSENGER')
  @HttpCode(HttpStatus.OK)
  async withdrawLiveLocation(@Req() req: any) {
    await this.locationService?.withdrawConsent(req.user.sub);
    return { success: true };
  }

  /** POST /api/v1/passenger/ride/:tripId/pickup — moves the pickup a short way after a driver accepted */
  @Post(':tripId/pickup')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('PASSENGER')
  @HttpCode(HttpStatus.OK)
  async changePickup(@Param('tripId') tripId: string, @Body() dto: ChangePickupDto, @Req() req: any) {
    if (!this.locationService) throw new BadRequestException('เปลี่ยนจุดรับไม่ได้ในขณะนี้');
    return this.locationService.changePickup(tripId, req.user.sub, dto);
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
  constructor(
    private readonly passengerService: PassengerService,
    @Optional() private readonly promotionService?: PromotionService,
    @Optional() private readonly broadcastService?: BroadcastService,
    @Optional() private readonly supportService?: SupportGovernanceService,
  ) { }

  /** GET /api/v1/public/track/:token — read-only live trip view for family/friends */
  @Get(':token')
  @Throttle({ default: { limit: 60, ttl: 60000 } }) // polling every ~5s is well within this
  async getSharedTrip(@Param('token') token: string) {
    return this.passengerService.getSharedTrip(token);
  }
}
