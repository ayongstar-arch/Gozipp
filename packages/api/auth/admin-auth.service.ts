import { Injectable, BadRequestException, UnauthorizedException, ForbiddenException, NotFoundException, HttpException, HttpStatus, Logger, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { JwtService } from '@nestjs/jwt';
import Redis from 'ioredis';
import { AdminEntity } from '../entities/admin.entity';
import { AuthService, DeviceMetadata } from './auth.service';
import { AuditLogService } from '../common/audit-log.service';
import { hashPin, verifyPin, PinCheck } from '../common/pin-crypto';
import { generateTotpSecret, otpauthUrl, verifyTotp } from '../common/totp';

export const ADMIN_ROLES = [
  'SUPER_ADMIN', 'ADMIN', 'SECURITY', 'FINANCE', 'OPERATIONS',
  'MARKETING', 'SUPPORT', 'SAFETY', 'AUDITOR', 'REGIONAL_ADMIN', 'WIN_LEADER',
  // legacy aliases still honored by guards
  'SUPER', 'SUPERADMIN',
];

/**
 * Admin authentication — the ONLY minter of ADMIN-family JWTs.
 * Flow: password -> (TOTP enroll once | TOTP challenge) -> HttpOnly session.
 * MFA is mandatory: no admin session is ever issued on password alone.
 */
@Injectable()
export class AdminAuthService implements OnModuleInit {
  private readonly logger = new Logger(AdminAuthService.name);
  private readonly redis: Redis;
  private readonly memCache = new Map<string, { value: string; expires: number }>();

  private static readonly MAX_ATTEMPTS = 5;
  private static readonly LOCK_SECONDS = 900;

  constructor(
    @InjectRepository(AdminEntity)
    private adminRepo: Repository<AdminEntity>,
    private jwtService: JwtService,
    private authService: AuthService,
    private auditLog: AuditLogService,
  ) {
    this.redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', {
      maxRetriesPerRequest: 1,
      lazyConnect: true,
      retryStrategy: () => null,
    });
    this.redis.on('error', (err) => {
      this.logger.debug(`Redis offline/error (using memory cache fallback): ${err?.message}`);
    });
  }

  /** Signing out ends the session on the server too, not only in this browser. */
  revokeSession(refreshToken?: string) {
    return this.authService.revokeRefreshToken(refreshToken);
  }

  private async cacheSet(key: string, value: string, ttlSeconds: number) {
    try {
      await this.redis.set(key, value, 'EX', ttlSeconds);
    } catch {
      this.memCache.set(key, { value, expires: Date.now() + ttlSeconds * 1000 });
    }
  }

  private async cacheGet(key: string): Promise<string | null> {
    try {
      return await this.redis.get(key);
    } catch {
      const item = this.memCache.get(key);
      if (!item) return null;
      if (Date.now() > item.expires) {
        this.memCache.delete(key);
        return null;
      }
      return item.value;
    }
  }

  private async cacheDel(key: string) {
    try {
      await this.redis.del(key);
    } catch {
      this.memCache.delete(key);
    }
  }

  private async cacheExists(key: string): Promise<boolean> {
    try {
      const res = await this.redis.exists(key);
      return res === 1;
    } catch {
      const val = await this.cacheGet(key);
      return val !== null;
    }
  }

  private async cacheIncr(key: string): Promise<number> {
    try {
      return await this.redis.incr(key);
    } catch {
      const current = parseInt((await this.cacheGet(key)) || '0', 10);
      const next = current + 1;
      await this.cacheSet(key, next.toString(), AdminAuthService.LOCK_SECONDS);
      return next;
    }
  }

  private async cacheExpire(key: string, ttlSeconds: number) {
    try {
      await this.redis.expire(key, ttlSeconds);
    } catch {
      const item = this.memCache.get(key);
      if (item) {
        item.expires = Date.now() + ttlSeconds * 1000;
      }
    }
  }

  async onModuleInit() {
    // 1. Ensure admins table exists safely
    try {
      await this.adminRepo.query(`
        CREATE TABLE IF NOT EXISTS admins (
          id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
          username VARCHAR(100) UNIQUE NOT NULL,
          password_hash TEXT NOT NULL,
          role VARCHAR(50) NOT NULL DEFAULT 'SUPER_ADMIN',
          mfa_secret TEXT,
          mfa_enabled BOOLEAN NOT NULL DEFAULT FALSE,
          is_active BOOLEAN NOT NULL DEFAULT TRUE,
          failed_attempts INTEGER NOT NULL DEFAULT 0,
          locked_until TIMESTAMPTZ,
          last_login_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS idx_admins_username ON admins(username);
        CREATE INDEX IF NOT EXISTS idx_admins_role ON admins(role);
      `);
    } catch (e: any) {
      this.logger.debug(`Ensure admins table check: ${e?.message}`);
    }

    const username = (process.env.ADMIN_SEED_USERNAME || '').trim();
    const password = process.env.ADMIN_SEED_PASSWORD || '';
    if (!username || !password) {
      this.logger.log('ADMIN_SEED_USERNAME/ADMIN_SEED_PASSWORD not configured — initial admin seed skipped');
      return;
    }
    if (password.length < 12 || /GozippAdmin2026|change-me|changeme/i.test(password)) {
      this.logger.error('ADMIN_SEED_PASSWORD must be a strong non-placeholder password (>= 12 chars) — seed skipped');
      return;
    }

    try {
      const existing = await this.adminRepo.findOne({ where: { username } });
      const passwordHash = await hashPin(password);

      if (existing) {
        this.logger.log(`Verified SUPER_ADMIN '${username}' exists.`);
        return;
      }

      await this.adminRepo.save({
        username,
        passwordHash,
        role: 'SUPER_ADMIN',
        mfaEnabled: false,
        mfaSecret: null,
        isActive: true,
      });
      this.logger.warn(`Seeded SUPER_ADMIN '${username}' — MFA enrollment is FORCED on first login; rotate/remove seed env afterwards`);
    } catch (err: any) {
      this.logger.error(`Error during admin seeding: ${err?.message}`);
    }
  }

  private lockKey(id: string) { return `admin_login_lock:${id}`; }
  private failKey(id: string) { return `admin_login_fail:${id}`; }

  private shortToken(adminId: string, purpose: 'ADMIN_SETUP' | 'ADMIN_CHALLENGE', seconds: number): string {
    return this.jwtService.sign({ sub: adminId, role: purpose, purpose }, { expiresIn: seconds } as any);
  }

  private readShortToken(token: string, purpose: string): string {
    try {
      const p: any = this.jwtService.verify(token);
      if (p?.purpose !== purpose || !p?.sub) throw new Error('bad token');
      return p.sub as string;
    } catch {
      throw new UnauthorizedException('รหัสยืนยันหมดอายุ กรุณาเริ่มใหม่');
    }
  }

  /** Step 1: password. Never issues a session — returns MFA challenge or forced enrollment. */
  async login(username: string, password: string, deviceMeta: DeviceMetadata = {}) {
    const name = (username || '').trim();
    if (!name || !password) throw new BadRequestException('กรุณากรอกชื่อผู้ใช้และรหัสผ่าน');

    let admin: AdminEntity | null = null;
    try {
      admin = await this.adminRepo.findOne({ where: { username: name } });
    } catch (dbErr: any) {
      this.logger.error(`Database error reading admin: ${dbErr?.message}`);
      try {
        const rows = await this.adminRepo.query(`SELECT * FROM admins WHERE username = $1 LIMIT 1`, [name]);
        if (rows && rows.length > 0) {
          admin = {
            id: rows[0].id,
            username: rows[0].username,
            passwordHash: rows[0].password_hash,
            role: rows[0].role,
            mfaSecret: rows[0].mfa_secret,
            mfaEnabled: rows[0].mfa_enabled,
            isActive: rows[0].is_active,
            failedAttempts: rows[0].failed_attempts,
            lockedUntil: rows[0].locked_until,
            lastLoginAt: rows[0].last_login_at,
            createdAt: rows[0].created_at,
            updatedAt: rows[0].updated_at,
          } as AdminEntity;
        }
      } catch (rawErr: any) {
        this.logger.error(`Raw query error: ${rawErr?.message}`);
      }
    }

    // Uniform response: unknown user behaves like a bad password (no oracle, no seed-password backdoor).
    if (!admin || !admin.isActive) throw new UnauthorizedException('ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง');

    if (await this.cacheExists(this.lockKey(admin.id))) {
      throw new HttpException('บัญชีถูกล็อกชั่วคราว 15 นาที', HttpStatus.TOO_MANY_REQUESTS);
    }

    let check: PinCheck = 'no';
    try {
      check = await verifyPin(admin.passwordHash, password);
    } catch (verErr: any) {
      this.logger.error(`verifyPin error: ${verErr?.message}`);
    }

    if (check === 'no') {
      const fails = await this.cacheIncr(this.failKey(admin.id));
      if (fails === 1) await this.cacheExpire(this.failKey(admin.id), AdminAuthService.LOCK_SECONDS);
      if (fails >= AdminAuthService.MAX_ATTEMPTS) {
        await this.cacheSet(this.lockKey(admin.id), '1', AdminAuthService.LOCK_SECONDS);
        await this.cacheDel(this.failKey(admin.id));
        await this.auditLog.log({ actorId: admin.id, actorRole: admin.role, action: 'ADMIN_LOGIN_LOCKED', ipAddress: deviceMeta.ipAddress }, { failClosed: false });
        throw new HttpException('บัญชีถูกล็อกชั่วคราว 15 นาที', HttpStatus.TOO_MANY_REQUESTS);
      }
      await this.auditLog.log({ actorId: admin.id, actorRole: admin.role, action: 'ADMIN_LOGIN_FAILED', ipAddress: deviceMeta.ipAddress });
      throw new UnauthorizedException('ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง');
    }
    if (check === 'legacy') {
      await this.adminRepo.update(admin.id, { passwordHash: await hashPin(password) });
    }
    await this.cacheDel(this.failKey(admin.id));

    if (!admin.mfaEnabled || !admin.mfaSecret) {
      // Forced enrollment on first login.
      const secret = generateTotpSecret();
      await this.cacheSet(`admin_mfa_setup:${admin.id}`, secret, 600);
      return {
        mfaSetupRequired: true,
        setupToken: this.shortToken(admin.id, 'ADMIN_SETUP', 600),
        otpauthUrl: otpauthUrl('GOZIPP', admin.username, secret),
        message: 'กรุณาผูกแอป Authenticator แล้วกรอกรหัส 6 หลักเพื่อเปิดใช้งาน',
      };
    }
    return {
      mfaRequired: true,
      challengeToken: this.shortToken(admin.id, 'ADMIN_CHALLENGE', 300),
    };
  }

  /** Step 2a: activate MFA (first login). Enables MFA + issues the session. */
  async activateMfa(setupToken: string, code: string, deviceMeta: DeviceMetadata = {}) {
    const adminId = this.readShortToken(setupToken, 'ADMIN_SETUP');
    const admin = await this.adminRepo.findOne({ where: { id: adminId } });
    if (!admin || !admin.isActive) throw new UnauthorizedException('บัญชีไม่พร้อมใช้งาน');
    const secret = await this.cacheGet(`admin_mfa_setup:${admin.id}`);
    if (!secret) throw new BadRequestException('หมดเวลา กรุณาเข้าสู่ระบบใหม่อีกครั้ง');
    if (!verifyTotp(secret, code)) throw new BadRequestException('รหัสยืนยันไม่ถูกต้อง');
    await this.adminRepo.update(admin.id, { mfaSecret: secret, mfaEnabled: true, lastLoginAt: new Date() } as any);
    await this.cacheDel(`admin_mfa_setup:${admin.id}`);
    await this.auditLog.log({ actorId: admin.id, actorRole: admin.role, action: 'ADMIN_MFA_ENABLED', ipAddress: deviceMeta.ipAddress });
    return this.openSession(admin, deviceMeta);
  }

  /** Step 2b: TOTP challenge on every subsequent login. */
  async verifyMfa(challengeToken: string, code: string, deviceMeta: DeviceMetadata = {}) {
    const adminId = this.readShortToken(challengeToken, 'ADMIN_CHALLENGE');
    const admin = await this.adminRepo.findOne({ where: { id: adminId } });
    if (!admin || !admin.isActive || !admin.mfaEnabled || !admin.mfaSecret) {
      throw new UnauthorizedException('บัญชีไม่พร้อมใช้งาน');
    }
    if (!verifyTotp(admin.mfaSecret, code)) {
      await this.auditLog.log({ actorId: admin.id, actorRole: admin.role, action: 'ADMIN_MFA_FAILED', ipAddress: deviceMeta.ipAddress });
      throw new BadRequestException('รหัสยืนยันไม่ถูกต้อง');
    }
    await this.adminRepo.update(admin.id, { lastLoginAt: new Date() } as any);
    return this.openSession(admin, deviceMeta);
  }

  private async openSession(admin: AdminEntity, deviceMeta: DeviceMetadata) {
    const tokens = await this.authService.issueTokens(admin.id, admin.role, deviceMeta);
    await this.auditLog.log({ actorId: admin.id, actorRole: admin.role, action: 'ADMIN_LOGIN', ipAddress: deviceMeta.ipAddress });
    return {
      success: true,
      ...tokens,
      admin: { id: admin.id, username: admin.username, role: admin.role, mfaEnabled: admin.mfaEnabled },
    };
  }

  async me(adminId: string) {
    const admin = await this.adminRepo.findOne({ where: { id: adminId } });
    if (!admin || !admin.isActive) throw new UnauthorizedException('บัญชีไม่พร้อมใช้งาน');
    let jurisdiction = { assignedProvinces: [] as string[], assignedStationIds: [] as string[], displayName: '' };
    try {
      const rows = await this.adminRepo.query(
        `SELECT display_name, assigned_provinces, assigned_station_ids FROM admins WHERE id = $1 LIMIT 1`,
        [adminId],
      );
      if (rows?.length) {
        jurisdiction = {
          displayName: rows[0].display_name || admin.username,
          assignedProvinces: Array.isArray(rows[0].assigned_provinces) ? rows[0].assigned_provinces : [],
          assignedStationIds: Array.isArray(rows[0].assigned_station_ids) ? rows[0].assigned_station_ids : [],
        };
      }
    } catch {}
    return {
      id: admin.id,
      username: admin.username,
      role: admin.role,
      mfaEnabled: admin.mfaEnabled,
      ...jurisdiction,
    };
  }

  async changePassword(adminId: string, currentPassword: string, newPassword: string) {
    if (!newPassword || newPassword.length < 12) {
      throw new BadRequestException('รหัสผ่านใหม่ต้องยาวอย่างน้อย 12 ตัวอักษร');
    }
    const admin = await this.adminRepo.findOne({ where: { id: adminId } });
    if (!admin) throw new UnauthorizedException('บัญชีไม่พร้อมใช้งาน');
    const check = await verifyPin(admin.passwordHash, currentPassword);
    if (check === 'no') throw new BadRequestException('รหัสผ่านเดิมไม่ถูกต้อง');
    await this.adminRepo.update(admin.id, { passwordHash: await hashPin(newPassword) });
    await this.auditLog.log({ actorId: admin.id, actorRole: admin.role, action: 'ADMIN_PASSWORD_CHANGED' });
    return { success: true };
  }

  // ===================================================================
  // PHASE 6: ENTERPRISE STAFF MANAGEMENT & JURISDICTION ENFORCEMENT
  // ===================================================================

  async listStaff() {
    const rows = await this.adminRepo.query(
      `SELECT id, username, display_name, role, mfa_enabled, is_active, failed_attempts,
              locked_until, last_login_at, assigned_provinces, assigned_station_ids, created_at
       FROM admins
       ORDER BY created_at ASC`,
    );
    return rows.map((r: any) => ({
      id: r.id,
      username: r.username,
      displayName: r.display_name || r.username,
      role: r.role,
      mfaEnabled: Boolean(r.mfa_enabled),
      isActive: Boolean(r.is_active),
      failedAttempts: Number(r.failed_attempts) || 0,
      lockedUntil: r.locked_until,
      lastLoginAt: r.last_login_at,
      assignedProvinces: Array.isArray(r.assigned_provinces) ? r.assigned_provinces : [],
      assignedStationIds: Array.isArray(r.assigned_station_ids) ? r.assigned_station_ids : [],
      createdAt: r.created_at,
    }));
  }

  async createStaff(dto: {
    username: string;
    displayName?: string;
    password: string;
    role: string;
    assignedProvinces?: string[];
    assignedStationIds?: string[];
  }) {
    const username = String(dto.username || '').trim().toLowerCase();
    if (!username || username.length < 3) {
      throw new BadRequestException('ชื่อผู้ใช้งาน (Username) ต้องมีอย่างน้อย 3 ตัวอักษร');
    }
    if (!dto.password || dto.password.length < 12) {
      throw new BadRequestException('รหัสผ่านพนักงานต้องมีความยาวอย่างน้อย 12 ตัวอักษรตามมาตรฐานความปลอดภัย');
    }
    if (!ADMIN_ROLES.includes(dto.role)) {
      throw new BadRequestException(`บทบาท ${dto.role} ไม่ถูกต้อง`);
    }

    const exists = await this.adminRepo.findOne({ where: { username } });
    if (exists) {
      throw new BadRequestException('มีชื่อผู้ใช้งานนี้ในระบบแล้ว');
    }

    const passwordHash = await hashPin(dto.password);
    const saved = await this.adminRepo.save({
      username,
      passwordHash,
      role: dto.role,
      mfaEnabled: false,
      mfaSecret: null,
      isActive: true,
    });

    await this.adminRepo.query(
      `UPDATE admins
       SET display_name = $2,
           assigned_provinces = $3::jsonb,
           assigned_station_ids = $4::jsonb
       WHERE id = $1`,
      [
        saved.id,
        dto.displayName || username,
        JSON.stringify(Array.isArray(dto.assignedProvinces) ? dto.assignedProvinces : []),
        JSON.stringify(Array.isArray(dto.assignedStationIds) ? dto.assignedStationIds : []),
      ],
    );

    return {
      id: saved.id,
      username: saved.username,
      role: saved.role,
      message: `สร้างบัญชีพนักงาน "${username}" (${dto.role}) สำเร็จ — บังคับผูก 2FA อัตโนมัติเมื่อล็อกอินครั้งแรก`,
    };
  }

  async updateStaff(
    staffId: string,
    patch: {
      role?: string;
      isActive?: boolean;
      displayName?: string;
      newPassword?: string;
      assignedProvinces?: string[];
      assignedStationIds?: string[];
    },
  ) {
    const target = await this.adminRepo.findOne({ where: { id: staffId } });
    if (!target) throw new NotFoundException('ไม่พบบัญชีพนักงานนี้');

    // Protect the last active SUPER_ADMIN from accidental lockout/demotion
    if (
      (target.role === 'SUPER_ADMIN' || target.role === 'SUPERADMIN') &&
      (patch.isActive === false || (patch.role && patch.role !== 'SUPER_ADMIN'))
    ) {
      const activeSuperCount = await this.adminRepo.count({
        where: { role: 'SUPER_ADMIN', isActive: true },
      });
      if (activeSuperCount <= 1) {
        throw new BadRequestException('ไม่อนุญาตให้ปิดหรือลดสิทธิ์บัญชี SUPER_ADMIN คนสุดท้ายของระบบ');
      }
    }

    if (patch.role) {
      if (!ADMIN_ROLES.includes(patch.role)) throw new BadRequestException('บทบาทไม่ถูกต้อง');
      target.role = patch.role;
    }
    if (typeof patch.isActive === 'boolean') {
      target.isActive = patch.isActive;
    }
    if (patch.newPassword && patch.newPassword.trim()) {
      if (patch.newPassword.length < 12) {
        throw new BadRequestException('รหัสผ่านใหม่ต้องยาวอย่างน้อย 12 ตัวอักษร');
      }
      target.passwordHash = await hashPin(patch.newPassword);
    }

    await this.adminRepo.save(target);

    if (patch.displayName !== undefined || patch.assignedProvinces !== undefined || patch.assignedStationIds !== undefined) {
      await this.adminRepo.query(
        `UPDATE admins
         SET display_name = COALESCE($2, display_name),
             assigned_provinces = COALESCE($3::jsonb, assigned_provinces),
             assigned_station_ids = COALESCE($4::jsonb, assigned_station_ids),
             updated_at = NOW()
         WHERE id = $1`,
        [
          staffId,
          patch.displayName ?? null,
          patch.assignedProvinces ? JSON.stringify(patch.assignedProvinces) : null,
          patch.assignedStationIds ? JSON.stringify(patch.assignedStationIds) : null,
        ],
      );
    }

    return { success: true, id: target.id, role: target.role, isActive: target.isActive };
  }

  async resetStaffMfaAndUnlock(staffId: string) {
    const target = await this.adminRepo.findOne({ where: { id: staffId } });
    if (!target) throw new NotFoundException('ไม่พบบัญชีพนักงานนี้');

    await this.adminRepo.update(staffId, {
      mfaEnabled: false,
      mfaSecret: null,
      failedAttempts: 0,
      lockedUntil: null,
    } as any);
    await this.cacheDel(this.lockKey(staffId));
    await this.cacheDel(this.failKey(staffId));

    return {
      success: true,
      message: `ปลดล็อกบัญชีและรีเซ็ต 2FA ของ "${target.username}" เรียบร้อยแล้ว (พนักงานต้องสแกน QR ใหม่ในครั้งถัดไป)`,
    };
  }

  async enforceJurisdiction(
    actorId: string,
    actorRole: string,
    target: { province?: string; stationId?: string },
  ) {
    if (actorRole === 'SUPER_ADMIN' || actorRole === 'SUPERADMIN' || actorRole === 'SUPER' || actorRole === 'ADMIN') {
      return;
    }

    if (actorRole === 'REGIONAL_ADMIN' && target.province) {
      try {
        const rows = await this.adminRepo.query(
          `SELECT assigned_provinces FROM admins WHERE id = $1 LIMIT 1`,
          [actorId],
        );
        const provinces: string[] = Array.isArray(rows?.[0]?.assigned_provinces) ? rows[0].assigned_provinces : [];
        if (provinces.length > 0 && !provinces.includes(target.province.trim())) {
          throw new ForbiddenException(
            `สิทธิ์ผู้ดูแลระดับภูมิภาคของคุณจำกัดเฉพาะจังหวัด: ${provinces.join(', ')}`,
          );
        }
      } catch (e) {
        if (e instanceof ForbiddenException) throw e;
      }
    }

    if (actorRole === 'WIN_LEADER' && target.stationId) {
      try {
        const rows = await this.adminRepo.query(
          `SELECT assigned_station_ids FROM admins WHERE id = $1 LIMIT 1`,
          [actorId],
        );
        const stationIds: string[] = Array.isArray(rows?.[0]?.assigned_station_ids) ? rows[0].assigned_station_ids : [];
        if (stationIds.length > 0 && !stationIds.includes(target.stationId.trim().toUpperCase())) {
          throw new ForbiddenException(
            `สิทธิ์หัวหน้าวินของคุณจำกัดเฉพาะสถานีวิน: ${stationIds.join(', ')}`,
          );
        }
      } catch (e) {
        if (e instanceof ForbiddenException) throw e;
      }
    }
  }
}
