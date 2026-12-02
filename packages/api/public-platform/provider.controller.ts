import { Body, Controller, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AuthGuard, RolesGuard } from '../common/guards';
import { Roles } from '../common/decorators';
import { ProviderRegistryService } from './provider-registry.service';
import { ProviderVerificationService } from './provider-verification.service';
import {
  RegisterProviderDto,
  SubmitVerificationDto,
  ReviewVerificationDto,
  ActivateProviderDto,
  UpdateOrganizationStatusDto,
} from './dtos';

const NETWORK_ADMIN_ROLES = ['ADMIN', 'OPERATIONS', 'SUPER_ADMIN'];
const NETWORK_VERIFIER_ROLES = [...NETWORK_ADMIN_ROLES, 'SAFETY', 'SECURITY'];

/** GOZIPP Public — Provider Registry and Verification Workflow. */
@Controller('network/providers')
@UseGuards(AuthGuard, RolesGuard)
export class NetworkProviderController {
  constructor(
    private readonly registry: ProviderRegistryService,
    private readonly verification: ProviderVerificationService,
  ) {}

  @Post()
  @Roles(...NETWORK_ADMIN_ROLES)
  register(@Body() dto: RegisterProviderDto, @Req() req: any) {
    return this.registry.register(dto, req.user.sub);
  }

  @Get()
  @Roles(...NETWORK_VERIFIER_ROLES, 'AUDITOR', 'SUPPORT')
  list(@Query('status') status?: string, @Query('category') category?: string, @Query('organizationId') organizationId?: string) {
    return this.registry.list({ status, category, organizationId });
  }

  @Get(':id')
  @Roles(...NETWORK_VERIFIER_ROLES, 'AUDITOR', 'SUPPORT')
  findOne(@Param('id') id: string) {
    return this.registry.findOne(id);
  }

  @Post(':id/verifications')
  @Roles(...NETWORK_ADMIN_ROLES)
  submitVerification(@Param('id') id: string, @Body() dto: SubmitVerificationDto, @Req() req: any) {
    return this.verification.submit(id, dto.verificationType, dto.notes, req.user.sub);
  }

  @Get(':id/verifications')
  @Roles(...NETWORK_VERIFIER_ROLES, 'AUDITOR', 'SUPPORT')
  listVerifications(@Param('id') id: string) {
    return this.verification.listVerifications(id);
  }

  @Post('verifications/:verificationId/review')
  @Roles(...NETWORK_VERIFIER_ROLES)
  reviewVerification(@Param('verificationId') verificationId: string, @Body() dto: ReviewVerificationDto, @Req() req: any) {
    return this.verification.review(verificationId, dto.decision, dto.notes, req.user.sub);
  }

  @Post(':id/activate')
  @Roles(...NETWORK_ADMIN_ROLES)
  activate(@Param('id') id: string, @Body() dto: ActivateProviderDto, @Req() req: any) {
    return this.verification.activate(id, dto.eligibleDomains, req.user.sub);
  }

  @Post(':id/status')
  @Roles(...NETWORK_ADMIN_ROLES)
  setStatus(@Param('id') id: string, @Body() dto: UpdateOrganizationStatusDto, @Req() req: any) {
    if (dto.status === 'SUSPENDED') return this.verification.suspend(id, dto.reason, req.user.sub);
    if (dto.status === 'ACTIVE') return this.verification.reactivate(id, req.user.sub);
    return this.verification.revoke(id, dto.reason, req.user.sub);
  }
}
