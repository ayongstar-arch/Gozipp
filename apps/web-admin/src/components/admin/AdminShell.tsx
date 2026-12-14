'use client';

import React from 'react';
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
import { useAdminStore } from '@/stores/adminStore';

export default function AdminShell() {
  const { activeSection } = useAdminStore();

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
    <div className="flex h-screen bg-slate-950 overflow-hidden">
      <Sidebar />
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        <AdminHeader />
        <main className="flex-1 overflow-y-auto admin-scrollbar">
          {renderContent()}
        </main>
      </div>
    </div>
  );
}
