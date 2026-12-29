import { parseVestNumber } from '../common/vest-number';
import { passengerPassEnabled } from '../payments/pass-packages';
import { Injectable, BadRequestException, ForbiddenException, UnauthorizedException, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource } from 'typeorm';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import * as qs from 'querystring';
import * as argon2 from 'argon2';
import * as bcrypt from 'bcrypt';
import Redis from 'ioredis';

import { PassengerEntity } from '../entities/passenger.entity';
import { DriverEntity } from '../entities/driver.entity';
import { RefreshTokenEntity } from '../entities/refresh-token.entity';
import { AuditLogService } from '../common/audit-log.service';
import { RiskEngineService } from './risk-engine.service';
import { FirebaseService } from './firebase.service';
import * as crypto from 'crypto';
import { normalizeThaiMobileNumber } from '../common/phone.util';
import { hashPin, verifyPin } from '../common/pin-crypto';
import { assertNewPin } from '../common/pin-policy';
import { findInviter, withNewReferralCode } from '../common/referral-code';

export interface DeviceMetadata {
    ipAddress?: string;
    deviceId?: string;
    deviceName?: string;
    os?: string;
    browser?: string;
    location?: string;
}

@Injectable()
export class AuthService {
    private readonly logger = new Logger(AuthService.name);
    private redis: Redis;

    constructor(
        @InjectRepository(PassengerEntity) private passengerRepo: Repository<PassengerEntity>,
        @InjectRepository(DriverEntity) private driverRepo: Repository<DriverEntity>,
        @InjectRepository(RefreshTokenEntity) private refreshRepo: Repository<RefreshTokenEntity>,
        private dataSource: DataSource,
        private jwtService: JwtService,
        private configService: ConfigService,
        private auditLog: AuditLogService,
        private riskEngine: RiskEngineService,
        private firebaseService: FirebaseService,
    ) {
        this.redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
    }

    async findUserById(userId: string, role: 'PASSENGER' | 'DRIVER') {
        try {
            return role === 'PASSENGER'
                ? await this.passengerRepo.findOne({ where: { id: userId } })
                : await this.driverRepo.findOne({ where: { id: userId } });
        } catch (err: any) {
            this.logger.warn(`findUserById TypeORM error, trying raw query fallback: ${err?.message}`);
            try {
                const table = role === 'PASSENGER' ? 'passengers' : 'drivers';
                const rows = await this.dataSource.query(`SELECT * FROM ${table} WHERE id = $1 LIMIT 1`, [userId]);
                return rows[0] || null;
            } catch (rawErr: any) {
                this.logger.error(`findUserById raw query error: ${rawErr?.message}`);
                return null;
            }
        }
    }

    async findUserByPhone(phoneNumber: string, role: 'PASSENGER' | 'DRIVER') {
        phoneNumber = normalizeThaiMobileNumber(phoneNumber) || phoneNumber;
        try {
            return role === 'PASSENGER'
                ? await this.passengerRepo.findOne({ where: { phone: phoneNumber } })
                : await this.driverRepo.findOne({ where: { phone: phoneNumber } });
        } catch (err: any) {
            this.logger.warn(`findUserByPhone TypeORM error, trying raw query fallback: ${err?.message}`);
            try {
                const table = role === 'PASSENGER' ? 'passengers' : 'drivers';
                const rows = await this.dataSource.query(`SELECT * FROM ${table} WHERE phone = $1 LIMIT 1`, [phoneNumber]);
                return rows[0] || null;
            } catch (rawErr: any) {
                this.logger.error(`findUserByPhone raw query error: ${rawErr?.message}`);
                return null;
            }
        }
    }

    async findOrCreateUserByPhone(phoneNumber: string, role: 'PASSENGER' | 'DRIVER', defaultName?: string) {
        const phone = normalizeThaiMobileNumber(phoneNumber) || phoneNumber;
        let user = await this.findUserByPhone(phone, role);
        if (user) return user;

        try {
            if (role === 'DRIVER') {
                const newDriver = this.driverRepo.create({
                    phone,
                    name: (defaultName || '').trim() || 'พาร์ทเนอร์คนขับ',
                    plate: '',
                    approval_status: 'PENDING',
                    auth_provider: 'OTP',
                });
                return await this.driverRepo.save(newDriver);
            } else {
                const newPassenger = this.passengerRepo.create({
                    phone,
                    name: (defaultName || '').trim() || 'ผู้โดยสาร',
                    points_balance: passengerPassEnabled() ? 0 : 60,
                    free_rides_remaining: 3,
                });
                return await this.passengerRepo.save(newPassenger);
            }
        } catch (err: any) {
            this.logger.warn(`findOrCreateUserByPhone save failed: ${err?.message}`);
            return await this.findUserByPhone(phone, role);
        }
    }

    async registerDriver(data: {
        phoneNumber: string;
        fullName: string;
        licensePlate?: string;
        nickname?: string;
        vestNumber?: string;
        winId?: string;
        winName?: string;
        inviteCode?: string;
        profilePicUrl?: string;
    }) {
        const phone = normalizeThaiMobileNumber(data.phoneNumber) || data.phoneNumber;
        const nickname = String(data.nickname ?? '').trim().slice(0, 100);
        const vestNumber = parseVestNumber(data.vestNumber);
        let driver = await this.driverRepo.findOne({ where: { phone } });
        if (driver) {
            if (data.fullName?.trim()) driver.name = data.fullName.trim();
            if (data.licensePlate) driver.plate = data.licensePlate;
            if (nickname) driver.nickname = nickname;
            if (vestNumber) driver.vest_number = vestNumber;
            if (data.inviteCode) driver.invite_code = data.inviteCode;
            if (data.profilePicUrl) driver.profile_pic_url = data.profilePicUrl;
            return await this.driverRepo.save(driver);
        }
        driver = this.driverRepo.create({
            phone,
            name: (data.fullName || '').trim() || 'พาร์ทเนอร์คนขับ',
            plate: data.licensePlate || '',
            nickname: nickname || undefined,
            vest_number: vestNumber,
            invite_code: data.inviteCode || 'WIN888',
            approval_status: 'PENDING',
            auth_provider: 'OTP',
            profile_pic_url: data.profilePicUrl,
        });
        return await this.driverRepo.save(driver);
    }

    // --- TOKEN MANAGEMENT ---

    async issueTokens(userId: string, role: string, deviceMeta: DeviceMetadata = {}) {
        const payload = { sub: userId, role };
        
        // 1. Generate Access Token (Short-lived)
        const accessToken = this.jwtService.sign(payload);

        // 2. Generate Refresh Token (Long-lived)
        const rawToken = crypto.randomBytes(40).toString('hex');
        const tokenHash = await argon2.hash(rawToken, { type: argon2.argon2id });

        // 3. Store Refresh Token Hash
        const expiresAt = new Date();
        expiresAt.setDate(expiresAt.getDate() + 30); // 30 days

        let refreshToken = `temp_${userId}:${rawToken}`;
        try {
            const savedToken = await this.refreshRepo.save({
                userId,
                userRole: role,
                tokenHash,
                expiresAt,
                ipAddress: deviceMeta.ipAddress,
                deviceId: deviceMeta.deviceId,
                deviceName: deviceMeta.deviceName,
                os: deviceMeta.os,
                browser: deviceMeta.browser,
                location: deviceMeta.location,
                lastActiveAt: new Date(),
            });
            refreshToken = `${savedToken.id}:${rawToken}`;
        } catch (err: any) {
            this.logger.warn(`Failed persisting refresh token via TypeORM: ${err?.message || err}`);
            try {
                const rows = await this.dataSource.query(`
                    INSERT INTO refresh_tokens (user_id, user_type, token_hash, expires_at, ip_address, device_id, device_name)
                    VALUES ($1, $2, $3, $4, $5, $6, $7)
                    RETURNING id
                `, [userId, role, tokenHash, expiresAt, deviceMeta.ipAddress || null, deviceMeta.deviceId || null, deviceMeta.deviceName || null]);
                if (rows && rows[0]?.id) {
                    refreshToken = `${rows[0].id}:${rawToken}`;
                }
            } catch (rawErr: any) {
                this.logger.warn(`Raw refresh token fallback failed, using temporary session token: ${rawErr?.message}`);
            }
        }

        // 4. Log Audit Event
        try {
            await this.auditLog.log({
                actorId: userId,
                actorRole: role,
                action: 'LOGIN',
                ipAddress: deviceMeta.ipAddress,
            });
        } catch (auditErr: any) {
            this.logger.warn(`Audit log failed: ${auditErr?.message || auditErr}`);
        }

        // Return token as recordId:rawToken for fast O(1) lookup during refresh
        return { accessToken, refreshToken };
    }

    async refreshTokens(oldRefreshToken: string, deviceMeta: DeviceMetadata = {}) {
        if (!oldRefreshToken || !oldRefreshToken.includes(':')) {
             throw new UnauthorizedException('Invalid Refresh Token Format');
        }

        const [recordId, rawToken] = oldRefreshToken.split(':');
        
        // Find the token record
        const tokenRecord = await this.refreshRepo.findOne({ where: { id: recordId } });
        if (!tokenRecord) {
            throw new UnauthorizedException('Refresh Token not found');
        }

        // Verify Hash
        const isValid = await argon2.verify(tokenRecord.tokenHash, rawToken);
        if (!isValid) {
            throw new UnauthorizedException('Invalid Refresh Token');
        }

        // Check Expiry
        if (new Date() > tokenRecord.expiresAt) {
            throw new UnauthorizedException('Refresh Token Expired');
        }

        // REUSE DETECTION (Stolen Token)
        if (tokenRecord.isRevoked) {
            await this.refreshRepo.update({ userId: tokenRecord.userId }, { isRevoked: true });
            await this.auditLog.log({
                actorId: tokenRecord.userId,
                actorRole: tokenRecord.userRole,
                action: 'TOKEN_REUSE_DETECTED',
                ipAddress: deviceMeta.ipAddress,
            });
            throw new UnauthorizedException('Security Alert: Token Reuse Detected. All sessions revoked. Please log in again.');
        }

        // Token is valid. Rotate it. Maintain the same device info if not provided
        const newRawToken = crypto.randomBytes(40).toString('hex');
        const newTokenHash = await argon2.hash(newRawToken, { type: argon2.argon2id });
        const newExpiresAt = new Date();
        newExpiresAt.setDate(newExpiresAt.getDate() + 30);

        const newSavedToken = await this.refreshRepo.save({
            userId: tokenRecord.userId,
            userRole: tokenRecord.userRole,
            tokenHash: newTokenHash,
            expiresAt: newExpiresAt,
            ipAddress: deviceMeta.ipAddress || tokenRecord.ipAddress,
            deviceId: deviceMeta.deviceId || tokenRecord.deviceId,
            deviceName: deviceMeta.deviceName || tokenRecord.deviceName,
            os: deviceMeta.os || tokenRecord.os,
            browser: deviceMeta.browser || tokenRecord.browser,
            location: deviceMeta.location || tokenRecord.location,
            lastActiveAt: new Date(),
        });

        // Revoke the old token and link it to the new one
        tokenRecord.isRevoked = true;
        tokenRecord.replacedByTokenHash = newTokenHash;
        await this.refreshRepo.save(tokenRecord);

        // Generate new Access Token
        const accessToken = this.jwtService.sign({ sub: tokenRecord.userId, role: tokenRecord.userRole });

        return { accessToken, refreshToken: `${newSavedToken.id}:${newRawToken}` };
    }

    // --- GOOGLE HANDLER ---
    async validateGoogleLogin(userProfile: any, userType: 'PASSENGER' | 'DRIVER', deviceMeta: DeviceMetadata = {}) {
        return this.findOrCreateSocialUser(
            'GOOGLE',
            userProfile.providerId,
            userProfile,
            userType,
            deviceMeta
        );
    }

    // --- LINE HANDLER (Manual Implementation) ---
    async handleLineCallback(code: string, userType: 'PASSENGER' | 'DRIVER', deviceMeta: DeviceMetadata = {}) {
        try {
            // 1. Exchange Code for Token
            const tokenRes = await axios.post(
                'https://api.line.me/oauth2/v2.1/token',
                qs.stringify({
                    grant_type: 'authorization_code',
                    code: code,
                    redirect_uri: this.configService.get('LINE_CALLBACK_URL'),
                    client_id: this.configService.get('LINE_CHANNEL_ID'),
                    client_secret: this.configService.get('LINE_CHANNEL_SECRET'),
                }),
                { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }
            );

            const { access_token, id_token } = tokenRes.data;

            // 2. Get User Profile
            const profileRes = await axios.get('https://api.line.me/v2/profile', {
                headers: { Authorization: `Bearer ${access_token}` },
            });

            const profile = profileRes.data; // { userId, displayName, pictureUrl, statusMessage }

            // 3. Find or Create
            return this.findOrCreateSocialUser(
                'LINE',
                profile.userId,
                {
                    email: undefined, // LINE doesn't always provide email
                    firstName: profile.displayName,
                    lastName: '',
                    picture: profile.pictureUrl,
                },
                userType,
                deviceMeta
            );

        } catch (error) {
            console.error('LINE Login Error:', error.response?.data || error.message);
            throw new BadRequestException('LINE Login Failed');
        }
    }

    private getWelcomePromotionPoints(): number {
        if (passengerPassEnabled()) return 0; // new passengers get trial days instead
        try {
            const fs = require('fs');
            const path = require('path');
            const candidates = [
                path.resolve(process.cwd(), 'packages', 'shared', 'promotions-config.json'),
                path.resolve(process.cwd(), '..', '..', 'packages', 'shared', 'promotions-config.json'),
                path.resolve(process.cwd(), '..', 'packages', 'shared', 'promotions-config.json'),
                'c:/Users/acer/Videos/Project/Gozipp/packages/shared/promotions-config.json',
            ];
            for (const c of candidates) {
                if (fs.existsSync(c)) {
                    const parsed = JSON.parse(fs.readFileSync(c, 'utf8'));
                    const promo = parsed.find((p: any) => p.type === 'NEW_PASSENGER' && p.isActive);
                    if (promo && typeof promo.points === 'number') {
                        return promo.points;
                    }
                }
            }
        } catch {}
        return 60;
    }

    // --- UNIFORM LOGIC ---
    private async findOrCreateSocialUser(
        provider: string,
        providerId: string,
        profile: { email?: string; firstName: string; lastName?: string; picture?: string },
        userType: 'PASSENGER' | 'DRIVER',
        deviceMeta: DeviceMetadata = {}
    ) {
        if (userType === 'PASSENGER') {
            let passenger = await this.passengerRepo.findOne({
                where: [
                    { provider_id: providerId, auth_provider: provider },
                ]
            });

            if (!passenger) {
                // Register new passenger with Admin-configured welcome promotion points
                const welcomePoints = this.getWelcomePromotionPoints();
                const newId = `P-${crypto.randomUUID().slice(0, 8)}`;
                passenger = this.passengerRepo.create({
                    id: newId,
                    name: profile.firstName + (profile.lastName ? ' ' + profile.lastName : ''),
                    phone: null, // Phone must be verified separately for social accounts
                    email: profile.email,
                    avatar_url: profile.picture,
                    auth_provider: provider,
                    provider_id: providerId,
                    points_balance: welcomePoints,
                    free_rides_remaining: 3
                });
                await this.passengerRepo.save(passenger);

                await this.auditLog.log({
                    actorId: passenger.id,
                    actorRole: 'PASSENGER',
                    action: 'REGISTER_SOCIAL',
                    metadata: { provider }
                });
            }

            // Generate Tokens
            const tokens = await this.issueTokens(passenger.id, 'PASSENGER', deviceMeta);

            return {
                ...tokens,
                user: {
                    id: passenger.id,
                    name: passenger.name,
                    avatar: passenger.avatar_url,
                    points: passenger.points_balance
                }
            };

        } else {
            let driver = await this.driverRepo.findOne({
                where: { provider_id: providerId, auth_provider: provider }
            });

            if (!driver) {
                // Create Pending Driver
                const newId = `D-${crypto.randomUUID().slice(0, 8)}`;
                driver = this.driverRepo.create({
                    id: newId,
                    phone: '', // Unknown
                    name: profile.firstName,
                    plate: '', // Unknown
                    invite_code: 'SOCIAL', // Marker
                    approval_status: 'PENDING',
                    auth_provider: provider,
                    provider_id: providerId,
                    email: profile.email,
                    profile_pic_url: profile.picture
                });
                await this.driverRepo.save(driver);

                await this.auditLog.log({
                    actorId: driver.id,
                    actorRole: 'DRIVER',
                    action: 'REGISTER_SOCIAL',
                    metadata: { provider }
                });
            }

            const tokens = await this.issueTokens(driver.id, 'DRIVER', deviceMeta);

            return {
                ...tokens,
                user: {
                    id: driver.id,
                    name: driver.name,
                    status: driver.approval_status
                }
            };
        }
    }

    // Generate LINE Login URL
    getLineLoginUrl(userType: 'PASSENGER' | 'DRIVER') {
        const params = qs.stringify({
            response_type: 'code',
            client_id: this.configService.get('LINE_CHANNEL_ID'),
            redirect_uri: this.configService.get('LINE_CALLBACK_URL'),
            state: userType, // Pass user type in state
            scope: 'profile openid',
        });
        return `https://access.line.me/oauth2/v2.1/authorize?${params}`;
    }

    // --- FIREBASE OTP (MASTER) ---
    /**
     * Master OTP login/registration via Firebase Phone Auth.
     * 1. Verify Firebase ID token signature (proves user owns the phone number)
     * 2. Ensure token phone matches the claimed phone number
     * 3. Find-or-create Passenger/Driver row (single source of truth: Postgres)
     * 4. Issue Gozipp JWT + refresh token (HttpOnly cookies set by controller)
     *
     * ThaiBulkSMS OTP (PassengerService.requestOtp) is deprecated fallback only.
     */
    async verifyFirebaseLogin(
        idToken: string,
        phoneNumber: string,
        name: string | undefined,
        role: 'PASSENGER' | 'DRIVER',
        deviceMeta: DeviceMetadata = {},
        referralCode?: string,
    ) {
        const decoded = await this.firebaseService.verifyIdToken(idToken);
        // The verified phone number from Firebase is the only proof of phone ownership.
        // Never fall back to the number the client sent (dev TEST_ID_TOKEN excepted).
        if (!decoded.phone_number && idToken !== 'TEST_ID_TOKEN') {
            throw new UnauthorizedException('การยืนยันตัวตนล้มเหลว: ไม่พบเบอร์โทรศัพท์ที่ยืนยันแล้ว');
        }
        const localPhone = this.firebaseService.toLocalPhone(phoneNumber, decoded.phone_number);
        const normalized = normalizeThaiMobileNumber(localPhone);
        if (!normalized) throw new BadRequestException('กรุณากรอกเบอร์โทรศัพท์มือถือไทยให้ถูกต้อง');

        // Token phone must match claimed phone (skip only for dev TEST_ID_TOKEN bypass).
        if (decoded.phone_number && idToken !== 'TEST_ID_TOKEN') {
            const expected = normalized.startsWith('0') ? `+66${normalized.slice(1)}` : normalized;
            if (decoded.phone_number !== expected) {
                throw new BadRequestException('เบอร์โทรศัพท์ไม่ตรงกับที่ยืนยัน');
            }
        }

        if (role === 'PASSENGER') {
            let passenger: any = null;
            try {
                passenger = await this.passengerRepo.findOne({ where: { phone: normalized } });
            } catch (err: any) {
                this.logger.warn(`TypeORM passenger lookup error, trying raw query fallback: ${err?.message}`);
                try {
                    const rows = await this.dataSource.query(`SELECT * FROM passengers WHERE phone = $1 LIMIT 1`, [normalized]);
                    if (rows && rows.length > 0) passenger = rows[0];
                } catch (rawErr: any) {
                    this.logger.error(`Raw query passenger lookup failed: ${rawErr?.message}`);
                }
            }

            const isNew = !passenger;
            if (!passenger) {
                const cleanName = (name || '').trim() || 'ผู้ใช้งานใหม่';
                if (cleanName.length < 2) throw new BadRequestException('กรุณากรอกชื่อ-นามสกุล');

                let inviter: Awaited<ReturnType<typeof findInviter>> = {};
                if (referralCode) {
                    try {
                        inviter = await findInviter(referralCode, normalized, this.passengerRepo, this.driverRepo);
                    } catch (e: any) {
                        this.logger.warn(`Referral lookup failed: ${e?.message}`);
                    }
                }

                const welcomePoints = this.getWelcomePromotionPoints();
                try {
                    passenger = await withNewReferralCode((code) => this.passengerRepo.save(this.passengerRepo.create({
                        phone: normalized,
                        name: cleanName.slice(0, 200),
                        auth_provider: 'OTP',
                        provider_id: decoded.uid,
                        points_balance: welcomePoints,
                        free_rides_remaining: 3,
                        referral_code: code,
                        ...inviter,
                    })));
                } catch (saveErr: any) {
                    this.logger.warn(`TypeORM save passenger failed, executing raw UPSERT fallback: ${saveErr?.message}`);
                    const newId = crypto.randomUUID();
                    await withNewReferralCode((code) => this.dataSource.query(`
                        INSERT INTO passengers (id, phone, name, auth_provider, provider_id, points_balance, free_rides_remaining, referral_code, referred_by_id, referred_by_driver_id)
                        VALUES ($1, $2, $3, 'OTP', $4, $7, 3, $5, $6, $8)
                        ON CONFLICT (phone) DO UPDATE 
                        SET name = EXCLUDED.name, provider_id = EXCLUDED.provider_id
                    `, [newId, normalized, cleanName.slice(0, 200), decoded.uid, code, inviter.referred_by_id ?? null, welcomePoints, inviter.referred_by_driver_id ?? null]));

                    const rows = await this.dataSource.query(`SELECT * FROM passengers WHERE phone = $1 LIMIT 1`, [normalized]);
                    passenger = (rows && rows[0]) ? rows[0] : ({ id: newId, phone: normalized, name: cleanName, points_balance: welcomePoints, free_rides_remaining: 3 } as any);
                }

                try {
                    await this.auditLog.log({
                        actorId: passenger.id,
                        actorRole: 'PASSENGER',
                        action: 'REGISTER_FIREBASE',
                        metadata: { phone: normalized },
                        ipAddress: deviceMeta.ipAddress,
                    });
                } catch (auditErr: any) {
                    this.logger.warn(`Audit log registration failed: ${auditErr?.message}`);
                }
            } else if (!passenger.provider_id && decoded.uid) {
                try {
                    passenger.provider_id = decoded.uid;
                    if (name?.trim()) passenger.name = name.trim().slice(0, 200);
                    await this.passengerRepo.save(passenger);
                } catch (updErr: any) {
                    this.logger.warn(`Update passenger provider_id failed, running raw update: ${updErr?.message}`);
                    await this.dataSource.query(`UPDATE passengers SET provider_id = $1 WHERE id = $2`, [decoded.uid, passenger.id]).catch(() => null);
                }
            }

            const tokens = await this.issueTokens(passenger.id, 'PASSENGER', deviceMeta);
            return {
                success: true,
                ...tokens,
                passengerId: passenger.id,
                name: passenger.name,
                phoneNumber: passenger.phone,
                pointsBalance: Number(passenger.points_balance) ?? 0,
                freeRidesRemaining: passenger.free_rides_remaining ?? 0,
                hasPin: !!passenger.pin_hash,
                isNew,
                purpose: 'REGISTER' as const,
            };
        }

        // DRIVER
        let driver: any = null;
        try {
            driver = await this.driverRepo.findOne({ where: { phone: normalized } });
        } catch (err: any) {
            this.logger.warn(`TypeORM driver lookup error, trying raw query fallback: ${err?.message}`);
            try {
                const rows = await this.dataSource.query(`SELECT * FROM drivers WHERE phone = $1 LIMIT 1`, [normalized]);
                if (rows && rows.length > 0) driver = rows[0];
            } catch (rawErr: any) {
                this.logger.error(`Raw query driver lookup failed: ${rawErr?.message}`);
            }
        }

        const isNew = !driver;
        if (!driver) {
            const cleanName = (name || '').trim() || 'คนขับใหม่';
            try {
                driver = this.driverRepo.create({
                    phone: normalized,
                    name: cleanName.slice(0, 200),
                    plate: '',
                    invite_code: 'FIREBASE',
                    approval_status: 'PENDING',
                    auth_provider: 'OTP',
                    provider_id: decoded.uid,
                });
                driver = await this.driverRepo.save(driver);
            } catch (saveErr: any) {
                this.logger.warn(`TypeORM save driver failed, running raw insert fallback: ${saveErr?.message}`);
                const newId = crypto.randomUUID();
                await this.dataSource.query(`
                    INSERT INTO drivers (id, phone, name, plate, invite_code, approval_status, auth_provider, provider_id)
                    VALUES ($1, $2, $3, '', 'FIREBASE', 'PENDING', 'OTP', $4)
                    ON CONFLICT (phone) DO UPDATE SET name = EXCLUDED.name, provider_id = EXCLUDED.provider_id
                `, [newId, normalized, cleanName.slice(0, 200), decoded.uid]);

                const rows = await this.dataSource.query(`SELECT * FROM drivers WHERE phone = $1 LIMIT 1`, [normalized]);
                driver = (rows && rows[0]) ? rows[0] : ({ id: newId, phone: normalized, name: cleanName, approval_status: 'PENDING' } as any);
            }

            try {
                await this.auditLog.log({
                    actorId: driver.id,
                    actorRole: 'DRIVER',
                    action: 'REGISTER_FIREBASE',
                    metadata: { phone: normalized },
                    ipAddress: deviceMeta.ipAddress,
                });
            } catch (auditErr: any) {
                this.logger.warn(`Audit log registration driver failed: ${auditErr?.message}`);
            }
        } else if (!driver.provider_id && decoded.uid) {
            try {
                driver.provider_id = decoded.uid;
                await this.driverRepo.save(driver);
            } catch (updErr: any) {
                this.logger.warn(`Update driver provider_id failed, running raw update: ${updErr?.message}`);
                await this.dataSource.query(`UPDATE drivers SET provider_id = $1 WHERE id = $2`, [decoded.uid, driver.id]).catch(() => null);
            }
        }

        const tokens = await this.issueTokens(driver.id, 'DRIVER', deviceMeta);
        return {
            success: true,
            ...tokens,
            driverId: driver.id,
            name: driver.name,
            phoneNumber: driver.phone,
            approvalStatus: driver.approval_status,
            hasPin: !!driver.pin_hash,
            isNew,
            purpose: 'REGISTER' as const,
        };
    }

    // --- PIN MANAGEMENT ---
    async setPin(userId: string, pin: string, role: 'PASSENGER' | 'DRIVER') {
        assertNewPin(pin);
        const hash = await hashPin(pin);

        if (role === 'PASSENGER') {
            await this.passengerRepo.update(userId, { pin_hash: hash });
        } else {
            await this.driverRepo.update(userId, { pin_hash: hash });
        }

        await this.auditLog.log({
            actorId: userId,
            actorRole: role,
            action: 'SET_PIN',
        });

        return { success: true };
    }

    async createPinResetRequest(phoneNumber: string, role: 'PASSENGER' | 'DRIVER') {
        const user = await this.findUserByPhone(phoneNumber, role);
        if (!user) throw new BadRequestException('ไม่พบบัญชีผู้ใช้นี้');
        if (!user.pin_hash) throw new BadRequestException('บัญชียังไม่ได้ตั้ง PIN');

        const requestId = crypto.randomUUID();
        const payload = {
            requestId,
            userId: user.id,
            phoneNumber: user.phone,
            role,
            status: 'PENDING',
            createdAt: Date.now(),
            expiresAt: Date.now() + 10 * 60 * 1000,
        };
        await this.redis.set(`pin_reset_request:${requestId}`, JSON.stringify(payload), 'EX', 600);
        return { success: true, requestId, expiresInSeconds: 600 };
    }

    async getPinResetRequest(requestId: string) {
        const raw = await this.redis.get(`pin_reset_request:${requestId}`);
        if (!raw) throw new BadRequestException('ไม่พบคำขอรีเซ็ต PIN');
        return JSON.parse(raw);
    }

    async listPendingPinResetRequests(userId: string, role: 'PASSENGER' | 'DRIVER') {
        const keys = await this.redis.keys('pin_reset_request:*');
        const requests = [];
        for (const key of keys) {
            const raw = await this.redis.get(key);
            if (!raw) continue;
            const request = JSON.parse(raw);
            if (request.userId === userId && request.role === role && request.status === 'PENDING') {
                requests.push(request);
            }
        }
        return { requests };
    }

    async approvePinResetRequest(requestId: string, userId: string, role: 'PASSENGER' | 'DRIVER') {
        const raw = await this.redis.get(`pin_reset_request:${requestId}`);
        if (!raw) throw new BadRequestException('ไม่พบคำขอรีเซ็ต PIN');
        const request = JSON.parse(raw);
        if (request.role !== role || request.userId !== userId) {
            throw new BadRequestException('คำขอนี้ไม่ตรงกับบัญชีที่ล็อกอินอยู่');
        }
        request.status = 'APPROVED';
        request.approvedAt = Date.now();
        await this.redis.set(`pin_reset_request:${requestId}`, JSON.stringify(request), 'EX', 600);
        await this.auditLog.log({
            actorId: userId,
            actorRole: role,
            action: 'APPROVE_PIN_RESET',
            metadata: { requestId },
        });
        return { success: true };
    }

    async completePinReset(requestId: string, newPin: string) {
        const raw = await this.redis.get(`pin_reset_request:${requestId}`);
        if (!raw) throw new BadRequestException('ไม่พบคำขอรีเซ็ต PIN');
        const request = JSON.parse(raw);
        if (request.status !== 'APPROVED') {
            throw new BadRequestException('คำขอยังไม่ได้รับอนุมัติจากอุปกรณ์ที่เชื่อถือได้');
        }
        if (Date.now() > request.expiresAt) {
            throw new BadRequestException('คำขอรีเซ็ต PIN หมดอายุแล้ว');
        }

        await this.setPin(request.userId, newPin, request.role);
        request.status = 'COMPLETED';
        request.completedAt = Date.now();
        await this.redis.set(`pin_reset_request:${requestId}`, JSON.stringify(request), 'EX', 120);

        return { success: true };
    }

    async changePin(userId: string, currentPin: string, nextPin: string, role: 'PASSENGER' | 'DRIVER') {
        if (!/^\d{6}$/.test(currentPin) || !/^\d{6}$/.test(nextPin)) {
            throw new BadRequestException('PIN ต้องเป็นตัวเลข 6 หลัก');
        }
        if (currentPin === nextPin) {
            throw new BadRequestException('PIN ใหม่ต้องไม่ซ้ำกับ PIN เดิม');
        }
        assertNewPin(nextPin);

        const cooldownKey = `pin_change_cooldown:${role}:${userId}`;
        const failKey = `pin_change_fail:${role}:${userId}`;
        const failCount = parseInt((await this.redis.get(failKey)) || '0', 10);
        if (await this.redis.exists(cooldownKey)) {
            throw new BadRequestException('กรุณารอสักครู่ก่อนลองเปลี่ยน PIN อีกครั้ง');
        }

        let user;
        if (role === 'PASSENGER') {
            user = await this.passengerRepo.findOne({ where: { id: userId } });
        } else {
            user = await this.driverRepo.findOne({ where: { id: userId } });
        }
        if (!user?.pin_hash) throw new BadRequestException('PIN not set');

        const pinCheck = await verifyPin(user.pin_hash, currentPin);
        // Pre-pepper argon2 hashes are accepted and transparently re-hashed below.
        // Legacy bcrypt accounts must complete one PIN login (auto-upgrade) first.
        const isValid = pinCheck !== 'no';
        if (!isValid) {
            const nextFailCount = failCount + 1;
            await this.redis
              .multi()
              .set(failKey, String(nextFailCount), 'EX', 900)
              .set(cooldownKey, '1', 'EX', nextFailCount >= 3 ? 900 : 60)
              .exec();
            throw new BadRequestException('PIN ปัจจุบันไม่ถูกต้อง');
        }

        const newHash = await hashPin(nextPin);
        if (role === 'PASSENGER') {
            await this.passengerRepo.update(userId, { pin_hash: newHash });
        } else {
            await this.driverRepo.update(userId, { pin_hash: newHash });
        }

        await this.redis.del(failKey);
        await this.redis.del(cooldownKey);

        await this.auditLog.log({
            actorId: userId,
            actorRole: role,
            action: 'CHANGE_PIN',
        });

        return { success: true };
    }

    async validatePinLogin(phoneNumber: string, pin: string, role: 'PASSENGER' | 'DRIVER', deviceMeta: DeviceMetadata = {}) {
        phoneNumber = this.requirePhoneNumber(phoneNumber);
        let user;
        if (role === 'PASSENGER') {
            user = await this.passengerRepo.findOne({ where: { phone: phoneNumber } });
        } else {
            user = await this.driverRepo.findOne({ where: { phone: phoneNumber } });
        }

        if (!user) throw new UnauthorizedException('ไม่พบบัญชีของเบอร์นี้');
        if (!user.pin_hash) throw new UnauthorizedException({ message: 'บัญชีนี้ยังไม่ได้ตั้ง PIN กรุณายืนยัน OTP ก่อน', code: 'PIN_NOT_SET' });

        // --- Per-account PIN brute-force lockout (6-digit PIN = 1M combos) ---
        const PIN_MAX_ATTEMPTS = 5;
        const PIN_LOCK_SECONDS = 900; // 15 minutes
        const pinLockKey = `pin_login_lock:${role}:${user.id}`;
        const pinFailKey = `pin_login_fail:${role}:${user.id}`;
        if (await this.redis.exists(pinLockKey)) {
            throw new HttpException('กรอกรหัส PIN ผิดครบจำนวนครั้ง บัญชีถูกล็อกชั่วคราว 15 นาที', HttpStatus.TOO_MANY_REQUESTS);
        }

        let isValid = false;
        const isLegacyBcrypt = user.pin_hash.startsWith('$2b$') || user.pin_hash.startsWith('$2a$') || user.pin_hash.startsWith('$2y$');

        if (isLegacyBcrypt) {
            isValid = await bcrypt.compare(pin, user.pin_hash);
            if (isValid) {
                // Auto-upgrade to peppered Argon2id
                const newHash = await hashPin(pin);
                if (role === 'PASSENGER') await this.passengerRepo.update(user.id, { pin_hash: newHash });
                else await this.driverRepo.update(user.id, { pin_hash: newHash });
            }
        } else {
            // Peppered Argon2id; pre-pepper hashes auto-upgrade on success.
            const pinCheck = await verifyPin(user.pin_hash, pin);
            isValid = pinCheck !== 'no';
            if (pinCheck === 'legacy') {
                const newHash = await hashPin(pin);
                if (role === 'PASSENGER') await this.passengerRepo.update(user.id, { pin_hash: newHash });
                else await this.driverRepo.update(user.id, { pin_hash: newHash });
            }
        }

        if (!isValid) {
            const fails = await this.redis.incr(pinFailKey);
            if (fails === 1) await this.redis.expire(pinFailKey, PIN_LOCK_SECONDS);
            if (fails >= PIN_MAX_ATTEMPTS) {
                await this.redis.set(pinLockKey, '1', 'EX', PIN_LOCK_SECONDS);
                await this.redis.del(pinFailKey);
                await this.auditLog.log({
                    actorId: user.id,
                    actorRole: role,
                    action: 'LOGIN_PIN_LOCKED',
                    metadata: { phone: phoneNumber },
                    ipAddress: deviceMeta.ipAddress,
                });
                throw new HttpException('กรอกรหัส PIN ผิดครบจำนวนครั้ง บัญชีถูกล็อกชั่วคราว 15 นาที', HttpStatus.TOO_MANY_REQUESTS);
            }
            await this.auditLog.log({
                actorId: user.id,
                actorRole: role,
                action: 'LOGIN_FAILED_PIN',
                metadata: { phone: phoneNumber },
                ipAddress: deviceMeta.ipAddress,
            });
            throw new UnauthorizedException(`รหัส PIN ไม่ถูกต้อง ลองได้อีก ${PIN_MAX_ATTEMPTS - fails} ครั้ง`);
        }

        // PIN correct — clear brute-force counters.
        await this.redis.del(pinFailKey);
        await this.redis.del(pinLockKey);

        // A PIN only opens the account on a device that has already proven the phone number.
        // Drivers opt in later (PIN_NEW_DEVICE_OTP_DRIVER): installed apps without the OTP step would be locked out.
        // Until then every PIN sign-in still records the device, so known devices need no OTP afterwards.
        const otpGate = role === 'PASSENGER'
            ? process.env.PIN_NEW_DEVICE_OTP !== 'false'
            : process.env.PIN_NEW_DEVICE_OTP_DRIVER === 'true';

        // RISK ENGINE EVALUATION
        if (deviceMeta.ipAddress) {
            const risk = await this.riskEngine.evaluateLoginRisk(user.id, deviceMeta.ipAddress);
            if (risk.highRisk) {
                await this.auditLog.log({
                    actorId: user.id,
                    actorRole: role,
                    action: 'LOGIN_BLOCKED_RISK',
                    metadata: { reason: risk.reason },
                    ipAddress: deviceMeta.ipAddress,
                });
                // Revoke all active sessions to force a full re-authentication flow
                await this.refreshRepo.update({ userId: user.id }, { isRevoked: true });
                if (!otpGate) throw new UnauthorizedException('พบการเข้าระบบผิดปกติ กรุณาใส่ PIN อีกครั้ง');
                // Otherwise the next PIN attempt would pass: the revoked sessions no longer look risky.
                if (deviceMeta.deviceId) await this.distrustDevices(user.id, { only: deviceMeta.deviceId });
                await this.requireDeviceOtp(user, role, deviceMeta, 'RISK');
            }
        }

        if (otpGate
            && (await this.deviceTrust(user.id, role, deviceMeta.deviceId)) !== 'trusted'
            && !(await this.takeDeviceGrant(user.id, role, deviceMeta.deviceId))) {
            await this.requireDeviceOtp(user, role, deviceMeta, 'NEW_DEVICE');
        }

        return this.openSession(user, role, deviceMeta);
    }

    /** A passenger account for a phone number that another account of the same person already proved. */
    async createPassenger(phone: string, name?: string) {
        return withNewReferralCode((code) => this.passengerRepo.save(this.passengerRepo.create({
            phone,
            name: (name || '').trim().slice(0, 200) || 'ผู้โดยสาร',
            auth_provider: 'OTP',
            points_balance: this.getWelcomePromotionPoints(),
            free_rides_remaining: 3,
            referral_code: code,
        })));
    }

    async openSession(user: any, role: 'PASSENGER' | 'DRIVER', deviceMeta: DeviceMetadata) {
        const tokens = await this.issueTokens(user.id, role, deviceMeta);

        return {
            success: true,
            ...tokens,
            user: {
                id: user.id,
                name: user.name,
                phone: user.phone,
                ...(role === 'PASSENGER' ? {
                    email: user.email,
                    pointsBalance: user.points_balance,
                    freeRidesRemaining: user.free_rides_remaining,
                    avatarUrl: user.avatar_url,
                    referralCode: user.referral_code,
                } : {})
            }
        };
    }

    // --- DEVICE TRUST ---
    // Every session is opened by OTP, a passkey, social login or a PIN on a trusted device, so a
    // stored session means the device is known. trust_revoked is set when the user signs a device
    // out remotely, the PIN is reset, or a sign-in looks risky.

    /** 'revoked' = seen before but no longer trusted; 'unknown' = never seen (or idle for 180 days). */
    async deviceTrust(userId: string, role: string, deviceId?: string): Promise<'trusted' | 'revoked' | 'unknown'> {
        if (!deviceId) return 'unknown';
        try {
            const rows = await this.dataSource.query(
                `SELECT bool_or(NOT trust_revoked) AS trusted FROM refresh_tokens
                 WHERE user_id = $1 AND user_type = $2 AND device_id = $3
                   AND COALESCE(last_active_at, created_at) > NOW() - INTERVAL '180 days'`,
                [userId, role, deviceId],
            );
            const trusted = rows?.[0]?.trusted;
            return trusted === true ? 'trusted' : trusted === false ? 'revoked' : 'unknown';
        } catch (err: any) {
            this.logger.error(`Device trust lookup failed, asking for OTP: ${err?.message || err}`);
            return 'unknown';
        }
    }

    async distrustDevices(userId: string, target: { only?: string; except?: string } = {}) {
        try {
            await this.dataSource.query(
                `UPDATE refresh_tokens SET trust_revoked = TRUE
                 WHERE user_id = $1 AND ($2::text IS NULL OR device_id = $2) AND ($3::text IS NULL OR device_id IS DISTINCT FROM $3)`,
                [userId, target.only || null, target.except || null],
            );
        } catch (err: any) {
            this.logger.error(`Device distrust failed for ${userId}: ${err?.message || err}`);
        }
    }

    /** Staff-verified recovery (lost SIM) cannot receive an OTP, so it lets that one device in once. */
    private async takeDeviceGrant(userId: string, role: string, deviceId?: string): Promise<boolean> {
        if (!deviceId) return false;
        return Number(await this.redis.del(`device_grant:${role}:${userId}:${deviceId}`)) === 1;
    }

    /** The PIN was right but the phone number must be proven too. The ticket is what lets the OTP step finish the sign-in. */
    private async requireDeviceOtp(user: any, role: 'PASSENGER' | 'DRIVER', deviceMeta: DeviceMetadata, reason: 'NEW_DEVICE' | 'RISK'): Promise<never> {
        const deviceTicket = crypto.randomBytes(32).toString('hex');
        await this.redis.set(
            `device_ticket:${deviceTicket}`,
            JSON.stringify({ userId: user.id, role, phone: user.phone, deviceId: deviceMeta.deviceId || null }),
            'EX', 900,
        );
        await this.auditLog.log({
            actorId: user.id,
            actorRole: role,
            action: 'LOGIN_DEVICE_OTP_REQUIRED',
            metadata: { reason },
            ipAddress: deviceMeta.ipAddress,
        });
        // 403, not 401: a 401 makes the web client refresh the session and repeat the call.
        throw new ForbiddenException({ message: 'REQUIRE_OTP', code: 'REQUIRE_OTP', reason, deviceTicket });
    }

    async readDeviceTicket(ticket: string, phoneNumber: string, deviceId?: string): Promise<{ userId: string; role: 'PASSENGER' | 'DRIVER'; phone: string }> {
        const raw = typeof ticket === 'string' && /^[a-f0-9]{64}$/.test(ticket) ? await this.redis.get(`device_ticket:${ticket}`) : null;
        const rec = raw ? JSON.parse(raw) : null;
        if (!rec || rec.phone !== this.requirePhoneNumber(phoneNumber) || rec.deviceId !== (deviceId || null)) {
            throw new BadRequestException({ message: 'หมดเวลายืนยันอุปกรณ์ กรุณากรอก PIN อีกครั้ง', code: 'DEVICE_TICKET_EXPIRED' });
        }
        return rec;
    }

    /** Call only after the OTP for the ticket's phone number was verified. */
    async completeDeviceLogin(ticket: string, phoneNumber: string, deviceMeta: DeviceMetadata = {}) {
        const rec = await this.readDeviceTicket(ticket, phoneNumber, deviceMeta.deviceId);
        const user = await this.findUserById(rec.userId, rec.role);
        // Deleting first makes the ticket single-use even for parallel calls.
        const used = Number(await this.redis.del(`device_ticket:${ticket}`)) === 1;
        if (!used || !user || user.phone !== rec.phone) {
            throw new BadRequestException({ message: 'หมดเวลายืนยันอุปกรณ์ กรุณากรอก PIN อีกครั้ง', code: 'DEVICE_TICKET_EXPIRED' });
        }
        return this.openSession(user, rec.role, deviceMeta);
    }

    /** Proof of phone ownership from Firebase, for the same step when Firebase sends the SMS. */
    async assertFirebasePhone(idToken: string, phoneNumber: string) {
        const decoded = await this.firebaseService.verifyIdToken(idToken);
        const phone = this.requirePhoneNumber(phoneNumber);
        if (decoded.phone_number !== `+66${phone.slice(1)}`) {
            throw new BadRequestException('เบอร์โทรศัพท์ไม่ตรงกับที่ยืนยัน');
        }
    }

    async checkUserStatus(phoneNumber: string, role: 'PASSENGER' | 'DRIVER') {
        phoneNumber = this.requirePhoneNumber(phoneNumber);
        let user;
        if (role === 'PASSENGER') {
            user = await this.passengerRepo.findOne({ where: { phone: phoneNumber } });
        } else {
            user = await this.driverRepo.findOne({ where: { phone: phoneNumber } });
        }

        if (!user) return { exists: false };
        return { exists: true, hasPin: !!user.pin_hash };
    }

    private requirePhoneNumber(value: string): string {
        const normalized = normalizeThaiMobileNumber(value);
        if (!normalized) throw new BadRequestException('Invalid Thai mobile number');
        return normalized;
    }

    // --- ADMIN-ASSISTED PIN RECOVERY (lost phone / SIM cases) ---
    /**
     * Admin verifies identity offline (e.g. ID card at the win office), then
     * issues a single-use 8-char ticket shown ONCE. The user redeems it with a
     * new PIN. Admin never sees or sets the PIN itself.
     */
    async issuePinRecovery(adminId: string, adminRole: string, phoneNumber: string, role: 'PASSENGER' | 'DRIVER', ipAddress?: string) {
        const phone = this.requirePhoneNumber(phoneNumber);
        const user = role === 'PASSENGER'
            ? await this.passengerRepo.findOne({ where: { phone } })
            : await this.driverRepo.findOne({ where: { phone } });
        if (!user) throw new BadRequestException('ไม่พบบัญชีผู้ใช้นี้');
        if (!user.pin_hash) throw new BadRequestException('บัญชียังไม่ได้ตั้ง PIN');

        const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // unambiguous, no 0/O/1/I
        const bytes = crypto.randomBytes(8);
        let ticket = '';
        for (const b of bytes) ticket += alphabet[b % alphabet.length];

        const payload = {
            userId: user.id,
            role,
            phone,
            status: 'PENDING',
            issuedBy: adminId,
            issuedAt: Date.now(),
            expiresAt: Date.now() + 30 * 60 * 1000,
        };
        await this.redis.set(`pin_recovery:${ticket}`, JSON.stringify(payload), 'EX', 1800);

        // Fail closed: a recovery ticket MUST NOT exist without its audit trail.
        await this.auditLog.log({
            actorId: adminId,
            actorRole: adminRole,
            action: 'PIN_RECOVERY_ISSUED',
            resourceType: role,
            resourceId: user.id,
            metadata: { phone },
            ipAddress,
        }, { failClosed: true });

        return { success: true, ticket, expiresInSeconds: 1800 }; // ticket shown ONCE
    }

    async redeemPinRecovery(phoneNumber: string, role: 'PASSENGER' | 'DRIVER', ticket: string, newPin: string, deviceMeta: DeviceMetadata = {}) {
        // Generic errors everywhere — the ticket is the only secret, no oracle.
        const fail = () => { throw new BadRequestException('รหัสกู้ไม่ถูกต้องหรือหมดอายุ'); };
        assertNewPin(newPin);
        const phone = normalizeThaiMobileNumber(phoneNumber);
        if (!phone || !ticket || ticket.length > 16) return fail();

        const key = `pin_recovery:${ticket.toUpperCase().trim()}`;
        const raw = await this.redis.get(key);
        if (!raw) return fail();
        // Ticket space is 32^8 (~1T); misses simply don't resolve to a key.
        // Endpoint throttle (10/10min) is the brute-force backstop.
        const rec = JSON.parse(raw);
        if (rec.status !== 'PENDING' || rec.role !== role || rec.phone !== phone) return fail();
        if (Date.now() > rec.expiresAt) {
            await this.redis.del(key);
            return fail();
        }

        const user = role === 'PASSENGER'
            ? await this.passengerRepo.findOne({ where: { id: rec.userId } })
            : await this.driverRepo.findOne({ where: { id: rec.userId } });
        if (!user || user.phone !== phone) {
            await this.redis.del(key);
            return fail();
        }

        await this.setPin(user.id, newPin, role);
        await this.redis.del(key); // single-use
        // The old phone may be in someone else's hands; this device was cleared by staff.
        await this.revokeOtherSessions(user.id);
        if (deviceMeta.deviceId) {
            await this.redis.set(`device_grant:${role}:${user.id}:${deviceMeta.deviceId}`, '1', 'EX', 1800);
        }

        await this.auditLog.log({
            actorId: user.id,
            actorRole: role,
            action: 'PIN_RECOVERY_REDEEMED',
            metadata: { issuedBy: rec.issuedBy },
            ipAddress: deviceMeta.ipAddress,
        });

        return { success: true, message: 'ตั้ง PIN ใหม่สำเร็จ กรุณาเข้าสู่ระบบด้วย PIN', hasPin: true };
    }

    // --- SESSION MANAGEMENT ---
    async getUserSessions(userId: string) {
        // Return active sessions (not revoked, not expired)
        const sessions = await this.refreshRepo.find({
            where: { userId, isRevoked: false },
            order: { lastActiveAt: 'DESC' }
        });

        // Filter out expired sessions manually or in query
        const now = new Date();
        const activeSessions = sessions.filter(s => s.expiresAt > now).map(s => ({
            id: s.id,
            deviceId: s.deviceId,
            deviceName: s.deviceName || 'Unknown Device',
            os: s.os || 'Unknown OS',
            browser: s.browser || 'Unknown Browser',
            location: s.location || 'Unknown Location',
            lastActiveAt: s.lastActiveAt || s.createdAt,
            ipAddress: s.ipAddress,
            isCurrent: false // We will let the frontend figure this out if they send the current device ID
        }));

        return { sessions: activeSessions };
    }

    async revokeSession(userId: string, sessionId: string) {
        const session = await this.refreshRepo.findOne({ where: { id: sessionId, userId } });
        if (!session) {
            throw new UnauthorizedException('Session not found');
        }

        session.isRevoked = true;
        await this.refreshRepo.save(session);
        if (session.deviceId) await this.distrustDevices(userId, { only: session.deviceId });

        await this.auditLog.log({
            actorId: userId,
            actorRole: session.userRole,
            action: 'REVOKE_SESSION',
            metadata: { sessionId }
        });

        return { success: true };
    }

    /** Most recent session activity; used to spot dormant accounts before self-service recovery. */
    async lastActivityAt(userId: string): Promise<Date | null> {
        const latest = await this.refreshRepo.findOne({ where: { userId }, order: { lastActiveAt: 'DESC' } as any });
        return latest?.lastActiveAt || null;
    }

    async revokeOtherSessions(userId: string, currentDeviceId?: string) {
        const sessions = await this.refreshRepo.find({ where: { userId, isRevoked: false } });
        const toRevoke = currentDeviceId
          ? sessions.filter(session => session.deviceId !== currentDeviceId)
          : sessions;

        for (const session of toRevoke) {
            session.isRevoked = true;
            await this.refreshRepo.save(session);
        }
        await this.distrustDevices(userId, { except: currentDeviceId });

        await this.auditLog.log({
            actorId: userId,
            actorRole: sessions[0]?.userRole || 'PASSENGER',
            action: 'REVOKE_OTHER_SESSIONS',
            metadata: { currentDeviceId, revokedCount: toRevoke.length },
        });

        return { success: true, revokedCount: toRevoke.length };
    }

    async revokeRefreshToken(refreshToken?: string) {
        if (!refreshToken?.includes(':')) return;
        const [recordId, rawToken] = refreshToken.split(':');
        const session = await this.refreshRepo.findOne({ where: { id: recordId } });
        if (!session || !(await argon2.verify(session.tokenHash, rawToken))) return;
        session.isRevoked = true;
        await this.refreshRepo.save(session);
    }
}
