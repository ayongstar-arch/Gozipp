import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard, RolesGuard } from '../common/guards';
import { Roles } from '../common/decorators';
import { ADMIN_ROLES } from '../auth/admin-auth.service';
import { ServicePricingService, AdminActor } from './service-pricing.service';

export interface AuthenticatedAdminRequest {
  user?: {
    id?: string;
    sub?: string;
    username?: string;
    role?: string;
    roles?: string[];
  };
}
import {
  CreatePhasedScheduleDto,
  CreatePricingDraftDto,
  DecidePricingApprovalDto,
  SimulatePricingDto,
  SubmitPricingDraftDto,
} from './service-pricing.dtos';

@Controller('admin/pricing')
@UseGuards(AuthGuard, RolesGuard)
export class ServicePricingController {
  constructor(private readonly pricingService: ServicePricingService) {}

  private actorFrom(req: AuthenticatedAdminRequest): AdminActor {
    const roles: string[] = Array.isArray(req.user?.roles)
      ? req.user.roles
      : [req.user?.role].filter(Boolean);
    return {
      id: req.user?.id || req.user?.sub || req.user?.username || 'ADMIN',
      role: roles[0] || 'ADMIN',
    };
  }

  @Get('overview')
  @Roles(...ADMIN_ROLES)
  getOverview() {
    return this.pricingService.getOverview();
  }

  @Get('approvals')
  @Roles(...ADMIN_ROLES)
  listApprovals(@Query('decision') decision?: string) {
    return this.pricingService.listApprovals(decision);
  }

  @Get(':scope/versions')
  @Roles(...ADMIN_ROLES)
  listVersions(@Param('scope') scope: string, @Query('zoneId') zoneId?: string) {
    return this.pricingService.listVersions(scope, zoneId);
  }

  @Post(':scope/drafts')
  @Roles('FINANCE', 'MARKETING', 'ADMIN', 'SUPER_ADMIN')
  createDraft(
    @Param('scope') scope: string,
    @Body() dto: CreatePricingDraftDto,
    @Req() req: AuthenticatedAdminRequest,
  ) {
    return this.pricingService.createDraft(scope, dto, this.actorFrom(req));
  }

  @Post('drafts/:draftId/submit')
  @Roles('FINANCE', 'MARKETING', 'ADMIN', 'SUPER_ADMIN')
  submitDraft(
    @Param('draftId') draftId: string,
    @Body() dto: SubmitPricingDraftDto,
    @Req() req: AuthenticatedAdminRequest,
  ) {
    return this.pricingService.submitDraft(draftId, dto, this.actorFrom(req));
  }

  @Post(':scope/schedules')
  @Roles('FINANCE', 'MARKETING', 'ADMIN', 'SUPER_ADMIN')
  submitPhasedSchedule(
    @Param('scope') scope: string,
    @Body() dto: CreatePhasedScheduleDto,
    @Req() req: AuthenticatedAdminRequest,
  ) {
    return this.pricingService.submitPhasedSchedule(scope, dto, this.actorFrom(req));
  }

  @Post('approvals/:approvalId/decide')
  @Roles('ADMIN', 'SUPER_ADMIN')
  decideApproval(
    @Param('approvalId') approvalId: string,
    @Body() dto: DecidePricingApprovalDto,
    @Req() req: AuthenticatedAdminRequest,
  ) {
    return this.pricingService.decideApproval(approvalId, dto, this.actorFrom(req));
  }

  @Post('simulate')
  @Roles(...ADMIN_ROLES)
  simulate(@Body() dto: SimulatePricingDto) {
    return this.pricingService.simulate(dto);
  }
}
