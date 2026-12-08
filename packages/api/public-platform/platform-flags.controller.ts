import { Controller, Post, Param, Body, Req, UseGuards, ParseUUIDPipe } from '@nestjs/common';
import { AuthGuard, RolesGuard } from '../common/guards';
import { Roles } from '../common/decorators';
import { OrgPortalService } from './org-portal.service';
import { ProvisionOrgPortalMemberDto, SetNetworkFeatureFlagsDto } from './r1-foundation.dtos';

/**
 * Platform SUPER_ADMIN controls for GOZIPP Public kill-switch & tenant portal provisioning.
 * Intentionally outside NetworkEnabledGuard so SUPER_ADMIN can toggle the kill switch at any time.
 */
@Controller('network/platform')
@UseGuards(AuthGuard, RolesGuard)
@Roles('SUPER_ADMIN')
export class NetworkPlatformFlagsController {
  constructor(private readonly orgPortal: OrgPortalService) {}

  @Post('feature-flags')
  setFeatureFlags(@Body() dto: SetNetworkFeatureFlagsDto, @Req() req: any) {
    return this.orgPortal.setKillSwitch(dto.networkPublicEnabled, req.user?.sub || 'SUPER_ADMIN');
  }

  @Post('organizations/:orgId/bootstrap-admin')
  bootstrapOrgAdmin(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Body() dto: ProvisionOrgPortalMemberDto,
    @Req() req: any,
  ) {
    return this.orgPortal.provisionOrgAdmin(orgId, dto, req.user?.sub || 'SUPER_ADMIN');
  }
}
