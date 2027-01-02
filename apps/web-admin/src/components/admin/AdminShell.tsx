'use client';

import React, { useEffect } from 'react';
import {
  LayoutDashboard,
  Radio,
  UserCheck,
  ShieldAlert,
  Shield,
  ReceiptText,
  Menu,
} from 'lucide-react';
import Sidebar from './Sidebar';
import AdminHeader from './AdminHeader';
import OperationsDashboard from './OperationsDashboard';
import LiveWarRoom from './LiveWarRoom';
import ServiceZonesManager from './ServiceZonesManager';
import DualMobilityKycVault from './DualMobilityKycVault';
import TaxiCommandCenter from './TaxiCommandCenter';
import DltPricingEngine from './DltPricingEngine';
import QueueStationsManager from './QueueStationsManager';
import DirectoryInvitesPanel from './DirectoryInvitesPanel';
import TrustSafetyCenter from './TrustSafetyCenter';
import FinancePromotionsPanel from './FinancePromotionsPanel';
import BroadcastCenterPanel from './BroadcastCenterPanel';
import SupportDisputeCenter from './SupportDisputeCenter';
import StaffManagementPanel from './StaffManagementPanel';
import AuditLogViewer from './AuditLogViewer';
import DisasterCenter from './DisasterCenter';
import SlipReviewCenter from './SlipReviewCenter';
import type { SlipSummary } from './slipReview';
import { adminFetch } from '@/lib/adminApi';
import { useAdminStore, type AdminSection } from '@/stores/adminStore';

const MOBILE_QUICK_TABS: Array<{
  id: AdminSection;
  label: string;
  perm: string;
  icon: React.ElementType;
}> = [
  { id: 'dashboard', label: 'ภาพรวม', perm: 'view_dashboard', icon: LayoutDashboard },
  { id: 'warroom', label: 'แผนที่', perm: 'view_warroom', icon: Radio },
  { id: 'kyc', label: 'อนุมัติรถ', perm: 'manage_kyc', icon: UserCheck },
  { id: 'safety', label: 'ศูนย์ SOS', perm: 'manage_safety', icon: ShieldAlert },
  { id: 'payments', label: 'ตรวจสลิป', perm: 'review_payments', icon: ReceiptText },
  { id: 'audit', label: 'Audit', perm: 'view_audit', icon: Shield },
];

export default function AdminShell() {
  const { activeSection, setActiveSection, setMobileSidebarOpen, hasPermission, slipsWaiting, setSlipsWaiting } = useAdminStore();
  const reviewsPayments = hasPermission('review_payments');

  // Keeps the count in the menu fresh on every page; the review page refreshes it itself.
  useEffect(() => {
    if (!reviewsPayments || activeSection === 'payments') return;
    const check = () => {
      if (document.hidden) return;
      adminFetch<SlipSummary>('/api/v1/admin/bank-transfer/summary').then((s) => setSlipsWaiting(s.waiting)).catch(() => undefined);
    };
    check();
    const timer = setInterval(check, 60000);
    return () => clearInterval(timer);
  }, [reviewsPayments, activeSection, setSlipsWaiting]);

  const quickTabs = MOBILE_QUICK_TABS.filter((tab) => hasPermission(tab.perm)).slice(0, 5);

  const renderContent = () => {
    switch (activeSection) {
      case 'dashboard':
        return <OperationsDashboard />;
      case 'warroom':
        return <LiveWarRoom />;
      case 'zones':
        return <ServiceZonesManager />;
      case 'kyc':
        return <DualMobilityKycVault />;
      case 'taxi':
        return <TaxiCommandCenter />;
      case 'pricing':
        return <DltPricingEngine />;
      case 'queue':
        return <QueueStationsManager />;
      case 'directory':
        return <DirectoryInvitesPanel />;
      case 'safety':
        return <TrustSafetyCenter />;
      case 'finance':
        return <FinancePromotionsPanel />;
      case 'payments':
        return <SlipReviewCenter />;
      case 'broadcast':
        return <BroadcastCenterPanel />;
      case 'disaster':
        return <DisasterCenter />;
      case 'support':
        return <SupportDisputeCenter />;
      case 'staff':
        return <StaffManagementPanel />;
      case 'audit':
        return <AuditLogViewer />;
      default:
        return <OperationsDashboard />;
    }
  };

  return (
    <div className="flex h-screen h-[100dvh] bg-slate-950 overflow-hidden">
      <Sidebar />
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        <AdminHeader />
        <main className="flex-1 overflow-y-auto admin-scrollbar">
          {renderContent()}
        </main>
        <nav
          aria-label="เมนูด่วนบนมือถือ"
          className="lg:hidden shrink-0 border-t border-white/10 bg-slate-950/95 backdrop-blur-md px-1.5 pt-1 pb-[max(0.4rem,env(safe-area-inset-bottom))]"
        >
          <div className="grid grid-flow-col auto-cols-fr gap-1">
            {quickTabs.map((tab) => {
              const IconComp = tab.icon;
              const isActive = activeSection === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveSection(tab.id)}
                  className={`min-h-[48px] flex flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 text-[10px] font-semibold transition-colors ${
                    isActive
                      ? 'bg-emerald-500/15 text-emerald-400'
                      : 'text-slate-400 hover:text-white active:bg-white/5'
                  }`}
                >
                  <span className="relative">
                    <IconComp className="w-4 h-4 shrink-0" />
                    {tab.id === 'payments' && !!slipsWaiting && <span className="absolute -right-3 -top-1.5 rounded-full bg-amber-400 px-1.5 text-[10px] font-bold text-slate-950">{slipsWaiting}</span>}
                  </span>
                  <span className="truncate max-w-full">{tab.label}</span>
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => setMobileSidebarOpen(true)}
              className="min-h-[48px] flex flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 text-[10px] font-semibold text-slate-400 hover:text-white active:bg-white/5 transition-colors"
            >
              <Menu className="w-4 h-4 shrink-0" />
              <span>เมนู</span>
            </button>
          </div>
        </nav>
      </div>
    </div>
  );
}
