import { create } from 'zustand';

export type AdminSection =
  | 'dashboard'
  | 'warroom'
  | 'zones'
  | 'kyc'
  | 'taxi'
  | 'pricing'
  | 'queue'
  | 'directory'
  | 'safety'
  | 'finance'
  | 'support'
  | 'broadcast'
  | 'disaster'
  | 'staff'
  | 'payments'
  | 'audit';

export type AdminRole =
  | 'SUPER_ADMIN'
  | 'ADMIN'
  | 'SECURITY'
  | 'FINANCE'
  | 'OPERATIONS'
  | 'REGIONAL_ADMIN'
  | 'WIN_LEADER'
  | 'MARKETING'
  | 'SAFETY'
  | 'SUPPORT'
  | 'AUDITOR';

export interface AdminUser {
  id: string;
  username: string;
  role: string;
}

interface AdminState {
  sidebarCollapsed: boolean;
  mobileSidebarOpen: boolean;
  activeSection: AdminSection;
  currentRole: AdminRole;
  permissions: string[];
  adminUser: AdminUser | null;
  sessionChecked: boolean;
  /** Transfer slips waiting for a decision; null until known. */
  slipsWaiting: number | null;

  toggleSidebar: () => void;
  setMobileSidebarOpen: (open: boolean) => void;
  setActiveSection: (section: AdminSection) => void;
  setRole: (role: AdminRole) => void;
  setAdminUser: (user: AdminUser | null) => void;
  setSessionChecked: (checked: boolean) => void;
  setSlipsWaiting: (count: number | null) => void;
  hasPermission: (action: string) => boolean;
}

const ROLE_PERMISSIONS: Record<AdminRole, string[]> = {
  SUPER_ADMIN: [
    'view_dashboard', 'view_warroom', 'manage_kyc', 'manage_taxi', 'manage_pricing',
    'manage_queue', 'manage_directory', 'manage_safety', 'manage_finance', 'manage_support',
    'manage_broadcast', 'manage_disaster', 'manage_staff', 'view_audit', 'review_payments',
  ],
  ADMIN: [
    'view_dashboard', 'view_warroom', 'manage_kyc', 'manage_taxi', 'manage_pricing',
    'manage_queue', 'manage_directory', 'manage_safety', 'manage_finance', 'manage_support',
    'manage_broadcast', 'manage_disaster', 'view_audit',
  ],
  OPERATIONS: [
    'view_dashboard', 'view_warroom', 'manage_kyc', 'manage_taxi', 'manage_queue',
    'manage_directory', 'manage_safety', 'manage_support', 'manage_broadcast', 'manage_disaster',
  ],
  SECURITY: [
    'view_dashboard', 'view_warroom', 'manage_safety', 'manage_staff', 'view_audit',
  ],
  SAFETY: [
    'view_dashboard', 'view_warroom', 'manage_kyc', 'manage_safety', 'manage_support', 'manage_disaster', 'view_audit',
  ],
  FINANCE: [
    'view_dashboard', 'manage_pricing', 'manage_finance', 'view_audit', 'review_payments',
  ],
  REGIONAL_ADMIN: [
    'view_dashboard', 'view_warroom', 'manage_kyc', 'manage_queue', 'manage_directory',
    'manage_support', 'manage_broadcast', 'manage_disaster',
  ],
  WIN_LEADER: [
    'view_dashboard', 'manage_queue', 'manage_kyc',
  ],
  MARKETING: [
    'view_dashboard', 'manage_pricing', 'manage_finance', 'manage_directory', 'manage_broadcast',
  ],
  SUPPORT: [
    'view_dashboard', 'view_warroom', 'manage_directory', 'manage_safety', 'manage_support',
  ],
  AUDITOR: [
    'view_dashboard', 'view_audit',
  ],
};

const KNOWN_ROLES = new Set(Object.keys(ROLE_PERMISSIONS));

export const useAdminStore = create<AdminState>((set, get) => ({
  sidebarCollapsed: false,
  mobileSidebarOpen: false,
  activeSection: 'dashboard',
  currentRole: 'AUDITOR',
  permissions: ROLE_PERMISSIONS['AUDITOR'],
  adminUser: null,
  sessionChecked: false,
  slipsWaiting: null,

  toggleSidebar: () => set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),
  setMobileSidebarOpen: (mobileSidebarOpen) => set({ mobileSidebarOpen }),
  setActiveSection: (section) => set({ activeSection: section, mobileSidebarOpen: false }),

  setRole: (role) => {
    const r = String(role || '');
    const mapped = (r === 'SUPER' || r === 'SUPERADMIN' ? 'SUPER_ADMIN' : r) as AdminRole;
    const safe = (KNOWN_ROLES.has(mapped) ? mapped : 'AUDITOR') as AdminRole;
    set({ currentRole: safe, permissions: ROLE_PERMISSIONS[safe] });
  },

  setAdminUser: (adminUser) => set({ adminUser }),
  setSessionChecked: (sessionChecked) => set({ sessionChecked }),
  setSlipsWaiting: (slipsWaiting) => set({ slipsWaiting }),

  hasPermission: (action) => {
    const { permissions } = get();
    return permissions.includes(action);
  },
}));
