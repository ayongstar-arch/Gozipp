/**
 * Enterprise RBAC Configuration — 11-Role Granular Permission Matrix
 * Synchronized 1:1 between Backend Guards and Frontend Admin Console (`adminStore.ts`).
 */

export const ROLE_PERMISSIONS: Record<string, string[]> = {
  SUPER_ADMIN: ['*'],
  ADMIN: [
    'view_dashboard', 'view_warroom', 'manage_kyc', 'manage_taxi', 'manage_pricing',
    'manage_queue', 'manage_directory', 'manage_safety', 'manage_finance', 'manage_support',
    'manage_broadcast', 'view_audit',
    'dashboard.read', 'drivers.manage', 'drivers.read', 'queue.manage', 'queue.read',
    'stations.manage', 'reports.read', 'campaigns.manage', 'sos.manage', 'finance.read',
    'finance.close', 'support.manage', 'audit.read',
  ],
  OPERATIONS: [
    'view_dashboard', 'view_warroom', 'manage_kyc', 'manage_taxi',
    'manage_queue', 'manage_directory', 'manage_safety', 'manage_support', 'manage_broadcast',
    'dashboard.read', 'drivers.manage', 'drivers.read', 'queue.manage', 'queue.read',
    'stations.manage', 'reports.read', 'campaigns.manage', 'sos.read', 'support.manage',
  ],
  REGIONAL_ADMIN: [
    'view_dashboard', 'view_warroom', 'manage_kyc', 'manage_queue', 'manage_directory',
    'manage_support', 'manage_broadcast',
    'dashboard.read', 'drivers.manage', 'drivers.read', 'queue.manage', 'queue.read',
    'stations.manage', 'reports.read', 'campaigns.manage', 'sos.read', 'support.manage',
  ],
  WIN_LEADER: [
    'view_dashboard', 'manage_queue', 'manage_kyc',
    'dashboard.read', 'drivers.read', 'queue.manage', 'queue.read', 'stations.read',
  ],
  FINANCE: [
    'view_dashboard', 'manage_pricing', 'manage_finance', 'view_audit',
    'dashboard.read', 'finance.read', 'finance.close', 'wallets.read', 'reports.read', 'audit.read',
  ],
  MARKETING: [
    'view_dashboard', 'manage_pricing', 'manage_finance', 'manage_directory', 'manage_broadcast',
    'dashboard.read', 'campaigns.manage', 'rewards.manage', 'referrals.read', 'reports.read',
  ],
  SAFETY: [
    'view_dashboard', 'view_warroom', 'manage_kyc', 'manage_safety', 'manage_support', 'view_audit',
    'dashboard.read', 'sos.manage', 'sos.read', 'incidents.manage', 'drivers.suspend', 'audit.read',
  ],
  SECURITY: [
    'view_dashboard', 'view_warroom', 'manage_safety', 'view_audit',
    'dashboard.read', 'audit.read', 'audit.export', 'drivers.suspend', 'drivers.read', 'security.manage',
  ],
  SUPPORT: [
    'view_dashboard', 'view_warroom', 'manage_directory', 'manage_safety', 'manage_support',
    'dashboard.read', 'drivers.read', 'passengers.read', 'trips.read', 'queue.read', 'support.manage',
  ],
  AUDITOR: [
    'view_dashboard', 'view_audit', 'manage_finance',
    'dashboard.read', 'audit.read', 'queue.read', 'sos.read', 'reports.read',
    'drivers.read', 'passengers.read', 'stations.read', 'finance.read',
  ],
  DRIVER: [],
  PASSENGER: [],
};

export function hasPermission(role: string, permission: string): boolean {
  const perms = ROLE_PERMISSIONS[role] || [];
  return perms.includes('*') || perms.includes(permission);
}

export function getRolePermissions(role: string): string[] {
  return ROLE_PERMISSIONS[role] || [];
}
