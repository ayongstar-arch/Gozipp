import { Controller, Post, Body, Req, Res, UseGuards, UnauthorizedException } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { NetworkEnabledGuard } from './network-tenant.guards';
import { ProviderPortalService } from './provider-portal.service';
import {
  ProviderSetPinDto,
  ProviderLoginPinDto,
  ProviderRequestOtpDto,
  ProviderVerifyOtpDto,
  ProviderRefreshTokenDto,
} from './r1-shuttle.dtos';

@Controller('network/provider/auth')
@UseGuards(NetworkEnabledGuard)
export class NetworkProviderAuthController {
  constructor(private readonly providerPortal: ProviderPortalService) {}

  private setProviderSessionCookies(res: any, accessToken?: string, refreshToken?: string) {
    if (!res || typeof res.cookie !== 'function') return;
    const baseOpts = {
      httpOnly: true,
      sameSite: 'lax' as const,
      secure: process.env.NODE_ENV === 'production',
      path: '/api/v1/network',
    };
    if (accessToken) {
      res.cookie('network_provider_token', accessToken, { ...baseOpts, maxAge: 3600 * 1000 });
    }
    if (refreshToken) {
      res.cookie('network_provider_refresh', refreshToken, { ...baseOpts, maxAge: 30 * 24 * 3600 * 1000 });
    }
  }

  private clearProviderSessionCookies(res: any) {
    if (!res || typeof res.clearCookie !== 'function') return;
    const baseOpts = {
      httpOnly: true,
      sameSite: 'lax' as const,
      secure: process.env.NODE_ENV === 'production',
      path: '/api/v1/network',
    };
    res.clearCookie('network_provider_token', baseOpts);
    res.clearCookie('network_provider_refresh', baseOpts);
  }

  private sanitizeWebTokenResponse(req: any, result: any) {
    if (String(req?.headers?.['x-client-platform'] || '').toLowerCase() === 'web' && result && typeof result === 'object') {
      const { accessToken, refreshToken, ...rest } = result;
      return rest;
    }
    return result;
  }

  @Post('request-otp')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  requestOtp(@Body() dto: ProviderRequestOtpDto, @Req() req: any) {
    return this.providerPortal.requestProviderOtp(dto, req);
  }

  @Post('verify-otp')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async verifyOtp(@Body() dto: ProviderVerifyOtpDto, @Req() req: any, @Res({ passthrough: true }) res: any) {
    const result = await this.providerPortal.verifyProviderOtp(dto);
    this.setProviderSessionCookies(res, (result as any)?.accessToken, (result as any)?.refreshToken);
    return this.sanitizeWebTokenResponse(req, result);
  }

  @Post('refresh')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async refreshSession(@Body() dto: ProviderRefreshTokenDto, @Req() req: any, @Res({ passthrough: true }) res: any) {
    const refreshToken = dto?.refreshToken || req?.cookies?.network_provider_refresh;
    if (!refreshToken) {
      throw new UnauthorizedException('Missing refresh token');
    }
    const result = await this.providerPortal.refreshProviderSession({ refreshToken });
    this.setProviderSessionCookies(res, (result as any)?.accessToken, (result as any)?.refreshToken);
    return this.sanitizeWebTokenResponse(req, result);
  }

  @Post('set-pin')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  async setPin(@Body() dto: ProviderSetPinDto, @Req() req: any, @Res({ passthrough: true }) res: any) {
    const result = await this.providerPortal.setInitialPin(dto);
    this.setProviderSessionCookies(res, (result as any)?.accessToken, (result as any)?.refreshToken);
    return this.sanitizeWebTokenResponse(req, result);
  }

  @Post('login-pin')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async loginPin(@Body() dto: ProviderLoginPinDto, @Req() req: any, @Res({ passthrough: true }) res: any) {
    const result = await this.providerPortal.loginWithPin(dto);
    this.setProviderSessionCookies(res, (result as any)?.accessToken, (result as any)?.refreshToken);
    return this.sanitizeWebTokenResponse(req, result);
  }

  @Post('logout')
  logout(@Res({ passthrough: true }) res: any) {
    this.clearProviderSessionCookies(res);
    return { success: true };
  }
}
