'use client';

import React, { useEffect } from 'react';
import LoginView from '@/features/auth/LoginView';
import { useAdminStore } from '@/stores/adminStore';
import { adminFetch } from '@/lib/adminApi';

interface AdminAuthGateProps {
  children: React.ReactNode;
}

/**
 * Enforces mandatory Password + TOTP MFA authentication on every Admin route.
 * Restores active HttpOnly session cookies via GET /api/v1/admin/auth/me on mount.
 */
export default function AdminAuthGate({ children }: AdminAuthGateProps) {
  const { adminUser, sessionChecked, setAdminUser, setRole, setSessionChecked } = useAdminStore();

  useEffect(() => {
    if (sessionChecked) return;
    let active = true;
    adminFetch<{ id: string; username: string; role: string }>('/api/v1/admin/auth/me')
      .then((me) => {
        if (!active) return;
        if (me?.id) {
          setAdminUser({ id: me.id, username: me.username, role: me.role });
          setRole(me.role as any);
        }
      })
      .catch(() => {
        if (!active) return;
        setAdminUser(null);
      })
      .finally(() => {
        if (active) setSessionChecked(true);
      });
    return () => {
      active = false;
    };
  }, [sessionChecked, setAdminUser, setRole, setSessionChecked]);

  if (!sessionChecked && !adminUser) {
    return (
      <div className="min-h-[100dvh] w-full bg-slate-950 flex flex-col items-center justify-center gap-4 px-4 text-slate-400 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
        <div className="w-12 h-12 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center animate-pulse p-2">
          <img src="/logo-gozipp-symbol-transparent.png" alt="GOZIPP" className="w-full h-full object-contain" />
        </div>
        <div className="text-xs font-semibold tracking-wider text-center">กำลังตรวจสอบสิทธิ์ผู้ดูแลระบบ...</div>
      </div>
    );
  }

  if (!adminUser) {
    return (
      <div className="min-h-[100dvh] w-full bg-slate-950">
        <LoginView />
      </div>
    );
  }

  return <>{children}</>;
}
