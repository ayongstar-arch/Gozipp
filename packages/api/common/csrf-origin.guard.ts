import { Injectable, CanActivate, ExecutionContext, ForbiddenException, Logger } from '@nestjs/common';
import { isAllowedOrigin } from './cors.util';

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const SESSION_COOKIE_NAMES = [
  'access_token',
  'refresh_token',
  'admin_access_token',
  'admin_refresh_token',
  'network_access_token',
  'network_provider_token',
];

function extractOriginFromHeaders(headers: Record<string, string | string[] | undefined> | undefined): string | null {
  if (!headers) return null;
  const origin = typeof headers.origin === 'string' ? headers.origin.trim() : '';
  const lowerOrigin = origin.toLowerCase();
  if (origin && lowerOrigin !== 'null') return origin;

  const referer = typeof headers.referer === 'string' ? headers.referer.trim() : '';
  if (referer) {
    try {
      const parsed = new URL(referer);
      if (parsed.origin && parsed.origin.toLowerCase() !== 'null') {
        return parsed.origin;
      }
    } catch {
      return 'invalid://referer';
    }
  }
  return lowerOrigin === 'null' ? 'null' : null;
}

/**
 * Defense-in-depth CSRF Origin/Referer validation for cookie-authenticated mutations.
 * Skips stateless Bearer-authenticated API/mobile clients and HMAC-signed webhooks.
 */
@Injectable()
export class CsrfOriginGuard implements CanActivate {
  private readonly logger = new Logger(CsrfOriginGuard.name);

  canActivate(context: ExecutionContext): boolean {
    if (context.getType() !== 'http') return true;
    const req = context.switchToHttp().getRequest();
    if (!req) return true;

    const method = String(req.method || 'GET').toUpperCase();
    if (!STATE_CHANGING_METHODS.has(method)) return true;

    const url = String(req.originalUrl || req.url || '');
    const pathname = url.split('?')[0];
    if (
      pathname === '/api/v1/credit/webhook' ||
      pathname.startsWith('/api/v1/credit/webhook/') ||
      pathname === '/credit/webhook' ||
      pathname.startsWith('/credit/webhook/')
    ) {
      return true;
    }

    const authHeader = String(req.headers?.authorization || '');
    if (authHeader.startsWith('Bearer ')) return true;

    const cookies = req.cookies || {};
    const hasSessionCookie = SESSION_COOKIE_NAMES.some((name) => Boolean(cookies[name]));
    if (!hasSessionCookie) return true;

    const requestOrigin = extractOriginFromHeaders(req.headers);
    if (!requestOrigin) {
      if (process.env.NODE_ENV === 'production') {
        this.logger.warn(`Blocked cookie-authenticated ${method} ${url} missing Origin/Referer in production`);
        throw new ForbiddenException('CSRF origin validation failed');
      }
      return true;
    }

    if (requestOrigin === 'null' || !isAllowedOrigin(requestOrigin)) {
      this.logger.warn(`Blocked cross-origin cookie mutation (${method} ${url}) from Origin: ${requestOrigin}`);
      throw new ForbiddenException('CSRF origin validation failed');
    }

    return true;
  }
}
