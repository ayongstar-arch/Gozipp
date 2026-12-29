import { Injectable, CanActivate, ExecutionContext, UnauthorizedException, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt'; // ADDED
import { ROLES_KEY, PERMISSIONS_KEY } from './decorators';
import { hasPermission } from './rbac.config';
import { normalizeRole } from './role-normalize';
import { sessionCookie } from './cookie.util';

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private jwtService: JwtService) {} // Inject JwtService

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const token = sessionCookie(request) || request.headers.authorization?.split(' ')[1];

    if (!token) {
      throw new UnauthorizedException('Missing Authentication Token (Cookie)');
    }

    try {
      // 1. Verify Real JWT
      const payload = await this.jwtService.verifyAsync(token);

      // 1b. Block short-lived challenge/setup/recovery tokens and refresh tokens on API session routes
      const blockedPurposes = new Set(['ADMIN_CHALLENGE', 'ADMIN_SETUP', 'DRIVER_REGISTER', 'PIN_RECOVERY']);
      const tokenFamily = String(payload?.tokenFamily || '');
      if (
        (payload?.purpose && blockedPurposes.has(String(payload.purpose))) ||
        blockedPurposes.has(String(payload?.role || '')) ||
        tokenFamily.endsWith('_REFRESH') ||
        payload?.type === 'refresh'
      ) {
        throw new UnauthorizedException('Token type cannot be used as an access session');
      }

      // 2. Attach user to request object
      request.user = {
        sub: payload.sub,
        id: payload.sub,
        role: normalizeRole(payload.role),
        roles: [normalizeRole(payload.role)],
        tokenFamily: tokenFamily || undefined,
        orgId: payload.orgId || undefined,
        jti: payload.jti || undefined,
        mfa: payload.mfa,
      };
      
      return true;
    } catch (error) {
       throw new UnauthorizedException('Token Expired or Invalid');
    }
  }
}

/**
 * Role-based access guard with hierarchy support.
 *
 * Hierarchy rules:
 *   - SUPER and SUPERADMIN bypass all role checks (wildcard access)
 *   - ADMIN is treated as equivalent to OPERATIONS (backwards compatibility)
 *   - All other roles must match exactly
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requiredRoles = this.reflector.getAllAndOverride<string[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    // Deny by default: a route protected by RolesGuard must declare @Roles(...).
    // A missing declaration is treated as a configuration error, not as "allow everyone".
    if (!requiredRoles || requiredRoles.length === 0) {
      return false;
    }
    const { user } = context.switchToHttp().getRequest();
    
    if (!user) return false; // Strict check

    const userRoles: string[] = user.roles || [];

    // SUPER_ADMIN bypasses all role checks (legacy SUPER / SUPERADMIN are normalized to it).
    if (userRoles.map(normalizeRole).includes('SUPER_ADMIN')) {
      return true;
    }

    return requiredRoles.some((role) => {
      if (userRoles.includes(role)) return true;

      // ADMIN (legacy) is equivalent to OPERATIONS
      if (role === 'ADMIN' && userRoles.includes('OPERATIONS')) return true;
      if (role === 'OPERATIONS' && userRoles.includes('ADMIN')) return true;

      return false;
    });
  }
}

/**
 * Permission-based access guard.
 * Checks granular permissions from the RBAC config map.
 * Use with @Permissions('resource.action') decorator.
 */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requiredPermissions = this.reflector.getAllAndOverride<string[]>(PERMISSIONS_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!requiredPermissions) {
      return true; // No permissions required — allow access
    }
    const { user } = context.switchToHttp().getRequest();

    if (!user) return false;

    const userRoles: string[] = user.roles || [];

    // Check if ANY of the user's roles has ALL required permissions
    return userRoles.some((role) =>
      requiredPermissions.every((perm) => hasPermission(role, perm)),
    );
  }
}
