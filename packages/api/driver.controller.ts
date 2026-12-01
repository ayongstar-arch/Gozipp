import { Controller, Post, Get, Patch, Body, Param, Query, Req, UseGuards, GoneException, Optional, HttpCode, HttpStatus, ForbiddenException } from '@nestjs/common';
import { DriverService } from './driver.service';
import { DataSource } from 'typeorm';
import { SupportGovernanceService } from './support-governance.service';
import { TaxiMatchingService } from './taxi-matching.service';
import {
  DriverLoginDto,
  DriverOnlineDto,
  TripActionDto,
  DriverRegisterDto,
  UpdateDriverProfileDto,
  UploadDriverDocumentDto,
  SaveDriverPreferencesDto,
  SubmitTrainingDto,
  RegisterVehicleDto,
  UploadVehicleDocumentDto,
  ToggleServiceDto,
  SelectActiveVehicleDto,
  DriverArrivalDto,
  RatePassengerDto,
} from './dtos';
import { AuthGuard, RolesGuard } from './common/guards';
import { Roles } from './common/decorators';

/**
 * Only approved drivers may go online or accept jobs. OTP proves the phone only;
 * KYC approval is what makes a driver eligible. DRIVER_WORK_ALLOWED_STATUSES
 * (default APPROVED,ACTIVE) lists the approval_status values allowed to work.
 */
async function assertDriverMayWork(driverService: DriverService, driverId: string): Promise<void> {
  const allowed = (process.env.DRIVER_WORK_ALLOWED_STATUSES || 'APPROVED,ACTIVE').split(',').map((v) => v.trim());
  const profile: any = await driverService.getProfile(driverId);
  if (!allowed.includes(profile?.approvalStatus)) {
    throw new ForbiddenException('บัญชีคนขับยังไม่ผ่านการอนุมัติ กรุณารอการตรวจสอบเอกสารให้เสร็จก่อนรับงาน');
  }
}

@Controller('driver')
export class DriverController {
  constructor(
    private readonly driverService: DriverService,
    @Optional()
    private readonly taxiMatchingService?: TaxiMatchingService,
    @Optional()
    private readonly dataSource?: DataSource,
    @Optional()
    private readonly supportService?: SupportGovernanceService,
  ) {}

  @Post('login')
  async login(@Body() body: DriverLoginDto) {
    // DISABLED legacy flow: plaintext 4-digit OTP compared from Redis (+ test bypass).
    // Driver auth is now Firebase OTP (POST /auth/firebase-verify) + PIN (POST /auth/login-pin).
    throw new GoneException('ช่องทางนี้ปิดแล้ว กรุณาเข้าสู่ระบบด้วย OTP + PIN');
  }

  @Post('register')
  async register(@Body() body: DriverRegisterDto) {
    return this.driverService.register(body);
  }

  @Get('profile')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('DRIVER')
  async getProfile(@Req() req: any) {
    return this.driverService.getProfile(req.user.sub);
  }

  @Get('trips')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('DRIVER')
  async getMyTrips(
    @Req() req: any,
    @Query('page') page = '1',
    @Query('limit') limit = '10',
    @Query('status') status?: string,
  ) {
    return this.driverService.getDriverTrips(
      req.user.sub,
      parseInt(page) || 1,
      parseInt(limit) || 10,
      status,
    );
  }

  @Post('online')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('DRIVER')
  async goOnline(@Req() req: any, @Body() body: DriverOnlineDto) {
    // driverId always comes from the verified token, never from the body.
    await assertDriverMayWork(this.driverService, req.user.sub);
    return this.driverService.goOnline({ ...body, driverId: req.user.sub });
  }

  /** POST /api/v1/driver/trips/:tripId/rate — driver rates the passenger after completion. */
  @Post('trips/:tripId/rate')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('DRIVER')
  @HttpCode(HttpStatus.OK)
  async ratePassenger(
    @Param('tripId') tripId: string,
    @Body() body: RatePassengerDto,
    @Req() req: any,
  ) {
    return this.driverService.ratePassenger(tripId, req.user.sub, body.rating, body.note);
  }

  /**
   * Driver reports that the passenger did not pay the cash fare. Opens a HIGH priority
   * UNPAID_FARE ticket for the CS team. Only for the driver's own completed trip, once per trip.
   */
  @Post('trips/:tripId/report-unpaid')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('DRIVER')
  @HttpCode(HttpStatus.OK)
  async reportUnpaidFare(@Param('tripId') tripId: string, @Body() body: { note?: string }, @Req() req: any) {
    if (!this.dataSource || !this.supportService) throw new ForbiddenException('Support service unavailable');
    const rows = await this.dataSource.query(
      `SELECT id, driver_id, passenger_id, fare, status FROM trips WHERE id = $1 LIMIT 1`, [tripId]);
    const trip = rows?.[0];
    if (!trip || trip.driver_id !== req.user.sub) throw new ForbiddenException('ไม่พบทริปนี้ในงานของคุณ');
    if (trip.status !== 'COMPLETED') throw new ForbiddenException('แจ้งได้เฉพาะทริปที่จบงานแล้ว');
    const dup = await this.dataSource.query(
      `SELECT ticket_no FROM support_tickets WHERE trip_id = $1 AND category = 'UNPAID_FARE' LIMIT 1`, [tripId]).catch(() => []);
    if (dup?.length) return { success: true, alreadyReported: true, ticketNo: dup[0].ticket_no };
    const note = String(body?.note || '').trim().slice(0, 500);
    const ticket: any = await this.supportService.createTicket({
      reporterId: req.user.sub,
      reporterRole: 'DRIVER',
      tripId,
      category: 'UNPAID_FARE',
      priority: 'HIGH',
      subject: 'ผู้โดยสารไม่ชำระค่าโดยสารเงินสด',
      description: `ค่าโดยสารที่ต้องเก็บ ${Number(trip.fare) || 0} บาท · ผู้โดยสาร ${trip.passenger_id}${note ? ` · หมายเหตุคนขับ: ${note}` : ''}`,
    });
    return { success: true, ticketNo: ticket?.ticketNo || ticket?.ticket_no };
  }

  @Get('queue-status')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('DRIVER')
  async getQueueStatus(@Req() req: any) {
    // Ignore any client-supplied driverId: a driver may only read their own queue status.
    return this.driverService.getQueueStatus(req.user?.sub);
  }

  // --- ONBOARDING ENDPOINTS ---
  // Authenticated drivers only. driverId is always taken from the verified token,
  // never from the request body or query string (prevents IDOR).

  @Post('onboarding/profile')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('DRIVER')
  async updateProfile(@Req() req: any, @Body() body: UpdateDriverProfileDto) {
    return this.driverService.updateOnboardingProfile({ ...body, driverId: req.user.sub });
  }

  @Post('onboarding/document')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('DRIVER')
  async uploadDocument(@Req() req: any, @Body() body: UploadDriverDocumentDto) {
    return this.driverService.uploadOnboardingDocument({ ...body, driverId: req.user.sub });
  }

  @Post('onboarding/preferences')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('DRIVER')
  async savePreferences(@Req() req: any, @Body() body: SaveDriverPreferencesDto) {
    return this.driverService.saveOnboardingPreferences({ ...body, driverId: req.user.sub });
  }

  @Post('onboarding/training')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('DRIVER')
  async submitTraining(@Req() req: any, @Body() body: SubmitTrainingDto) {
    return this.driverService.submitTraining({ ...body, driverId: req.user.sub });
  }

  @Post('onboarding/submit')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('DRIVER')
  async submitOnboarding(@Req() req: any) {
    return this.driverService.submitOnboarding(req.user.sub);
  }

  @Get('onboarding/status')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('DRIVER')
  async getStatus(@Req() req: any) {
    return this.driverService.getOnboardingStatus(req.user.sub);
  }

  // --- Dual Mobility Vehicle Management Endpoints (Gate 2.6) ---

  @Get('vehicles')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('DRIVER')
  async getVehicles(@Req() req: any) {
    return this.driverService.getDriverVehicles(req.user.sub);
  }

  @Post('vehicles')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('DRIVER')
  async registerVehicle(@Req() req: any, @Body() body: RegisterVehicleDto) {
    return this.driverService.registerVehicle(req.user.sub, body);
  }

  @Get('vehicles/:id')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('DRIVER')
  async getVehicle(@Req() req: any, @Param('id') id: string) {
    return this.driverService.getVehicleById(req.user.sub, id);
  }

  @Post('vehicles/:id/documents')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('DRIVER')
  async uploadVehicleDoc(
    @Req() req: any,
    @Param('id') id: string,
    @Body() body: UploadVehicleDocumentDto,
  ) {
    return this.driverService.uploadVehicleDocument(req.user.sub, id, body);
  }

  @Patch('vehicles/:id/select')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('DRIVER')
  async selectActiveVehicle(@Req() req: any, @Param('id') id: string) {
    return this.driverService.selectActiveVehicle(req.user.sub, id);
  }

  // --- Dual Mobility Service Profiles (Gate 2.7) ---

  @Get('services')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('DRIVER')
  async getServices(@Req() req: any) {
    return this.driverService.getServiceProfiles(req.user.sub);
  }

  @Patch('services/:serviceType/toggle')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('DRIVER')
  async toggleService(
    @Req() req: any,
    @Param('serviceType') serviceType: 'MOTO' | 'TAXI',
    @Body() body: ToggleServiceDto,
  ) {
    if (serviceType !== 'MOTO' && serviceType !== 'TAXI') {
      throw new ForbiddenException('serviceType must be MOTO or TAXI');
    }
    // Going online in any mode needs an approved driver account (same rule as /driver/online).
    if (body?.is_online === true) await assertDriverMayWork(this.driverService, req.user.sub);
    return this.driverService.toggleServiceAvailability(req.user.sub, serviceType, body);
  }

  // --- Taxi Offer Endpoints (Stage 3) ---

  @Post('taxi/offers/:offerId/accept')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('DRIVER')
  async acceptTaxiOffer(@Req() req: any, @Param('offerId') offerId: string) {
    if (!this.taxiMatchingService) {
      throw new GoneException('Taxi matching engine is not available');
    }
    return this.taxiMatchingService.acceptOffer(req.user.sub, offerId);
  }

  @Post('taxi/offers/:offerId/reject')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('DRIVER')
  async rejectTaxiOffer(
    @Req() req: any,
    @Param('offerId') offerId: string,
    @Body() body: { reason?: string },
  ) {
    if (!this.taxiMatchingService) {
      return { success: true };
    }
    return this.taxiMatchingService.rejectOffer(req.user.sub, offerId, body?.reason);
  }
}

@Controller('trip')
@UseGuards(AuthGuard, RolesGuard)
export class TripController {
  constructor(private readonly driverService: DriverService) {}

  @Post('accept')
  @Roles('DRIVER')
  async acceptTrip(@Req() req: any, @Body() body: TripActionDto) {
    // Idempotency is handled inside service via Redis Locks
    await assertDriverMayWork(this.driverService, req.user.sub);
    return this.driverService.acceptTrip({ ...body, driverId: req.user.sub });
  }

  @Post('reject')
  @Roles('DRIVER')
  async rejectTrip(@Req() req: any, @Body() body: TripActionDto) {
    return this.driverService.rejectTrip({ ...body, driverId: req.user.sub });
  }

  @Post('arrive')
  @Roles('DRIVER')
  async arriveTrip(@Body() body: DriverArrivalDto & { tripId: string }, @Req() req: any) {
    const driverId = req.user?.sub || req.user?.id;
    return this.driverService.markDriverArrived(driverId, body.tripId, body);
  }

  @Post('complete')
  @Roles('DRIVER')
  async completeTrip(@Req() req: any, @Body() body: TripActionDto) {
    return this.driverService.completeTrip({ ...body, driverId: req.user.sub });
  }
}
