'use client';

import React, { useEffect, useState, useCallback } from 'react';
import { UserCog, Plus, ShieldCheck, KeyRound, Lock, Unlock, CheckCircle2, RefreshCw } from 'lucide-react';
import { adminFetch } from '@/lib/adminApi';

interface StaffAccount {
  id: string;
  username: string;
  displayName: string;
  role: string;
  mfaEnabled: boolean;
  isActive: boolean;
  failedAttempts: number;
  lastLoginAt?: string;
  assignedProvinces: string[];
  assignedStationIds: string[];
}

const ALL_ROLES = [
  { value: 'SUPER_ADMIN', label: 'SUPER_ADMIN (สิทธิ์สูงสุดทั้งระบบ)' },
  { value: 'OPERATIONS', label: 'OPERATIONS (ฝ่ายปฏิบัติการสด & จ่ายงาน)' },
  { value: 'FINANCE', label: 'FINANCE (ฝ่ายบัญชี การเงิน & วันใช้งาน)' },
  { value: 'SAFETY', label: 'SAFETY (ฝ่ายความปลอดภัย SOS & ตรวจรถ ขบ.)' },
  { value: 'SUPPORT', label: 'SUPPORT (ศูนย์ช่วยเหลือลูกค้า & ข้อพิพาท)' },
  { value: 'MARKETING', label: 'MARKETING (แคมเปญ คูปอง & ประกาศข่าวสาร)' },
  { value: 'REGIONAL_ADMIN', label: 'REGIONAL_ADMIN (ผู้ดูแลระดับจังหวัด)' },
  { value: 'WIN_LEADER', label: 'WIN_LEADER (หัวหน้าวินประจำจุด)' },
  { value: 'SECURITY', label: 'SECURITY (ผู้ดูแลความมั่นคงไซเบอร์)' },
  { value: 'AUDITOR', label: 'AUDITOR (ผู้ตรวจสอบภายใน Read-Only)' },
];

export default function StaffManagementPanel() {
  const [staff, setStaff] = useState<StaffAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [form, setForm] = useState({
    username: '',
    displayName: '',
    password: '',
    role: 'OPERATIONS',
    provincesCsv: '',
    stationsCsv: '',
  });

  const notify = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 4000);
  };

  const loadStaff = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await adminFetch<{ staff: StaffAccount[] }>('/api/v1/admin/staff');
      setStaff(Array.isArray(res?.staff) ? res.staff : []);
    } catch (e: any) {
      setError(e?.message || 'ไม่สามารถโหลดรายชื่อบัญชีพนักงาน Admin ได้');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadStaff();
  }, [loadStaff]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const assignedProvinces = form.provincesCsv
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const assignedStationIds = form.stationsCsv
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);

      const res = await adminFetch<{ message?: string }>('/api/v1/admin/staff', {
        method: 'POST',
        body: JSON.stringify({
          username: form.username,
          displayName: form.displayName,
          password: form.password,
          role: form.role,
          assignedProvinces,
          assignedStationIds,
        }),
      });
      notify(res?.message || 'สร้างบัญชีพนักงานสำเร็จ');
      setForm({ username: '', displayName: '', password: '', role: 'OPERATIONS', provincesCsv: '', stationsCsv: '' });
      loadStaff();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleToggleActive = async (s: StaffAccount) => {
    try {
      await adminFetch(`/api/v1/admin/staff/${encodeURIComponent(s.id)}`, {
        method: 'POST',
        body: JSON.stringify({ isActive: !s.isActive }),
      });
      notify(`${!s.isActive ? 'เปิดใช้งาน' : 'ระงับ'}บัญชี ${s.username} สำเร็จ`);
      loadStaff();
    } catch (e: any) {
      setError(e.message);
    }
  };

  const handleChangeRole = async (s: StaffAccount, nextRole: string) => {
    try {
      await adminFetch(`/api/v1/admin/staff/${encodeURIComponent(s.id)}`, {
        method: 'POST',
        body: JSON.stringify({ role: nextRole }),
      });
      notify(`เปลี่ยนบทบาท ${s.username} เป็น ${nextRole} สำเร็จ`);
      loadStaff();
    } catch (e: any) {
      setError(e.message);
    }
  };

  const handleResetMfa = async (s: StaffAccount) => {
    if (!window.confirm(`ยืนยันรีเซ็ต 2FA (TOTP) และปลดล็อกบัญชีของ "${s.username}"?`)) return;
    try {
      const res = await adminFetch<{ message?: string }>(`/api/v1/admin/staff/${encodeURIComponent(s.id)}/reset-mfa`, {
        method: 'POST',
      });
      notify(res?.message || 'รีเซ็ต 2FA สำเร็จ');
      loadStaff();
    } catch (e: any) {
      setError(e.message);
    }
  };

  return (
    <div className="p-6 space-y-6">
      {error && <div className="p-3.5 rounded-2xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs font-bold">⚠️ {error}</div>}
      {toast && (
        <div className="p-3.5 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-bold flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4" /> {toast}
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        <form onSubmit={handleCreate} className="admin-glass rounded-3xl p-6 space-y-3.5 text-xs">
          <h3 className="text-base font-black text-white flex items-center gap-2">
            <Plus className="w-5 h-5 text-emerald-400" />
            เพิ่มบัญชีพนักงาน Admin & กำหนดขอบเขตพื้นที่
          </h3>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="text-slate-400 font-bold block mb-1">Username (เข้าสู่ระบบ)</label>
              <input
                required
                minLength={3}
                placeholder="เช่น ops_paknam"
                value={form.username}
                onChange={(e) => setForm({ ...form, username: e.target.value.toLowerCase() })}
                className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white font-mono"
              />
            </div>
            <div>
              <label className="text-slate-400 font-bold block mb-1">ชื่อ-นามสกุล / แผนก</label>
              <input
                placeholder="เช่น คุณสมศักดิ์ (Ops สมุทรปราการ)"
                value={form.displayName}
                onChange={(e) => setForm({ ...form, displayName: e.target.value })}
                className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white"
              />
            </div>
          </div>

          <div>
            <label className="text-slate-400 font-bold block mb-1">รหัสผ่านเริ่มต้น (อย่างน้อย 12 ตัวอักษร • Argon2id)</label>
            <input
              required
              type="password"
              minLength={12}
              placeholder="อย่างน้อย 12 ตัวอักษร"
              value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })}
              className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white font-mono"
            />
          </div>

          <div>
            <label className="text-slate-400 font-bold block mb-1">บทบาทหน้าที่ (RBAC Role)</label>
            <select
              value={form.role}
              onChange={(e) => setForm({ ...form, role: e.target.value })}
              className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-emerald-300 font-bold"
            >
              {ALL_ROLES.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
          </div>

          {form.role === 'REGIONAL_ADMIN' && (
            <div>
              <label className="text-amber-300 font-bold block mb-1">จำกัดเฉพาะจังหวัด (คั่นด้วยเครื่องหมายจุลภาค ,)</label>
              <input
                placeholder="เช่น สมุทรปราการ, ชลบุรี"
                value={form.provincesCsv}
                onChange={(e) => setForm({ ...form, provincesCsv: e.target.value })}
                className="w-full bg-slate-950 border border-amber-400/30 rounded-xl px-3 py-2 text-white"
              />
            </div>
          )}

          {form.role === 'WIN_LEADER' && (
            <div>
              <label className="text-sky-300 font-bold block mb-1">จำกัดเฉพาะรหัสสถานีวิน (คั่นด้วย ,)</label>
              <input
                placeholder="เช่น WIN-SAMUTPRAKAN-01"
                value={form.stationsCsv}
                onChange={(e) => setForm({ ...form, stationsCsv: e.target.value })}
                className="w-full bg-slate-950 border border-sky-400/30 rounded-xl px-3 py-2 text-white font-mono"
              />
            </div>
          )}

          <button type="submit" className="w-full py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black">
            สร้างบัญชีพนักงาน (บังคับ 2FA อัตโนมัติ)
          </button>
        </form>

        <div className="xl:col-span-2 admin-glass rounded-3xl p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-black text-white flex items-center gap-2">
              <UserCog className="w-5 h-5 text-emerald-400" />
              รายชื่อบัญชีพนักงาน Admin ทั้งหมด ({staff.length} บัญชี)
            </h3>
            <button onClick={loadStaff} className="p-2 rounded-xl bg-white/5 text-white">
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>

          <div className="space-y-3">
            {staff.map((s) => (
              <div
                key={s.id}
                className="p-4 rounded-2xl bg-slate-950/80 border border-white/5 flex flex-wrap items-center justify-between gap-3 text-xs"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono font-black text-white text-sm">{s.username}</span>
                    <span className="text-slate-400">({s.displayName})</span>
                    {s.mfaEnabled ? (
                      <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-400 text-[10px] font-black inline-flex items-center gap-1">
                        <ShieldCheck className="w-3 h-3" /> 2FA ผูกแล้ว
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 rounded bg-amber-400/15 text-amber-300 text-[10px] font-bold">
                        รอผูก 2FA ครั้งแรก
                      </span>
                    )}
                    {!s.isActive && (
                      <span className="px-2 py-0.5 rounded bg-red-500/20 text-red-300 text-[10px] font-black">ระงับบัญชี</span>
                    )}
                  </div>

                  {(s.assignedProvinces.length > 0 || s.assignedStationIds.length > 0) && (
                    <div className="text-[11px] text-amber-300">
                      ขอบเขตรับผิดชอบ:{' '}
                      {s.assignedProvinces.length > 0 ? `จังหวัด [${s.assignedProvinces.join(', ')}] ` : ''}
                      {s.assignedStationIds.length > 0 ? `สถานีวิน [${s.assignedStationIds.join(', ')}]` : ''}
                    </div>
                  )}

                  <div className="text-[10px] text-slate-500">
                    เข้าสู่ระบบล่าสุด: {s.lastLoginAt ? new Date(s.lastLoginAt).toLocaleString('th-TH') : 'ยังไม่เคยเข้าสู่ระบบ'}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={s.role}
                    onChange={(e) => handleChangeRole(s, e.target.value)}
                    className="bg-slate-900 border border-white/10 rounded-xl px-2.5 py-1.5 text-[11px] font-bold text-emerald-300"
                  >
                    {ALL_ROLES.map((r) => (
                      <option key={r.value} value={r.value}>
                        {r.value}
                      </option>
                    ))}
                  </select>

                  <button
                    onClick={() => handleResetMfa(s)}
                    className="px-2.5 py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 font-bold text-[11px] flex items-center gap-1"
                    title="ปลดล็อกและรีเซ็ต 2FA"
                  >
                    <KeyRound className="w-3.5 h-3.5" /> รีเซ็ต 2FA
                  </button>

                  <button
                    onClick={() => handleToggleActive(s)}
                    className={`px-2.5 py-1.5 rounded-xl font-bold text-[11px] flex items-center gap-1 ${
                      s.isActive ? 'bg-red-500/15 text-red-300' : 'bg-emerald-500/20 text-emerald-300'
                    }`}
                  >
                    {s.isActive ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                    {s.isActive ? 'ระงับ' : 'เปิดใช้'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
