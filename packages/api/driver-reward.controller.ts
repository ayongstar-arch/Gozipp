import { BadRequestException, Body, Controller, Get, Header, Param, ParseUUIDPipe, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthGuard, RolesGuard } from './common/guards';
import { Roles } from './common/decorators';
import { AdminAction, AuditLogService } from './common/audit-log.service';
import { AdminDriverRewardDto, DecideRewardClaimDto, RedeemRewardDto } from './dtos';
import { DriverRewardService, REWARD_CLAIM_STATUSES, RewardClaimStatus } from './driver-reward.service';

@Controller('driver/rewards')
@UseGuards(AuthGuard, RolesGuard)
@Roles('DRIVER')
export class DriverRewardController {
  constructor(private readonly rewards: DriverRewardService) {}

  @Get()
  mine(@Req() req: any) {
    return this.rewards.forDriver(req.user.sub);
  }

  @Post(':id/redeem')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  redeem(@Param('id', ParseUUIDPipe) id: string, @Body() body: RedeemRewardDto, @Req() req: any) {
    return this.rewards.redeem(req.user.sub, id, body);
  }

  @Get('claims/:id/code')
  @Header('Cache-Control', 'no-store')
  code(@Param('id', ParseUUIDPipe) id: string, @Req() req: any) {
    return this.rewards.codeFor(req.user.sub, id);
  }
}

@Controller('admin/driver-rewards')
@UseGuards(AuthGuard, RolesGuard)
export class AdminDriverRewardController {
  constructor(private readonly rewards: DriverRewardService, private readonly audit: AuditLogService) {}

  @Get()
  @Roles('ADMIN', 'FINANCE', 'AUDITOR', 'MARKETING', 'SUPER_ADMIN')
  list() {
    return this.rewards.list();
  }

  @Get('claims')
  @Roles('ADMIN', 'FINANCE', 'AUDITOR', 'MARKETING', 'SUPER_ADMIN')
  claims(@Query('status') status?: string, @Query('page') page?: string) {
    if (status && !REWARD_CLAIM_STATUSES.includes(status as RewardClaimStatus)) throw new BadRequestException('สถานะไม่ถูกต้อง');
    return this.rewards.claims((status as RewardClaimStatus) || undefined, Number(page));
  }

  @Post()
  @Roles('ADMIN', 'FINANCE', 'MARKETING', 'SUPER_ADMIN')
  create(@Body() body: AdminDriverRewardDto, @Req() req: any) {
    return this.save(null, body, req);
  }

  @Put(':id')
  @Roles('ADMIN', 'FINANCE', 'MARKETING', 'SUPER_ADMIN')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: AdminDriverRewardDto, @Req() req: any) {
    return this.save(id, body, req);
  }

  @Post('claims/:id/decision')
  @Roles('ADMIN', 'FINANCE', 'SUPER_ADMIN')
  async decide(@Param('id', ParseUUIDPipe) id: string, @Body() body: DecideRewardClaimDto, @Req() req: any) {
    const result = await this.rewards.decide(id, body, req.user?.id);
    // The voucher code itself never goes into the audit log.
    await this.log(req, AdminAction.WALLET_ADJUSTMENT, 'DRIVER_REWARD_CLAIM', id, { decision: body.decision, note: body.note, withCode: !!body.voucherCode });
    return result;
  }

  private async save(id: string | null, body: AdminDriverRewardDto, req: any) {
    const saved = await this.rewards.save(id, body, req.user?.id);
    await this.log(req, AdminAction.CONFIG_CHANGED, 'DRIVER_REWARD', saved.id, { ...body });
    return saved;
  }

  private log(req: any, action: any, resourceType: string, resourceId: string, metadata: Record<string, unknown>) {
    return this.audit.log(
      { actorId: req.user?.id, actorRole: req.user?.role || 'ADMIN', action, resourceType, resourceId, metadata, ipAddress: req.ip },
      { failClosed: true },
    );
  }
}
