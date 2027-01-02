'use client';

import React, { useEffect } from 'react';
import {
  LayoutDashboard,
  Radio,
  MapPinned,
  UserCheck,
  Car,
  Scale,
  ListOrdered,
  Users,
  ShieldAlert,
  Wallet,
  Shield,
  LifeBuoy,
  Megaphone,
  UserCog,
  ReceiptText,
  Siren,
  PanelLeftClose,
  PanelLeft,
  X,
} from 'lucide-react';
import { useAdminStore, type AdminSection } from '@/stores/adminStore';

interface NavItem {
  id: AdminSection;
  label: string;
  permission: string;
  icon: React.ElementType;
  badge?: string;
}

interface NavGroup {
  title: string;
  items: NavItem[];
}

const NAV_GROUPS: NavGroup[] = [
  {
    title: 'ศูนย์ปฏิบัติการสด (OPERATIONS)',
    items: [
      { id: 'dashboard', label: 'ภาพรวมระบบ', permission: 'view_dashboard', icon: LayoutDashboard },
      { id: 'warroom', label: 'แผนที่จุดวิน & พิกัดรถ', permission: 'view_warroom', icon: Radio, badge: '0฿' },
      { id: 'zones', label: 'พื้นที่ให้บริการ & โซนนำร่อง', permission: 'view_warroom', icon: MapPinned, badge: 'PILOT' },
      { id: 'queue', label: 'คิววิน & จุดตั้งวิน', permission: 'manage_queue', icon: ListOrdered },
      { id: 'broadcast', label: 'ส่งประกาศข่าวสารสด', permission: 'manage_broadcast', icon: Megaphone },
      { id: 'disaster', label: 'ศูนย์ภัยพิบัติ & ช่วยเหลือ', permission: 'manage_disaster', icon: Siren, badge: 'DAR' },
    ],
  },
  {
    title: 'คนขับ & มาตรฐาน ขบ. (FLEET & KYC)',
    items: [
      { id: 'kyc', label: 'อนุมัติคนขับ & รถ DLT', permission: 'manage_kyc', icon: UserCheck, badge: 'PDPA' },
      { id: 'directory', label: 'ทำเนียบผู้ใช้ & รหัสเชิญ', permission: 'manage_directory', icon: Users },
      { id: 'support', label: 'ศูนย์บริการลูกค้า & ข้อพิพาท', permission: 'manage_support', icon: LifeBuoy },
    ],
  },
  {
    title: 'แท็กซี่ & โครงสร้างราคา (TAXI & DLT)',
    items: [
      { id: 'taxi', label: 'ควบคุม GOZIPP TAXI', permission: 'manage_taxi', icon: Car, badge: 'NEW' },
      { id: 'pricing', label: 'มิเตอร์ DLT & นโยบาย GP 0%', permission: 'manage_pricing', icon: Scale },
    ],
  },
  {
    title: 'ความปลอดภัย & การเงิน (GOVERNANCE)',
    items: [
      { id: 'safety', label: 'ศูนย์ SOS, Fraud & PIN', permission: 'manage_safety', icon: ShieldAlert },
      { id: 'payments', label: 'ตรวจสลิป & อนุมัติแพ็กเกจ', permission: 'review_payments', icon: ReceiptText },
      { id: 'finance', label: 'บัญชี & GOZIPP Pass', permission: 'manage_finance', icon: Wallet },
      { id: 'staff', label: 'จัดการทีมงาน Admin & สิทธิ์', permission: 'manage_staff', icon: UserCog },
      { id: 'audit', label: 'บันทึกตรวจสอบ Audit', permission: 'view_audit', icon: Shield },
    ],
  },
];

export default function Sidebar() {
  const {
    sidebarCollapsed,
    mobileSidebarOpen,
    activeSection,
    currentRole,
    toggleSidebar,
    setMobileSidebarOpen,
    setActiveSection,
    hasPermission,
    slipsWaiting,
  } = useAdminStore();

  useEffect(() => {
    if (!mobileSidebarOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileSidebarOpen(false);
    };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [mobileSidebarOpen, setMobileSidebarOpen]);

  const effectiveCollapsed = sidebarCollapsed && !mobileSidebarOpen;

  const renderNavList = (isCollapsed: boolean) => (
    <nav className="flex-1 overflow-y-auto py-4 admin-scrollbar">
      {NAV_GROUPS.map((group) => {
        const visibleItems = group.items.filter((item) => hasPermission(item.permission));
        if (visibleItems.length === 0) return null;

        return (
          <div key={group.title} className="mb-4">
            {!isCollapsed && (
              <div className="px-5 mb-1.5">
                <span className="text-[10px] font-bold text-slate-500 uppercase tracking-[0.14em]">
                  {group.title}
                </span>
              </div>
            )}

            <div className="space-y-0.5 px-2">
              {visibleItems.map((navItem) => {
                const isActive = activeSection === navItem.id;
                const IconComp = navItem.icon;
                return (
                  <button
                    key={navItem.id}
                    type="button"
                    onClick={() => setActiveSection(navItem.id)}
                    className={`w-full min-h-[44px] lg:min-h-[40px] flex items-center gap-3 rounded-xl transition-colors duration-150 relative ${
                      isCollapsed ? 'justify-center px-0 py-2.5' : 'px-3 py-2.5 lg:py-2'
                    } ${
                      isActive
                        ? 'bg-emerald-500/15 text-emerald-400 font-bold'
                        : 'text-slate-400 hover:text-white hover:bg-white/[0.04]'
                    }`}
                    title={isCollapsed ? navItem.label : undefined}
                  >
                    {isActive && (
                      <div className="absolute left-0 top-2 bottom-2 w-1 rounded-r-full bg-emerald-400" />
                    )}
                    <IconComp className="w-4 h-4 shrink-0" />
                    {isCollapsed && navItem.id === 'payments' && !!slipsWaiting && <span className="absolute right-2 top-2 h-2.5 w-2.5 rounded-full bg-amber-400" aria-label={`รอตรวจ ${slipsWaiting} รายการ`} />}
                    {!isCollapsed && (
                      <div className="flex-1 flex items-center justify-between gap-2 min-w-0">
                        <span className="text-xs truncate">{navItem.label}</span>
                        {navItem.id === 'payments' && !!slipsWaiting && (
                          <span className="shrink-0 rounded-full bg-amber-400 px-2 py-0.5 text-xs font-bold tabular-nums text-slate-950" aria-label={`รอตรวจ ${slipsWaiting} รายการ`}>{slipsWaiting}</span>
                        )}
                        {navItem.badge && (
                          <span
                            className={`text-[9px] font-bold px-1.5 py-0.5 rounded uppercase shrink-0 ${
                              navItem.badge === 'LIVE'
                                ? 'bg-red-500/20 text-red-300'
                                : navItem.badge === 'NEW'
                                ? 'bg-amber-400/20 text-amber-300'
                                : 'bg-emerald-500/20 text-emerald-300'
                            }`}
                          >
                            {navItem.badge}
                          </span>
                        )}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </nav>
  );

  return (
    <>
      {/* Mobile Backdrop */}
      {mobileSidebarOpen && (
        <div
          onClick={() => setMobileSidebarOpen(false)}
          className="fixed inset-0 bg-slate-950/75 backdrop-blur-sm z-40 lg:hidden"
          aria-hidden="true"
        />
      )}

      {/* Desktop Rail + Mobile Slide-Over Drawer */}
      <aside
        className={`w-[280px] max-w-[85vw] ${
          sidebarCollapsed ? 'lg:w-[72px]' : 'lg:w-[264px]'
        } h-screen h-[100dvh] bg-slate-950 border-r border-white/10 flex flex-col flex-shrink-0 overflow-hidden z-50 fixed lg:relative inset-y-0 left-0 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] transition-all duration-200 ${
          mobileSidebarOpen ? 'translate-x-0 shadow-2xl' : '-translate-x-full lg:translate-x-0'
        }`}
      >
        {/* Brand Logo Header */}
        <div className="p-4 flex items-center justify-between gap-2 border-b border-white/10 min-h-[65px]">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-slate-900 border border-emerald-500/30 flex items-center justify-center flex-shrink-0 p-1">
              <img
                src="/logo-gozipp-symbol-transparent.png"
                alt="GOZIPP"
                className="w-full h-full object-contain"
              />
            </div>
            {!effectiveCollapsed && (
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="text-base font-bold text-white tracking-tight">GOZIPP</span>
                  <span className="text-[9px] font-bold bg-emerald-500/15 text-emerald-400 px-1.5 py-0.5 rounded uppercase">
                    OPS
                  </span>
                </div>
                <div className="text-[10px] text-slate-400 font-semibold truncate">Control Center v3.0</div>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => setMobileSidebarOpen(false)}
            className="lg:hidden w-10 h-10 shrink-0 rounded-xl text-slate-400 hover:text-white hover:bg-white/5 flex items-center justify-center transition-colors"
            aria-label="ปิดเมนู"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {renderNavList(effectiveCollapsed)}

        {/* Footer Role & Collapse Toggle */}
        <div className="p-3 border-t border-white/10 flex items-center justify-between gap-2">
          {!effectiveCollapsed && (
            <span className="text-[10px] font-mono font-semibold text-slate-400 px-2 py-1 rounded-lg bg-white/[0.03] truncate">
              ROLE: {currentRole}
            </span>
          )}
          <button
            type="button"
            onClick={toggleSidebar}
            className="hidden lg:flex w-8 h-8 rounded-lg bg-white/[0.03] hover:bg-white/[0.08] items-center justify-center text-slate-400 hover:text-white mx-auto transition-colors"
            title={sidebarCollapsed ? 'ขยายแถบเมนู' : 'ย่อแถบเมนู'}
            aria-label={sidebarCollapsed ? 'ขยายแถบเมนู' : 'ย่อแถบเมนู'}
          >
            {sidebarCollapsed ? <PanelLeft className="w-4 h-4" /> : <PanelLeftClose className="w-4 h-4" />}
          </button>
        </div>
      </aside>
    </>
  );
}
