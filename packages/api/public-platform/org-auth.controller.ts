import { Controller, Post, Body, Req, Res, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { NetworkEnabledGuard } from './network-tenant.guards';
import { OrgPortalService } from './org-portal.service';
import { OrgLoginDto, OrgMfaDto } from './r1-foundation.dtos';

@Controller('network/org/auth')
@UseGuards(NetworkEnabledGuard)
export class NetworkOrgAuthController {
  constructor(private readonly orgPortal: OrgPortalService) {}

  private setSessionCookie(res: any, token: string) {
    if (!res || typeof res.cookie !== 'function') return;
    res.cookie('network_access_token', token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/api/v1/network',
      maxAge: 3600 * 1000,
    });
  }

  private sanitizeWebTokenResponse(req: any, result: any) {
    if (String(req?.headers?.['x-client-platform'] || '').toLowerCase() === 'web' && result && typeof result === 'object') {
      const { accessToken, refreshToken, ...rest } = result;
      return rest;
    }
    return result;
  }

  @Post('login')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  login(@Body() dto: OrgLoginDto) {
    return this.orgPortal.login(dto.username, dto.password);
  }

  @Post('mfa/verify')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async verifyMfa(@Body() dto: OrgMfaDto, @Req() req: any, @Res({ passthrough: true }) res: any) {
    const result = await this.orgPortal.verifyOrActivateMfa(dto.token, dto.code, 'ORG_MFA_VERIFY');
    this.setSessionCookie(res, result.accessToken);
    return this.sanitizeWebTokenResponse(req, result);
  }

  @Post('mfa/activate')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async activateMfa(@Body() dto: OrgMfaDto, @Req() req: any, @Res({ passthrough: true }) res: any) {
    const result = await this.orgPortal.verifyOrActivateMfa(dto.token, dto.code, 'ORG_MFA_SETUP');
    this.setSessionCookie(res, result.accessToken);
    return this.sanitizeWebTokenResponse(req, result);
  }

  @Post('logout')
  logout(@Res({ passthrough: true }) res: any) {
    if (res && typeof res.clearCookie === 'function') {
      res.clearCookie('network_access_token', {
        httpOnly: true,
        sameSite: 'lax',
        secure: process.env.NODE_ENV === 'production',
        path: '/api/v1/network',
      });
    }
    return { success: true };
  }
}
