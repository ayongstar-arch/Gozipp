import { BadRequestException, Body, Controller, Get, Headers, Param, Post, Req, UseGuards } from '@nestjs/common';
import { AuthGuard, RolesGuard } from './common/guards';
import { Roles } from './common/decorators';
import { CreditService } from './credit.service';
import { AuditLogService, AdminAction } from './common/audit-log.service';
import { AdminAdjustPassDto, AdminPassPackageDto, AdminPointOfferDto, AdminTrialDaysDto, BuyPassDto, RedeemPointsDto } from './dtos';
import { PassengerPassService } from './passenger-pass.service';

@Controller('passenger/pass')
@UseGuards(AuthGuard, RolesGuard)
@Roles('PASSENGER')
export class PassengerPassController {
  constructor(
    private readonly passes: PassengerPassService,
    private readonly credits: CreditService,
  ) {}

  @Get()
  status(@Req() req: any) {
    return this.passes.getStatus(req.user.sub);
  }

  @Post('purchase')
  purchase(@Req() req: any, @Body() body: BuyPassDto, @Headers('idempotency-key') key?: string) {
    return this.credits.requestPassPurchase(req.user.sub, body.packageId, key, {
      amountBaht: body.shownAmountBaht,
      days: body.shownDays,
    });
  }

  /** Exchanges the number of points the passenger chose for days, at the current rate. */
  @Post('redeem-points')
  redeem(@Req() req: any, @Body() body: RedeemPointsDto) {
    return this.credits.redeemPointsForDays(req.user.sub, body);
  }
}

@Controller('admin/pass')
@UseGuards(AuthGuard, RolesGuard)
export class AdminPassController {
  constructor(
    private readonly passes: PassengerPassService,
    private readonly audit: AuditLogService,
  ) {}

  @Get('overview')
  @Roles('ADMIN', 'FINANCE', 'AUDITOR', 'MARKETING', 'SUPER_ADMIN')
  overview() {
    return this.passes.getAdminOverview();
  }

  @Post('packages')
  @Roles('ADMIN', 'FINANCE', 'SUPER_ADMIN')
  createPackage(@Body() body: AdminPassPackageDto, @Req() req: any) {
    return this.savePackage(null, body, req);
  }

  @Post('packages/:id')
  @Roles('ADMIN', 'FINANCE', 'SUPER_ADMIN')
  updatePackage(@Param('id') id: string, @Body() body: AdminPassPackageDto, @Req() req: any) {
    return this.savePackage(id, body, req);
  }

  @Post('trial')
  @Roles('ADMIN', 'FINANCE', 'SUPER_ADMIN')
  async saveTrial(@Body() body: AdminTrialDaysDto, @Req() req: any) {
    const { before, after } = await this.passes.saveTrialDays(body.days, req.user?.username || req.user?.id || 'ADMIN');
    await this.audit.log(
      {
        actorId: req.user?.id,
        actorRole: req.user?.role || req.user?.roles?.[0] || 'ADMIN',
        action: AdminAction.CONFIG_CHANGED,
        resourceType: 'PASS_TRIAL',
        resourceId: 'trialDays',
        metadata: { before, after },
        ipAddress: req.ip,
      },
      { failClosed: true },
    );
    return { success: true, trialDays: after };
  }

  @Get('point-offer')
  @Roles('ADMIN', 'FINANCE', 'AUDITOR', 'MARKETING', 'SUPER_ADMIN')
  pointOffer() {
    return this.passes.getPointOffer();
  }

  @Post('point-offer')
  @Roles('ADMIN', 'FINANCE', 'MARKETING', 'SUPER_ADMIN')
  async savePointOffer(@Body() body: AdminPointOfferDto, @Req() req: any) {
    const { before, after } = await this.passes.savePointOffer(body, req.user?.username || req.user?.id || 'ADMIN');
    await this.audit.log(
      {
        actorId: req.user?.id,
        actorRole: req.user?.role || req.user?.roles?.[0] || 'ADMIN',
        action: AdminAction.CONFIG_CHANGED,
        resourceType: 'PASS_POINT_OFFER',
        resourceId: '1',
        metadata: { before, after },
        ipAddress: req.ip,
      },
      { failClosed: true },
    );
    return { success: true, offer: after };
  }

  private async savePackage(id: string | null, body: AdminPassPackageDto, req: any) {
    const { before, after } = await this.passes.savePackage(id, body, req.user?.username || req.user?.id || 'ADMIN');
    await this.audit.log(
      {
        actorId: req.user?.id,
        actorRole: req.user?.role || req.user?.roles?.[0] || 'ADMIN',
        action: AdminAction.CONFIG_CHANGED,
        resourceType: 'PASS_PACKAGE',
        resourceId: after.id,
        metadata: { before, after },
        ipAddress: req.ip,
      },
      { failClosed: true },
    );
    return { success: true, package: after };
  }

  /** Add days as compensation, or take days back. One trip can be compensated once. */
  @Post('adjust')
  @Roles('ADMIN', 'FINANCE', 'SUPPORT', 'MARKETING', 'SUPER_ADMIN')
  async adjust(@Body() body: AdminAdjustPassDto, @Req() req: any) {
    if (body.tripId && body.days < 0) throw new BadRequestException('การหักวันไม่ต้องระบุทริป');
    const result = await this.passes.adminAdjustDays({
      passengerId: body.passengerId,
      days: body.days,
      reason: body.reason,
      actor: req.user?.username || req.user?.id || 'ADMIN',
      referenceId: body.tripId ? `ADM-TRIP-${body.tripId}` : `ADM-${body.requestId}`,
    });
    if (!result.applied) {
      if (body.tripId) throw new BadRequestException('ทริปนี้ชดเชยวันใช้งานไปแล้ว');
      return result;
    }
    await this.audit.log(
      {
        actorId: req.user?.id,
        actorRole: req.user?.role || req.user?.roles?.[0] || 'ADMIN',
        action: AdminAction.WALLET_ADJUSTMENT,
        resourceType: 'PASSENGER_PASS',
        resourceId: body.passengerId,
        metadata: { days: body.days, tripId: body.tripId, reason: body.reason },
        ipAddress: req.ip,
      },
      { failClosed: true },
    );
    return result;
  }
}

/** For the landing page: visitors see the same prices the app charges, without signing in. */
@Controller('public/pass-packages')
export class PublicPassController {
  constructor(private readonly passes: PassengerPassService) {}

  @Get()
  catalog() {
    return this.passes.getCatalog();
  }
}
