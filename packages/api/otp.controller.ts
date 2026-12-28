import { Body, Controller, Get, HttpCode, HttpStatus, Post, BadRequestException, Req, Res, ConflictException, Optional } from '@nestjs/common';
import { Response } from 'express';
import { Throttle } from '@nestjs/throttler';
import { otpContextFrom } from './common/otp-guard';
import { OtpProviderService } from './common/otp-provider.service';
import { setAuthCookies } from './common/cookie.util';
import { deviceMetaFrom } from './common/device-meta.util';
import { PassengerService } from './passenger.service';
import { AuthService } from './auth/auth.service';
import { PassengerRegisterDto, PassengerRequestOtpDto, PassengerVerifyOtpDto } from './dtos';

@Controller('auth')
export class OtpController {
  constructor(
    private readonly passengerService: PassengerService,
    private readonly authService: AuthService,
    @Optional() private readonly otpProviderService?: OtpProviderService,
  ) {}

  private finalizeAuthResponse(result: any, req?: any, res?: Response) {
    if (res && typeof (res as any).cookie === 'function' && (result?.accessToken || result?.refreshToken)) {
      setAuthCookies(res, result.accessToken, result.refreshToken);
    }
    if (String(req?.headers?.['x-client-platform'] || '').toLowerCase() === 'web') {
      const { accessToken, refreshToken, ...rest } = result as any;
      return rest;
    }
    return result;
  }

  @Get('otp-config')
  @HttpCode(HttpStatus.OK)
  async otpConfig() {
    const turnstileSiteKey = (
      process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ||
      process.env.TURNSTILE_SITE_KEY ||
      ''
    ).trim() || null;
    const turnstileEnabled = Boolean(
      (process.env.TURNSTILE_SECRET_KEY || process.env.TURNSTILE_SECRET || '').trim(),
    );
    const otpProvider = this.otpProviderService
      ? (await this.otpProviderService.getActiveProvider()).provider
      : (process.env.OTP_PROVIDER || 'thaibulksms').trim().toLowerCase();
    return {
      otpProvider,
      turnstileSiteKey,
      turnstileEnabled,
    };
  }

  @Post('request-otp')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 900000 } }) // 5 requests / 15 min per IP
  async requestOtp(@Body() body: PassengerRequestOtpDto & { purpose?: 'REGISTER' | 'RESET_PIN' | 'VERIFY_DEVICE'; deviceTicket?: string; role?: 'PASSENGER' | 'DRIVER'; captchaToken?: string; deviceId?: string }, @Req() req: any) {
    const ctx = otpContextFrom(req, body);
    const purpose = body.purpose || 'REGISTER';
    if (purpose === 'RESET_PIN') {
      return this.passengerService.requestPinResetOtp(body.phoneNumber, ctx, body.role === 'DRIVER' ? 'DRIVER' : 'PASSENGER');
    }
    if (purpose === 'VERIFY_DEVICE') {
      // Only someone who just entered the right PIN on this device can trigger this SMS.
      await this.authService.readDeviceTicket(body.deviceTicket || '', body.phoneNumber, deviceMetaFrom(req).deviceId);
      return this.passengerService.requestOtp(body.phoneNumber, 'VERIFY_DEVICE', ctx);
    }
    return this.passengerService.requestOtp(body.phoneNumber, 'REGISTER', ctx);
  }

  @Post('verify-otp')
  @HttpCode(HttpStatus.OK)
  async verifyOtp(
    @Body() body: PassengerVerifyOtpDto & { otpRequestId?: string; purpose?: 'REGISTER' | 'RESET_PIN' | 'VERIFY_DEVICE'; deviceTicket?: string; idToken?: string; name?: string; referralCode?: string; newPin?: string; role?: 'PASSENGER' | 'DRIVER' },
    @Req() req?: any,
    @Res({ passthrough: true }) res?: Response,
  ) {
    const purpose = body.purpose || 'REGISTER';

    if (purpose === 'VERIFY_DEVICE') {
      const deviceMeta = deviceMetaFrom(req);
      const ticket = body.deviceTicket || '';
      await this.authService.readDeviceTicket(ticket, body.phoneNumber, deviceMeta.deviceId);
      if (body.idToken) {
        await this.authService.assertFirebasePhone(body.idToken, body.phoneNumber);
      } else {
        await this.passengerService.verifyOtp(body.phoneNumber, body.otp, 'VERIFY_DEVICE', body.otpRequestId);
      }
      const result = await this.authService.completeDeviceLogin(ticket, body.phoneNumber, deviceMeta);
      return this.finalizeAuthResponse({ ...result, purpose }, req, res);
    }

    if (purpose === 'RESET_PIN') {
      if (!body.newPin) {
        throw new BadRequestException('กรุณากำหนด PIN ใหม่');
      }
      const result = await this.passengerService.resetPinWithOtp(body.phoneNumber, body.otp, body.newPin, deviceMetaFrom(req), {
        role: body.role === 'DRIVER' ? 'DRIVER' : 'PASSENGER',
        idToken: body.idToken,
      });
      return this.finalizeAuthResponse({ ...result, purpose: 'RESET_PIN' }, req, res);
    }

    // Role-aware registration
    if (body.role === 'DRIVER') {
      // An existing driver with a PIN must sign in with the PIN; OTP alone must not
      // open the account or overwrite its name/plate (SIM swap protection).
      const status = await this.authService.checkUserStatus(body.phoneNumber, 'DRIVER').catch(() => ({ exists: false } as any));
      if (status.exists && status.hasPin) {
        throw new ConflictException('บัญชีคนขับนี้ตั้ง PIN แล้ว กรุณาเข้าสู่ระบบด้วย PIN หรือติดต่อเจ้าหน้าที่หากลืม PIN');
      }
      // 1. Verify OTP with Redis
      await this.passengerService.verifyOtp(body.phoneNumber, body.otp, 'REGISTER', body.otpRequestId);

      // 2. Register/Find Driver entity
      const driver = await this.authService.registerDriver({
        phoneNumber: body.phoneNumber,
        fullName: body.name || 'พาร์ทเนอร์คนขับ',
        inviteCode: body.referralCode || 'WIN888',
      });

      const tokens = await this.authService.issueTokens(driver.id, 'DRIVER', deviceMetaFrom(req));

      return this.finalizeAuthResponse({
        success: true,
        ...tokens,
        driverId: driver.id,
        user: {
          id: driver.id,
          name: driver.name,
          phone: driver.phone,
        },
        hasPin: !!driver.pin_hash,
        purpose: 'REGISTER',
      }, req, res);
    }

    const result = await this.passengerService.register({
      phoneNumber: body.phoneNumber,
      otp: body.otp,
      otpRequestId: body.otpRequestId,
      name: body.name || 'ผู้ใช้งานใหม่',
      referralCode: body.referralCode,
    } as PassengerRegisterDto, deviceMetaFrom(req));

    return this.finalizeAuthResponse({ ...result, purpose: 'REGISTER' }, req, res);
  }
}
