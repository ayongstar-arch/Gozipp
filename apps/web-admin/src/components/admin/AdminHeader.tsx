'use client';

import React, { useEffect, useRef, useState } from 'react';
import { AlertOctagon, ChevronRight, LogOut, Menu, Radio, ShieldCheck } from 'lucide-react';
import { io } from 'socket.io-client';
import { useAdminStore, type AdminSection } from '@/stores/adminStore';
import { useAdminAuth } from '@/hooks/useAdminAuth';
import { adminFetch } from '@/lib/adminApi';

const SECTION_META: Record<AdminSection, { title: string; breadcrumb: string[] }> = {
  dashboard: { title: 'ภาพรวมปฏิบัติการระบบ (Operations Dashboard)', breadcrumb: ['GOZIPP Control', 'Operations'] },
  warroom: { title: 'แผนที่จุดวิน พิกัดรถ & H3 Heatmap (ตรวจสอบตามต้องการ)', breadcrumb: ['GOZIPP Control', 'Operations', 'Map Overview'] },
  zones: { title: 'พื้นที่ให้บริการ & โซนนำร่อง (Geo-Fenced Pilot Rollout)', breadcrumb: ['GOZIPP Control', 'Operations', 'Service Zones'] },
  queue: { title: 'ตรวจสอบคิววิน & จุดตั้งวิน Geofence', breadcrumb: ['GOZIPP Control', 'Operations', 'Queues & Stations'] },
  kyc: { title: 'อนุมัติคนขับ & รถแท็กซี่ DLT (PDPA Private Vault)', breadcrumb: ['GOZIPP Control', 'Fleet & KYC'] },
  directory: { title: 'ทำเนียบคนขับ ผู้โดยสาร & รหัสเชิญ', breadcrumb: ['GOZIPP Control', 'Fleet & KYC', 'Directory'] },
  taxi: { title: 'ศูนย์ควบคุม GOZIPP TAXI & Dispatch Telemetry', breadcrumb: ['GOZIPP Control', 'Taxi Engine'] },
  pricing: { title: 'มิเตอร์แท็กซี่ตามกฎหมาย DLT & นโยบายค่าบริการ (GP 0%)', breadcrumb: ['GOZIPP Control', 'Taxi Engine', 'DLT Meter & Pricing'] },
  safety: { title: 'ศูนย์ความปลอดภัย SOS, Fraud & PIN Recovery', breadcrumb: ['GOZIPP Control', 'Governance', 'Trust & Safety'] },
  finance: { title: 'ศูนย์การเงิน บัญชี GP 0% & แพ็กเกจ GOZIPP Pass', breadcrumb: ['GOZIPP Control', 'Governance', 'Finance & Pass'] },
  payments: { title: 'ตรวจสลิป & อนุมัติแพ็กเกจ', breadcrumb: ['GOZIPP Control', 'Governance', 'Slip Review'] },
  support: { title: 'ศูนย์บริการลูกค้า ข้อพิพาท & ตรวจสอบย้อนรอยทริป (CS Helpdesk)', breadcrumb: ['GOZIPP Control', 'Governance', 'CS Helpdesk'] },
  broadcast: { title: 'ศูนย์ส่งประกาศข่าวสาร & แจ้งเตือนรายพื้นที่ (Broadcast CMS)', breadcrumb: ['GOZIPP Control', 'Operations', 'Broadcast CMS'] },
  disaster: { title: 'ศูนย์ภัยพิบัติ & ช่วยเหลือ (Disaster Response DAR)', breadcrumb: ['GOZIPP Control', 'Operations', 'Disaster Center'] },
  staff: { title: 'จัดการบัญชีพนักงาน Admin, บทบาท RBAC & ขอบเขตจังหวัด', breadcrumb: ['GOZIPP Control', 'Governance', 'Staff & RBAC'] },
  audit: { title: 'บันทึกตรวจสอบความปลอดภัย (Audit Trail)', breadcrumb: ['GOZIPP Control', 'Governance', 'Audit Logs'] },
};

function playEmergencySiren() {
  try {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(660, ctx.currentTime);
    osc.frequency.linearRampToValueAtTime(980, ctx.currentTime + 0.22);
    osc.frequency.linearRampToValueAtTime(660, ctx.currentTime + 0.44);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.5);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.5);
  } catch {}
}

export default function AdminHeader() {
  const { activeSection, adminUser, currentRole, setMobileSidebarOpen, setActiveSection } = useAdminStore();
  const { logout } = useAdminAuth();
  const meta = SECTION_META[activeSection] || SECTION_META.dashboard;
  const initials = (adminUser?.username || 'AD').slice(0, 2).toUpperCase();

  const [wsConnected, setWsConnected] = useState(false);
  const [activeSosCount, setActiveSosCount] = useState(0);
  const [latestSosText, setLatestSosText] = useState<string | null>(null);
  const prevSosCountRef = useRef(0);

  useEffect(() => {
    let mounted = true;
    const checkActiveSos = async () => {
      try {
        const events = await adminFetch<any[]>('/api/v1/admin/sos?status=ACTIVE');
        if (!mounted || !Array.isArray(events)) return;
        setActiveSosCount(events.length);
        if (events.length > prevSosCountRef.current && events[0]) {
          playEmergencySiren();
          setLatestSosText(
            `เหตุฉุกเฉิน SOS จาก ${events[0].user_type || 'ผู้ใช้'} #${String(events[0].user_id || '').slice(0, 8)}`,
          );
        } else if (events.length === 0) {
          setLatestSosText(null);
        }
        prevSosCountRef.current = events.length;
      } catch {}
    };

    void checkActiveSos();
    const pollId = setInterval(checkActiveSos, 15000);

    const wsUrl = process.env.NEXT_PUBLIC_SOCKET_URL || process.env.NEXT_PUBLIC_API_URL || '';
    const socket = io(wsUrl || undefined, {
      withCredentials: true,
      transports: ['websocket', 'polling'],
      reconnectionAttempts: 5,
    });

    socket.on('connect', () => {
      if (mounted) setWsConnected(true);
    });
    socket.on('disconnect', () => {
      if (mounted) setWsConnected(false);
    });
    socket.on('ADMIN_SOS_ALERT', (payload: any) => {
      if (!mounted) return;
      playEmergencySiren();
      setActiveSosCount((c) => c + 1);
      setLatestSosText(
        `SOS ด่วน! ${payload?.userType || 'USER'} #${String(payload?.userId || '').slice(0, 8)} พิกัด ${Number(payload?.location?.lat || 0).toFixed(4)}, ${Number(payload?.location?.lng || 0).toFixed(4)}`,
      );
      window.dispatchEvent(new CustomEvent('gozipp:admin-realtime', { detail: { type: 'SOS', payload } }));
    });
    socket.on('ADMIN_TRIP_UPDATED', (payload: any) => {
      window.dispatchEvent(new CustomEvent('gozipp:admin-realtime', { detail: { type: 'TRIP', payload } }));
    });

    return () => {
      mounted = false;
      clearInterval(pollId);
      socket.disconnect();
    };
  }, []);

  return (
    <header className="sticky top-0 z-20 bg-slate-950/90 backdrop-blur-xl border-b border-white/10 pt-[env(safe-area-inset-top)]">
      {activeSosCount > 0 && (
        <div className="bg-red-600/95 text-white px-4 sm:px-6 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs font-bold">
          <div className="flex items-start sm:items-center gap-2 min-w-0">
            <AlertOctagon className="w-4 h-4 shrink-0 mt-0.5 sm:mt-0" />
            <span className="leading-snug sm:truncate">
              มีสัญญาณขอความช่วยเหลือฉุกเฉิน (SOS) เปิดค้างอยู่ {activeSosCount} เคส! {latestSosText ? `— ${latestSosText}` : ''}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setActiveSection('safety')}
            className="w-full sm:w-auto text-center px-3 py-1.5 rounded-lg bg-white text-red-700 font-bold shrink-0 hover:bg-red-50 transition-colors"
          >
            เปิดศูนย์ระงับเหตุทันที
          </button>
        </div>
      )}

      <div className="flex items-center justify-between px-3 sm:px-6 py-2.5 sm:py-3 gap-2.5 sm:gap-4">
        <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
          <button
            type="button"
            onClick={() => setMobileSidebarOpen(true)}
            className="lg:hidden w-10 h-10 shrink-0 rounded-xl bg-white/5 hover:bg-white/10 text-slate-200 flex items-center justify-center transition-colors"
            aria-label="เปิดเมนู"
          >
            <Menu className="w-5 h-5" />
          </button>

          <div className="min-w-0">
            <div className="flex items-center gap-1 mb-0.5">
              {meta.breadcrumb.map((crumb, i) => {
                const isLast = i === meta.breadcrumb.length - 1;
                return (
                  <React.Fragment key={crumb}>
                    {i > 0 && <ChevronRight className="hidden sm:inline w-3 h-3 text-slate-600 flex-shrink-0" />}
                    <span
                      className={`text-[10px] font-semibold uppercase tracking-wider flex-shrink-0 ${
                        isLast ? 'text-emerald-400' : 'hidden sm:inline text-slate-500'
                      }`}
                    >
                      {crumb}
                    </span>
                  </React.Fragment>
                );
              })}
            </div>
            <h1 className="text-sm sm:text-base lg:text-lg font-bold text-white tracking-tight truncate">
              {meta.title}
            </h1>
          </div>
        </div>

        <div className="flex items-center gap-2 sm:gap-3 flex-shrink-0">
          <span
            className={`hidden xl:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[10px] font-bold ${
              wsConnected
                ? 'bg-sky-500/10 border-sky-500/25 text-sky-300'
                : 'bg-slate-800/80 border-white/10 text-slate-400'
            }`}
          >
            <Radio className="w-3 h-3" />
            {wsConnected ? 'WS Live' : 'Polling'}
          </span>

          <span className="hidden md:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-[10px] font-bold text-emerald-400">
            <ShieldCheck className="w-3.5 h-3.5" /> MFA Verified
          </span>

          <div className="flex items-center gap-2 sm:gap-2.5 sm:pl-2">
            <div className="hidden sm:block text-right">
              <div className="text-xs font-semibold text-white leading-tight">{adminUser?.username || 'Admin'}</div>
              <div className="text-[10px] text-emerald-400 font-semibold leading-tight">{currentRole}</div>
            </div>
            <div className="hidden sm:flex w-8 h-8 rounded-lg bg-gradient-to-br from-emerald-400 to-teal-600 items-center justify-center text-[10px] font-bold text-slate-950 ring-2 ring-emerald-400/20">
              {initials}
            </div>
          </div>

          <button
            type="button"
            onClick={logout}
            className="min-h-[40px] min-w-[40px] px-2.5 sm:px-3 py-2 rounded-xl bg-red-500/10 hover:bg-red-500/20 border border-red-500/20 text-red-300 text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors"
            title="ออกจากระบบอย่างปลอดภัย"
            aria-label="ออกจากระบบ"
          >
            <LogOut className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
            <span className="hidden sm:inline">ออก</span>
          </button>
        </div>
      </div>
    </header>
  );
}
