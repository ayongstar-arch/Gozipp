'use client';
export const dynamic = 'force-dynamic';

import React, { useEffect } from 'react';
import AdminAuthGate from '@/components/admin/AdminAuthGate';
import AdminShell from '@/components/admin/AdminShell';
import { useAdminStore } from '@/stores/adminStore';

export default function AdminOnboardingPage() {
  const setActiveSection = useAdminStore((s) => s.setActiveSection);

  useEffect(() => {
    setActiveSection('kyc');
  }, [setActiveSection]);

  return (
    <AdminAuthGate>
      <AdminShell />
    </AdminAuthGate>
  );
}
