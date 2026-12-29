import { NextRequest, NextResponse } from 'next/server';
import { verifyAccessToken } from './auth';

/** Every staff role that may read admin data (super-roles bypass like the Nest RolesGuard). */
export const ADMIN_ROLES_READ = [
  'SUPER_ADMIN', 'SUPERADMIN', 'SUPER', 'ADMIN', 'OPERATIONS', 'REGIONAL_ADMIN',
  'FINANCE', 'MARKETING', 'SUPPORT', 'SAFETY', 'AUDITOR', 'WIN_LEADER',
] as const;

/** Roles allowed to change platform configuration or money-related settings. */
export const ADMIN_ROLES_WRITE = ['SUPER_ADMIN', 'SUPERADMIN', 'SUPER', 'ADMIN', 'FINANCE', 'MARKETING'] as const;

/**
 * Verifies the HttpOnly `admin_access_token` cookie (or a Bearer header) and checks the role.
 * Returns a NextResponse to send back when access is denied, or null when allowed.
 */
export async function requireAdmin(req: NextRequest, allowedRoles: readonly string[]): Promise<NextResponse | null> {
  const bearer = req.headers.get('authorization')?.split(' ')[1];
  const token = req.cookies.get('admin_access_token')?.value || bearer;
  if (!token) {
    return NextResponse.json({ success: false, message: 'Missing authentication token' }, { status: 401 });
  }
  const payload = await verifyAccessToken(token);
  if (!payload) {
    return NextResponse.json({ success: false, message: 'Invalid or expired token' }, { status: 401 });
  }
  if (!allowedRoles.includes(payload.role)) {
    return NextResponse.json({ success: false, message: 'Forbidden: insufficient role' }, { status: 403 });
  }
  return null;
}
