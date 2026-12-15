import { Controller, Get, Post, Body, Req, Res, UseGuards, Query, Delete, Param, UnauthorizedException, Optional, ConflictException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { assertConsent, recordConsent } from '../common/consent';
import { Response } from 'express';
import { AuthGuard as PassportAuthGuard } from '@nestjs/passport';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { AuthService } from './auth.service';
import { FirebaseVerifyDto } from '../dtos';
import { GoogleAuthGuard } from './guards/google-auth.guard';
import { setAuthCookies, clearAuthCookies } from '../common/cookie.util';
import { AuthGuard as ApiAuthGuard } from '../common/guards';
import { Throttle } from '@nestjs/throttler';

@Controller('auth')
export class AuthController {
    constructor(
        private authService: AuthService,
        private configService: ConfigService,
        private jwtService: JwtService,
        @Optional() private dataSource?: DataSource,
    ) { }

    // --- GOOGLE ---
    @Get('google')
    @UseGuards(GoogleAuthGuard)
    async googleAuth(@Req() req) { }

    @Get('google/callback')
    @UseGuards(PassportAuthGuard('google'))
    async googleAuthRedirect(@Req() req, @Res() res: Response) {
        const userType = req.query.state as 'PASSENGER' | 'DRIVER';
        const deviceMeta = this.getDeviceMeta(req);
        const result = await this.authService.validateGoogleLogin(req.user, userType, deviceMeta);

        setAuthCookies(res, result.accessToken, result.refreshToken);

        // Redirect to Frontend without token in URL
        const frontendUrl = this.configService.get('FRONTEND_URL') || 'http://localhost:5173';
        return res.redirect(`${frontendUrl}/#oauth_callback?type=${userType}`);
    }

    // --- LINE ---
    @Get('line')
    async lineAuth(@Res() res, @Query('type') type: 'PASSENGER' | 'DRIVER' = 'PASSENGER') {
        const url = this.authService.getLineLoginUrl(type);
        return res.redirect(url);
    }

    @Get('line/callback')
    async lineCallback(@Req() req: any, @Query('code') code: string, @Query('state') state: string, @Res() res: Response) {
        if (!code) return res.redirect('/#login?error=no_code');

        const userType = (state as 'PASSENGER' | 'DRIVER') || 'PASSENGER';
        const deviceMeta = this.getDeviceMeta(req);

        try {
            const result = await this.authService.handleLineCallback(code, userType, deviceMeta);
            setAuthCookies(res, result.accessToken, result.refreshToken);

            const frontendUrl = this.configService.get('FRONTEND_URL') || 'http://localhost:5173';
            return res.redirect(`${frontendUrl}/#oauth_callback?type=${userType}`);
        } catch (err) {
            console.error(err);
            return res.redirect(`${this.configService.get('FRONTEND_URL')}/#${userType.toLowerCase()}?error=line_failed`);
        }
    }

    // --- PIN AUTHENTICATION ---

    private getDeviceMeta(req: any) {
        const UAParser = require('ua-parser-js');
        const parser = new UAParser(req.headers['user-agent']);
        const result = parser.getResult();
        
        return {
            ipAddress: req.ip || req.connection?.remoteAddress,
            deviceId: req.headers['x-device-id'] as string,
            deviceName: (req.headers['x-device-name'] as string) || `${result.device.vendor || result.os.name} ${result.device.model || ''}`.trim(),
            os: `${result.os.name} ${result.os.version || ''}`.trim(),
            browser: `${result.browser.name} ${result.browser.version || ''}`.trim(),
            location: req.headers['x-device-location'] as string,
        };
    }

    // Public oracle by design (login UX needs exists/hasPin) — strict per-IP throttle is the mitigation.
    @Post('check-status')
    @Throttle({ default: { limit: 30, ttl: 60000 } }) // 30/min per IP
    async checkStatus(@Body() body: { phoneNumber: string, role: 'PASSENGER' | 'DRIVER' }) {
        return this.authService.checkUserStatus(body.phoneNumber, body.role);
    }

    // --- FIREBASE OTP (MASTER) ---
    // Client: Firebase SDK sends/verifies SMS -> POST idToken here.
    // Server verifies token, upserts user row, issues Gozipp JWT via HttpOnly cookies.
    @Post('firebase-verify')
    @Throttle({ default: { limit: 10, ttl: 600000 } }) // 10 attempts / 10 min
    async firebaseVerify(
        @Body() body: FirebaseVerifyDto,
        @Req() req: any,
        @Res({ passthrough: true }) res: Response,
    ) {
        const role = body.role === 'DRIVER' ? 'DRIVER' : 'PASSENGER';
        const deviceMeta = this.getDeviceMeta(req);
        // PDPA: a new account needs accepted terms + privacy policy before it is created.
        const before = await this.authService.checkUserStatus(body.phoneNumber, role).catch(() => ({ exists: true }));
        // An account with a PIN is never opened by OTP alone (SIM swap / recycled number).
        if (before.exists && (before as any).hasPin) {
            throw new ConflictException('บัญชีนี้ตั้ง PIN แล้ว กรุณาเข้าสู่ระบบด้วย PIN หรือเลือก "ลืม PIN"');
        }
        if (!before.exists) assertConsent({ acceptTerms: body.acceptTerms });
        const result = await this.authService.verifyFirebaseLogin(
            body.idToken, body.phoneNumber, body.name, role, deviceMeta, body.referralCode,
        );
        if (!before.exists && body.acceptTerms && this.dataSource) {
            await recordConsent((q, p) => this.dataSource!.query(q, p), (result as any).user?.phone || body.phoneNumber, {
                acceptTerms: true, marketingOptIn: body.marketingOptIn, role, ip: req.ip,
                trafficAnalysisOptIn: body.trafficAnalysisOptIn,
                userAgent: req.headers?.['user-agent'], source: 'FIREBASE',
            }, true);
        }
        setAuthCookies(res, result.accessToken, result.refreshToken);
        if (String(req?.headers?.['x-client-platform'] || '').toLowerCase() === 'web') {
            const { accessToken, refreshToken, ...rest } = result as any;
            return rest;
        }
        return {
            ...result,
            accessToken: result.accessToken,
        };
    }

    @Post('login-pin')
    @Throttle({ default: { limit: 20, ttl: 600000 } }) // 20/10min per IP, plus per-account lockout in service
    async loginWithPin(@Body() body: { phoneNumber: string, pin: string, role: 'PASSENGER' | 'DRIVER' }, @Req() req: any, @Res({ passthrough: true }) res: Response) {
        const deviceMeta = this.getDeviceMeta(req);
        const result = await this.authService.validatePinLogin(body.phoneNumber, body.pin, body.role, deviceMeta);
        setAuthCookies(res, result.accessToken, result.refreshToken);
        if (String(req?.headers?.['x-client-platform'] || '').toLowerCase() === 'web') {
            const { accessToken, refreshToken, ...rest } = result as any;
            return rest;
        }
        return {
            ...result,
            accessToken: result.accessToken,
        };
    }

    @Post('set-pin')
    async setPin(
        @Body() body: { pin: string, role?: 'PASSENGER' | 'DRIVER', userId?: string, phoneNumber?: string },
        @Req() req: any,
        @Res({ passthrough: true }) res: Response,
    ) {
        let userId = req.user?.sub || req.user?.id;
        let role = (req.user?.role || body.role || 'PASSENGER') as 'PASSENGER' | 'DRIVER';

        // 1. Check JWT from Cookie or Authorization header
        if (!userId) {
            const token = req.cookies?.access_token || req.headers.authorization?.split(' ')[1];
            if (token) {
                try {
                    const payload = await this.jwtService.verifyAsync(token);
                    userId = payload.sub;
                    role = (payload.role || role) as 'PASSENGER' | 'DRIVER';
                } catch {
                    // token invalid or expired
                }
            }
        }

        // Only the holder of a valid session may set a PIN. The old userId / phoneNumber
        // fallbacks let anyone overwrite another account's PIN and receive its tokens (P0-1).
        if (role !== 'PASSENGER' && role !== 'DRIVER') {
            throw new UnauthorizedException('Invalid session role for PIN setup');
        }

        if (!userId) {
            throw new UnauthorizedException('Missing Authentication Token (Cookie)');
        }

        // set-pin is for first-time setup only; an existing PIN changes via change-pin or recovery.
        const existing: any = await this.authService.findUserById(userId, role);
        if (existing?.pin_hash) {
            throw new UnauthorizedException('บัญชีนี้ตั้ง PIN แล้ว กรุณาใช้เมนูเปลี่ยน PIN หรือลืม PIN');
        }

        const result = await this.authService.setPin(userId, body.pin, role);

        // Issue fresh session tokens and set cookies so user is authenticated immediately
        const tokens = await this.authService.issueTokens(userId, role, this.getDeviceMeta(req));
        setAuthCookies(res, tokens.accessToken, tokens.refreshToken);

        if (String(req?.headers?.['x-client-platform'] || '').toLowerCase() === 'web') {
            return {
                ...result,
                userId,
            };
        }
        return {
            ...result,
            ...tokens,
            userId,
        };
    }

    @Post('driver-register')
    @UseGuards(ApiAuthGuard)
    async driverRegister(@Body() body: any, @Req() req: any) {
        // Requires the driver's own session (issued after OTP). The phone comes from that account,
        // never from the body, so nobody can rewrite another driver's name or plate (P0-1).
        if (req.user?.role !== 'DRIVER') throw new UnauthorizedException('Driver session required');
        const me: any = await this.authService.findUserById(req.user.sub, 'DRIVER');
        if (!me?.phone) throw new UnauthorizedException('Driver account not found');
        const driver = await this.authService.registerDriver({
            phoneNumber: me.phone,
            fullName: body.fullName || body.name,
            licensePlate: body.licensePlate || body.plate,
            winId: body.winId,
            winName: body.winName,
            inviteCode: body.inviteCode,
            profilePicUrl: body.profilePicUrl || body.profilePic,
        });
        return { success: true, message: 'บันทึกข้อมูลคนขับเรียบร้อยแล้ว', driver };
    }

    @Post('change-pin')
    @UseGuards(ApiAuthGuard)
    @Throttle({ default: { limit: 5, ttl: 900000 } })
    async changePin(@Body() body: { currentPin: string, newPin: string }, @Req() req: any) {
        return this.authService.changePin(req.user.sub, body.currentPin, body.newPin, req.user.role);
    }

    @Post('refresh')
    async refresh(@Body() body: { refreshToken: string }, @Req() req: any, @Res({ passthrough: true }) res: Response) {
        // Typically refreshToken is read from cookies, but keeping body for backward compatibility if needed, or we can read from cookies.
        const tokenToRefresh = body?.refreshToken || req.cookies?.refresh_token;
        const deviceMeta = this.getDeviceMeta(req);
        const result = await this.authService.refreshTokens(tokenToRefresh, deviceMeta);
        setAuthCookies(res, result.accessToken, result.refreshToken);
        const { accessToken, refreshToken, ...rest } = result;
        return rest;
    }

    @Post('logout')
    async logout(@Req() req: any, @Res({ passthrough: true }) res: Response) {
        await this.authService.revokeRefreshToken(req.cookies?.refresh_token);
        clearAuthCookies(res);
        return { success: true };
    }

    // --- SESSION MANAGEMENT ---
    
    @Get('sessions')
    @UseGuards(ApiAuthGuard)
    async getSessions(@Req() req: any) {
        const userId = req.user?.sub || req.user?.userId;
        return this.authService.getUserSessions(userId);
    }

    @Delete('sessions/:id')
    @UseGuards(ApiAuthGuard)
    async revokeSession(@Req() req: any, @Param('id') sessionId: string) {
        const userId = req.user?.sub || req.user?.userId;
        return this.authService.revokeSession(userId, sessionId);
    }

    @Delete('sessions')
    @UseGuards(ApiAuthGuard)
    async revokeOtherSessions(@Req() req: any) {
        const userId = req.user?.sub || req.user?.userId;
        const currentDeviceId = req.headers['x-device-id'] as string | undefined;
        return this.authService.revokeOtherSessions(userId, currentDeviceId);
    }

    // --- PIN RESET VIA TRUSTED DEVICE ---
    @Post('pin-reset/request')
    async requestPinReset(@Body() body: { phoneNumber: string, role: 'PASSENGER' | 'DRIVER' }) {
        return this.authService.createPinResetRequest(body.phoneNumber, body.role);
    }

    @Get('pin-reset/:requestId')
    async getPinReset(@Param('requestId') requestId: string) {
        return this.authService.getPinResetRequest(requestId);
    }

    @Get('pin-reset')
    @UseGuards(ApiAuthGuard)
    async listPinResets(@Req() req: any) {
        const userId = req.user?.sub || req.user?.userId;
        return this.authService.listPendingPinResetRequests(userId, req.user.role);
    }

    @Post('pin-reset/:requestId/approve')
    @UseGuards(ApiAuthGuard)
    async approvePinReset(@Req() req: any, @Param('requestId') requestId: string) {
        const userId = req.user?.sub || req.user?.userId;
        return this.authService.approvePinResetRequest(requestId, userId, req.user.role);
    }

    @Post('pin-reset/:requestId/complete')
    async completePinReset(@Param('requestId') requestId: string, @Body() body: { newPin: string }) {
        return this.authService.completePinReset(requestId, body.newPin);
    }

    // --- ADMIN-ASSISTED RECOVERY (lost phone/SIM) ---
    // Ticket issued offline by admin; redeemable once within 30 min.
    @Post('pin-recovery/redeem')
    @Throttle({ default: { limit: 10, ttl: 600000 } }) // 10/10min per IP
    async redeemPinRecovery(
        @Body() body: { phoneNumber: string, role: 'PASSENGER' | 'DRIVER', ticket: string, newPin: string },
        @Req() req: any,
    ) {
        return this.authService.redeemPinRecovery(body.phoneNumber, body.role, body.ticket, body.newPin, this.getDeviceMeta(req));
    }
}
