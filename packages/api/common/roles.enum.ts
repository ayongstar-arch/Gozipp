export enum UserRole {
  PASSENGER = 'PASSENGER',
  DRIVER = 'DRIVER',
  ADMIN = 'ADMIN',
  SUPER_ADMIN = 'SUPER_ADMIN',
  /** @deprecated legacy alias, normalized to SUPER_ADMIN */
  SUPERADMIN = 'SUPERADMIN',
  /** @deprecated legacy alias, normalized to SUPER_ADMIN */
  SUPER = 'SUPER',
  REGIONAL_ADMIN = 'REGIONAL_ADMIN',
  WIN_LEADER = 'WIN_LEADER',
  MARKETING = 'MARKETING',
  OPERATIONS = 'OPERATIONS',
  SECURITY = 'SECURITY',
  SAFETY = 'SAFETY',
  SUPPORT = 'SUPPORT',
  FINANCE = 'FINANCE',
  AUDITOR = 'AUDITOR',
}
