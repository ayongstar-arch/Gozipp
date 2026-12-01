import { Body, Controller, HttpCode, HttpStatus, Post, BadRequestException, Req, ConflictException } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { otpContextFrom } from './common/otp-guard';
import { PassengerService } from './passenger.service';
import { AuthService } from './auth/auth.service';
import { PassengerRegisterDto, PassengerRequestOtpDto, PassengerVerifyOtpDto } from './dtos';

@Controller('auth')
export class OtpController {
  constructor(
    private readonly passengerService: PassengerService,
    private readonly authService: AuthService,
  ) {}

  @Post('request-otp')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 900000 } }) // 5 requests / 15 min per IP
  async requestOtp(@Body() body: PassengerRequestOtpDto & { purpose?: 'REGISTER' | 'RESET_PIN'; role?: 'PASSENGER' | 'DRIVER'; captchaToken?: string; deviceId?: string }, @Req() req: any) {
    const ctx = otpContextFrom(req, body);
    const purpose = body.purpose || 'REGISTER';
    if (purpose === 'RESET_PIN') {
      return this.passengerService.requestPinResetOtp(body.phoneNumber, ctx);
    }
    return this.passengerService.requestOtp(body.phoneNumber, 'REGISTER', ctx);
  }

  @Post('verify-otp')
  @HttpCode(HttpStatus.OK)
  async verifyOtp(@Body() body: PassengerVerifyOtpDto & { otpRequestId?: string; purpose?: 'REGISTER' | 'RESET_PIN'; name?: string; referralCode?: string; newPin?: string; role?: 'PASSENGER' | 'DRIVER' }) {
    const purpose = body.purpose || 'REGISTER';

    if (purpose === 'RESET_PIN') {
      if (!body.newPin) {
        throw new BadRequestException('กรุณากำหนด PIN ใหม่');
      }
      const result = await this.passengerService.resetPinWithOtp(body.phoneNumber, body.otp, body.newPin);
      return { ...result, purpose: 'RESET_PIN' };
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

      const tokens = await this.authService.issueTokens(driver.id, 'DRIVER');

      return {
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
      };
    }

    const result = await this.passengerService.register({
      phoneNumber: body.phoneNumber,
      otp: body.otp,
      name: body.name || 'ผู้ใช้งานใหม่',
      referralCode: body.referralCode,
    } as PassengerRegisterDto);

    return { ...result, purpose: 'REGISTER' };
  }
}
