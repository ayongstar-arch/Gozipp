'use client';

import React from 'react';
import { ChevronRight, LogOut, Menu, ShieldCheck } from 'lucide-react';
import { useAdminStore, type AdminSection } from '@/stores/adminStore';
import { useAdminAuth } from '@/hooks/useAdminAuth';

const SECTION_META: Record<AdminSection, { title: string; breadcrumb: string[] }> = {
  dashboard: { title: 'ภาพรวมปฏิบัติการระบบ (Operations Dashboard)', breadcrumb: ['GOZIPP Control', 'Operations'] },
  warroom: { title: 'ศูนย์บัญชาการแผนที่สด & H3 Heatmap (Live War Room)', breadcrumb: ['GOZIPP Control', 'Operations', 'War Room'] },
  zones: { title: 'พื้นที่ให้บริการ & โซนนำร่อง (Geo-Fenced Pilot Rollout)', breadcrumb: ['GOZIPP Control', 'Operations', 'Service Zones'] },
  queue: { title: 'ตรวจสอบคิววิน & จุดตั้งวิน Geofence', breadcrumb: ['GOZIPP Control', 'Operations', 'Queues & Stations'] },
  kyc: { title: 'อนุมัติคนขับ & รถแท็กซี่ DLT (PDPA Private Vault)', breadcrumb: ['GOZIPP Control', 'Fleet & KYC'] },
  directory: { title: 'ทำเนียบคนขับ ผู้โดยสาร & รหัสเชิญ', breadcrumb: ['GOZIPP Control', 'Fleet & KYC', 'Directory'] },
  taxi: { title: 'ศูนย์ควบคุม GOZIPP TAXI & Dispatch Telemetry', breadcrumb: ['GOZIPP Control', 'Taxi Engine'] },
  pricing: { title: 'มิเตอร์แท็กซี่ตามกฎหมาย DLT & นโยบายค่าบริการ', breadcrumb: ['GOZIPP Control', 'Taxi Engine', 'DLT Meter & Pricing'] },
  safety: { title: 'ศูนย์ความปลอดภัย SOS, Fraud & PIN Recovery', breadcrumb: ['GOZIPP Control', 'Governance', 'Trust & Safety'] },
  finance: { title: 'บัญชีแยกประเภท (GP 0%) & โปรโมชัน', breadcrumb: ['GOZIPP Control', 'Governance', 'Finance'] },
  audit: { title: 'บันทึกตรวจสอบความปลอดภัย (Audit Trail)', breadcrumb: ['GOZIPP Control', 'Governance', 'Audit Logs'] },
};

export default function AdminHeader() {
  const { activeSection, adminUser, currentRole, setMobileSidebarOpen } = useAdminStore();
  const { logout } = useAdminAuth();
  const meta = SECTION_META[activeSection] || SECTION_META.dashboard;
  const initials = (adminUser?.username || 'AD').slice(0, 2).toUpperCase();

  return (
    <header className="sticky top-0 z-20 bg-slate-950/85 backdrop-blur-xl border-b border-white/5">
      <div className="flex items-center justify-between px-4 sm:px-6 py-3 gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <button
            onClick={() => setMobileSidebarOpen(true)}
            className="lg:hidden p-2 rounded-xl bg-white/5 hover:bg-white/10 text-slate-300"
            aria-label="เปิดเมนู"
          >
            <Menu className="w-5 h-5" />
          </button>

          <div className="min-w-0">
            <div className="flex items-center gap-1 mb-0.5">
              {meta.breadcrumb.map((crumb, i) => (
                <React.Fragment key={crumb}>
                  {i > 0 && <ChevronRight className="w-3 h-3 text-slate-700 flex-shrink-0" />}
                  <span
                    className={`text-[10px] font-bold uppercase tracking-wider flex-shrink-0 ${
                      i === meta.breadcrumb.length - 1 ? 'text-emerald-400' : 'text-slate-600'
                    }`}
                  >
                    {crumb}
                  </span>
                </React.Fragment>
              ))}
            </div>
            <h1 className="text-sm sm:text-lg font-black text-white tracking-tight truncate">
              {meta.title}
            </h1>
          </div>
        </div>

        <div className="flex items-center gap-3 flex-shrink-0">
          <span className="hidden md:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-[10px] font-black text-emerald-400">
            <ShieldCheck className="w-3.5 h-3.5" /> MFA Verified
          </span>

          <div className="flex items-center gap-2.5 pl-2">
            <div className="hidden sm:block text-right">
              <div className="text-xs font-bold text-white leading-tight">{adminUser?.username || 'Admin'}</div>
              <div className="text-[10px] text-emerald-400 font-bold leading-tight">{currentRole}</div>
            </div>
            <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-emerald-400 to-teal-600 flex items-center justify-center text-[10px] font-black text-slate-950 ring-2 ring-emerald-400/20">
              {initials}
            </div>
          </div>

          <button
            onClick={logout}
            className="px-3 py-2 rounded-xl bg-red-500/10 hover:bg-red-500/20 border border-red-500/20 text-red-300 text-xs font-bold flex items-center gap-1.5 transition-colors"
            title="ออกจากระบบอย่างปลอดภัย"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">ออก</span>
          </button>
        </div>
      </div>
    </header>
  );
}
