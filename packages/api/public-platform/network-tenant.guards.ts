import { sessionCookie } from '../common/cookie.util';
import {
  Injectable,
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
  ForbiddenException,
  ServiceUnavailableException,
  SetMetadata,
  Inject,
  Optional,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { DataSource } from 'typeorm';
import Redis from 'ioredis';
import { normalizeRole } from '../common/role-normalize';
import { ADMIN_ROLES } from '../auth/admin-auth.service';

export type NetworkTokenFamily =
  | 'PASSENGER'
  | 'NETWORK_PROVIDER'
  | 'NETWORK_ORG_STAFF'
  | 'ADMIN';

export type OrgRole = 'ORG_ADMIN' | 'ORG_DISPATCHER' | 'ORG_VIEWER';

export const NETWORK_PUBLIC_CONFIG_KEY = 'config:network_public_enabled';
export const NETWORK_FAMILIES_KEY = 'network_token_families';
export const ORG_ROLES_KEY = 'network_org_roles';
export const BYPASS_KILL_SWITCH_KEY = 'network_bypass_kill_switch';

export const NETWORK_CONSENT_TYPES = {
  SHUTTLE_TERMS: 'NETWORK_SHUTTLE_TERMS',
  ORG_MEMBERSHIP_SHARE: 'NETWORK_ORG_MEMBERSHIP_SHARE',
  ACCESSIBILITY_PREF: 'NETWORK_ACCESSIBILITY_PREF',
  DISASTER_TERMS: 'NETWORK_DISASTER_TERMS',
  DISASTER_MEDIA_CONSENT: 'NETWORK_DISASTER_MEDIA_CONSENT',
  DISASTER_LOCATION_CONSENT: 'NETWORK_DISASTER_LOCATION_CONSENT',
} as const;

export const NetworkTokenFamilies = (...families: NetworkTokenFamily[]) =>
  SetMetadata(NETWORK_FAMILIES_KEY, families);

export const OrgRoles = (...roles: OrgRole[]) =>
  SetMetadata(ORG_ROLES_KEY, roles);

export const BypassKillSwitch = () => SetMetadata(BYPASS_KILL_SWITCH_KEY, true);

const ORG_ROLE_RANK: Record<OrgRole, number> = {
  ORG_VIEWER: 1,
  ORG_DISPATCHER: 2,
  ORG_ADMIN: 3,
};

export async function isNetworkKillSwitchEnabled(redis?: Redis): Promise<boolean> {
  let enabled = process.env.NETWORK_PUBLIC_ENABLED === 'true';
  if (redis) {
    try {
      const override = await redis.get(NETWORK_PUBLIC_CONFIG_KEY);
      if (override === 'true') return true;
      if (override === 'false') return false;
    } catch {
      // Fall back to env when Redis is offline
    }
  }
  return enabled;
}

/**
 * Runtime Kill Switch Guard: blocks Public R1.0 endpoints with 503 unless
 * NETWORK_PUBLIC_ENABLED (or Redis config:network_public_enabled) is 'true'.
 */
@Injectable()
export class NetworkEnabledGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Optional() @Inject('PUBLIC_PLATFORM_REDIS') private readonly redis?: Redis,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const bypass = this.reflector.getAllAndOverride<boolean>(BYPASS_KILL_SWITCH_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (bypass) return true;

    if (!(await isNetworkKillSwitchEnabled(this.redis))) {
      throw new ServiceUnavailableException({
        statusCode: 503,
        errorCode: 'NETWORK_DISABLED',
        message: 'บริการ GOZIPP Public ปิดให้บริการชั่วคราว',
      });
    }
    return true;
  }
}

export function resolveNetworkTokenFamily(payload: any): NetworkTokenFamily | 'DRIVER' | 'UNKNOWN' {
  if (payload?.tokenFamily) {
    return payload.tokenFamily;
  }
  const normalized = normalizeRole(payload?.role);
  if (normalized === 'PASSENGER') return 'PASSENGER';
  if (normalized === 'DRIVER') return 'DRIVER';
  if (ADMIN_ROLES.includes(normalized)) return 'ADMIN';
  return 'UNKNOWN';
}

/**
 * Enforces JWT token family separation and rejects commercial DRIVER tokens
 * across all Public endpoints (ADR-001).
 */
@Injectable()
export class NetworkJwtFamilyGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwtService: JwtService,
    @Optional() @Inject('PUBLIC_PLATFORM_REDIS') private readonly redis?: Redis,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const allowedFamilies = this.reflector.getAllAndOverride<NetworkTokenFamily[]>(
      NETWORK_FAMILIES_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!allowedFamilies || allowedFamilies.length === 0) {
      return false;
    }

    const request = context.switchToHttp().getRequest();
    const token =
      request.cookies?.network_access_token ||
      request.cookies?.network_provider_token ||
      sessionCookie(request) ||
      request.headers?.authorization?.split(' ')[1];

    if (!token) {
      throw new UnauthorizedException('Missing Authentication Token');
    }

    let payload: any;
    try {
      payload = await this.jwtService.verifyAsync(token);
    } catch {
      throw new UnauthorizedException('Token Expired or Invalid');
    }

    if (payload?.jti && this.redis) {
      try {
        const revoked = await this.redis.get(`revoked:jti:${payload.jti}`);
        if (revoked) {
          throw new UnauthorizedException('Session has been revoked');
        }
      } catch (err) {
        if (err instanceof UnauthorizedException) throw err;
        if (process.env.NODE_ENV === 'production') {
          throw new UnauthorizedException('Session revocation verification failed');
        }
      }
    }

    const family = resolveNetworkTokenFamily(payload);
    if (family === 'DRIVER') {
      throw new ForbiddenException({
        statusCode: 403,
        errorCode: 'NETWORK_COMMERCIAL_DRIVER_FORBIDDEN',
        message: 'บัญชีคนขับเชิงพาณิชย์ไม่สามารถใช้งานระบบ GOZIPP Public ได้',
      });
    }

    if (family === 'UNKNOWN' || !allowedFamilies.includes(family)) {
      throw new ForbiddenException({
        statusCode: 403,
        errorCode: 'NETWORK_TOKEN_FAMILY_DENIED',
        message: 'ประเภทบัญชีไม่มีสิทธิ์เข้าถึง API นี้',
      });
    }

    if (family === 'NETWORK_ORG_STAFF' && payload?.mfa !== true) {
      throw new ForbiddenException({
        statusCode: 403,
        errorCode: 'NETWORK_MFA_REQUIRED',
        message: 'บัญชีเจ้าหน้าที่องค์กรต้องยืนยัน MFA ก่อนใช้งาน',
      });
    }

    const normalizedRole = normalizeRole(payload.role);
    request.user = {
      sub: payload.sub,
      id: payload.sub,
      role: normalizedRole,
      roles: [normalizedRole],
      orgId: payload.orgId || null,
      tokenFamily: family,
      mfa: payload.mfa === true,
    };

    return true;
  }
}

/**
 * Layer-1 Tenant Isolation Guard: binds req.tenant exclusively from verified JWT orgId
 * and verifies that the organization is ACTIVE in public_organizations.
 */
@Injectable()
export class TenantGuard implements CanActivate {
  constructor(private readonly dataSource: DataSource) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const orgId: string | undefined = request.user?.orgId;

    if (!orgId) {
      throw new ForbiddenException({
        statusCode: 403,
        errorCode: 'NETWORK_TENANT_ACCESS_DENIED',
        message: 'Token ไม่ระบุองค์กรที่สังกัด',
      });
    }

    const paramOrgId = request.params?.orgId;
    if (paramOrgId && paramOrgId !== orgId) {
      throw new ForbiddenException({
        statusCode: 403,
        errorCode: 'NETWORK_TENANT_ACCESS_DENIED',
        message: 'ไม่มีสิทธิ์เข้าถึงข้อมูลข้ามองค์กร',
      });
    }

    const rows = await this.dataSource.query(
      `SELECT id, status FROM public_organizations WHERE id = $1 LIMIT 1`,
      [orgId],
    );
    if (!rows?.length || rows[0].status !== 'ACTIVE') {
      throw new ForbiddenException({
        statusCode: 403,
        errorCode: 'TENANT_SUSPENDED',
        message: 'องค์กรนี้ยังไม่เปิดใช้งานหรือถูกระงับชั่วคราว',
      });
    }

    // Immediate revocation enforcement for suspended/disabled providers or org staff
    const actorFamily = request.user?.tokenFamily;
    const actorId = request.user?.id;
    if (actorFamily === 'NETWORK_PROVIDER' && actorId) {
      const provRows = await this.dataSource.query(
        `SELECT id, status FROM public_providers WHERE id = $1 AND organization_id = $2 LIMIT 1`,
        [actorId, orgId],
      ).catch(() => []);
      if (provRows?.length && provRows[0].status !== 'ACTIVE') {
        throw new ForbiddenException({
          statusCode: 403,
          errorCode: 'PROVIDER_SUSPENDED',
          message: 'บัญชีผู้ขับรถนี้ถูกระงับการใช้งานชั่วคราว',
        });
      }
    } else if (actorFamily === 'NETWORK_ORG_STAFF' && actorId) {
      const memRows = await this.dataSource.query(
        `SELECT id, status FROM public_organization_members WHERE id = $1 AND organization_id = $2 LIMIT 1`,
        [actorId, orgId],
      ).catch(() => []);
      if (memRows?.length && memRows[0].status !== 'ACTIVE') {
        throw new ForbiddenException({
          statusCode: 403,
          errorCode: 'ORG_MEMBER_SUSPENDED',
          message: 'บัญชีเจ้าหน้าที่นี้ถูกระงับการใช้งานชั่วคราว',
        });
      }
    }

    request.tenant = Object.freeze({ organizationId: orgId });
    return true;
  }
}

@Injectable()
export class OrgRolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<OrgRole[]>(ORG_ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required || required.length === 0) return false;

    const { user } = context.switchToHttp().getRequest();
    const rank = ORG_ROLE_RANK[user?.role as OrgRole] || 0;
    const minRequired = Math.min(...required.map((r) => ORG_ROLE_RANK[r] || 99));
    return rank >= minRequired;
  }
}
