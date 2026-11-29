'use client';

import React from 'react';
import AdminAuthGate from '@/components/admin/AdminAuthGate';
import AdminShell from '@/components/admin/AdminShell';

export default function AdminPage() {
  return (
    <AdminAuthGate>
      <AdminShell />
    </AdminAuthGate>
  );
}
