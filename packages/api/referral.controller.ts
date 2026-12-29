import { BadRequestException, Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthGuard, RolesGuard } from './common/guards';
import { Roles } from './common/decorators';
import { AdminAction, AuditLogService } from './common/audit-log.service';
import { DecideReferralDto } from './dtos';
import { PassengerService } from './passenger.service';
import { INVITER_TYPES, InviterType, REFERRAL_STATUSES, ReferralService, ReferralStatus } from './referral.service';

/** The sign-up form asks this before there is an account, so it is open and rate limited. */
@Controller('auth')
export class ReferralCodeController {
  constructor(private readonly referrals: ReferralService) {}

  @Get('referral-check')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  check(@Query('code') code: string) {
    return this.referrals.checkCode(code);
  }
}

@Controller('driver/referral')
@UseGuards(AuthGuard, RolesGuard)
@Roles('DRIVER')
export class DriverReferralController {
  constructor(private readonly referrals: ReferralService) {}

  @Get()
  mine(@Req() req: any) {
    return this.referrals.forDriver(req.user.sub);
  }
}

@Controller('admin/referrals')
@UseGuards(AuthGuard, RolesGuard)
export class AdminReferralController {
  constructor(
    private readonly referrals: ReferralService,
    private readonly passengers: PassengerService,
    private readonly audit: AuditLogService,
  ) {}

  @Get()
  @Roles('ADMIN', 'FINANCE', 'AUDITOR', 'MARKETING', 'SUPER_ADMIN')
  report(
    @Query('search') search?: string,
    @Query('status') status?: string,
    @Query('inviterType') inviterType?: string,
    @Query('page') page?: string,
  ) {
    if (inviterType && !INVITER_TYPES.includes(inviterType as InviterType)) throw new BadRequestException('ประเภทผู้ชวนไม่ถูกต้อง');
    if (status && !REFERRAL_STATUSES.includes(status as ReferralStatus)) throw new BadRequestException('สถานะไม่ถูกต้อง');
    return this.referrals.report({
      search,
      status: (status as ReferralStatus) || undefined,
      inviterType: (inviterType as InviterType) || undefined,
      page: Number(page),
    });
  }

  /** First ride driven by the inviting driver: pay the points or refuse. Cannot be changed afterwards. */
  @Post(':passengerId/decision')
  @Roles('ADMIN', 'FINANCE', 'SUPER_ADMIN')
  async decide(@Param('passengerId', ParseUUIDPipe) passengerId: string, @Body() body: DecideReferralDto, @Req() req: any) {
    await this.passengers.decideReferral(passengerId, body.decision === 'PAY');
    await this.audit.log(
      {
        actorId: req.user?.id,
        actorRole: req.user?.role || 'ADMIN',
        action: AdminAction.WALLET_ADJUSTMENT,
        resourceType: 'DRIVER_REFERRAL',
        resourceId: passengerId,
        metadata: { decision: body.decision },
        ipAddress: req.ip,
      },
      { failClosed: true },
    );
    return { success: true };
  }
}
