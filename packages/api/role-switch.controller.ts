import { Body, Controller, HttpCode, Post, Req, Res, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Response } from 'express';
import { AuthGuard, RolesGuard } from './common/guards';
import { Roles } from './common/decorators';
import { setAuthCookies } from './common/cookie.util';
import { deviceMetaFrom } from './common/device-meta.util';
import { CompleteSwitchDto, SwitchCodeDto } from './dtos';
import { RoleSwitchService } from './role-switch.service';

/** Moving between the passenger app and the driver app of the same person. */
@Controller('auth/switch')
@Throttle({ default: { limit: 20, ttl: 600000 } })
export class RoleSwitchController {
  constructor(private readonly switches: RoleSwitchService) {}

  @Post('start')
  @HttpCode(200)
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('PASSENGER', 'DRIVER')
  start(@Req() req: any) {
    return this.switches.start(req.user.sub, req.user.role);
  }

  @Post('preview')
  @HttpCode(200)
  preview(@Body() body: SwitchCodeDto) {
    return this.switches.preview(body.code);
  }

  @Post('complete')
  @HttpCode(200)
  async complete(@Body() body: CompleteSwitchDto, @Req() req: any, @Res({ passthrough: true }) res: Response) {
    const result = await this.switches.complete(body.code, body, { ...deviceMetaFrom(req), userAgent: req.headers?.['user-agent'] });
    // The driver app keeps its own tokens. The cookie belongs to the passenger app on the same domain.
    if (result.role === 'DRIVER') return result;
    setAuthCookies(res, result.accessToken, result.refreshToken);
    const { accessToken, refreshToken, ...rest } = result;
    return rest;
  }

  @Post('link')
  @HttpCode(200)
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('PASSENGER', 'DRIVER')
  link(@Body() body: SwitchCodeDto, @Req() req: any) {
    return this.switches.confirmLink(body.code, req.user.sub, req.user.role, deviceMetaFrom(req));
  }
}
