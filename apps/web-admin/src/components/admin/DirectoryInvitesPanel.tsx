'use client';

import React, { useEffect, useState, useCallback } from 'react';
import {
  Users,
  UserCheck,
  Key,
  Search,
  Coins,
  Ban,
  CheckCircle2,
  RefreshCw,
  Plus,
} from 'lucide-react';
import { adminFetch } from '@/lib/adminApi';

interface AllDriver {
  id: string;
  name: string;
  phone: string;
  plate: string;
  stationId?: string;
  approvalStatus: string;
  currentStatus: string;
  rating: number;
  totalTrips: number;
  totalEarnings: number;
}

interface PassengerItem {
  id: string;
  name: string;
  phone: string;
  pointsBalance: number;
  totalRides: number;
  communityPoints: number;
  createdAt?: string;
}

interface InviteCode {
  code: string;
  winId: string;
  type: string;
  maxUses: number;
  usedCount: number;
  expiresAt: string;
  note?: string;
  isActive: boolean;
}

export default function DirectoryInvitesPanel() {
  const [subTab, setSubTab] = useState<'DRIVERS' | 'PASSENGERS' | 'INVITES'>('DRIVERS');
  const [drivers, setDrivers] = useState<AllDriver[]>([]);
  const [passengers, setPassengers] = useState<PassengerItem[]>([]);
  const [invites, setInvites] = useState<InviteCode[]>([]);
  const [search, setSearch] = useState('');
  const [driverStatus, setDriverStatus] = useState('ALL');
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // New Invite Code Form
  const [newCode, setNewCode] = useState({ code: '', winId: 'WIN-CENTRAL-01', maxUses: 50, note: '' });

  const notify = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 4000);
  };

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (subTab === 'DRIVERS') {
        const q = new URLSearchParams({ limit: '50' });
        if (search.trim()) q.set('search', search.trim());
        if (driverStatus !== 'ALL') q.set('status', driverStatus);
        const res = await adminFetch<{ drivers: AllDriver[] }>(`/api/v1/admin/drivers?${q.toString()}`);
        setDrivers(Array.isArray(res?.drivers) ? res.drivers : []);
      } else if (subTab === 'PASSENGERS') {
        const q = new URLSearchParams({ limit: '50' });
        if (search.trim()) q.set('search', search.trim());
        const res = await adminFetch<{ passengers: PassengerItem[] }>(`/api/v1/admin/passengers?${q.toString()}`);
        setPassengers(Array.isArray(res?.passengers) ? res.passengers : []);
      } else {
        const res = await adminFetch<InviteCode[]>('/api/v1/admin/invite-codes');
        setInvites(Array.isArray(res) ? res : []);
      }
    } catch (e: any) {
      setError(e?.message || 'โหลดข้อมูลไม่สำเร็จ');
    } finally {
      setLoading(false);
    }
  }, [subTab, search, driverStatus]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleToggleDriverStatus = async (d: AllDriver) => {
    const nextStatus = d.currentStatus === 'SUSPENDED' ? 'OFFLINE' : 'SUSPENDED';
    if (!window.confirm(`ยืนยันเปลี่ยนสถานะคนขับ "${d.name}" เป็น ${nextStatus}?`)) return;
    try {
      await adminFetch('/api/v1/admin/drivers/status', {
        method: 'POST',
        body: JSON.stringify({ driverId: d.id, status: nextStatus }),
      });
      notify(`เปลี่ยนสถานะ ${d.name} เป็น ${nextStatus} สำเร็จ`);
      loadData();
    } catch (e: any) {
      setError(e.message);
    }
  };

  const handleAdjustPoints = async (p: PassengerItem) => {
    const deltaStr = window.prompt(`ปรับแต้มผู้โดยสาร "${p.name}" (ใส่ตัวเลขบวกเพื่อเพิ่ม หรือลบเพื่อหัก):`, '10');
    if (deltaStr === null) return;
    const pointsDelta = parseInt(deltaStr, 10);
    if (isNaN(pointsDelta) || pointsDelta === 0) return;
    const reason = window.prompt('ระบุเหตุผลการปรับแต้ม (บันทึกลง Audit Log):', 'ชดเชยระบบ / กิจกรรมส่งเสริมการตลาด');
    if (!reason) return;
    try {
      await adminFetch('/api/v1/admin/passengers/adjust-points', {
        method: 'POST',
        body: JSON.stringify({ passengerId: p.id, pointsDelta, reason }),
      });
      notify(`ปรับแต้มของ ${p.name} (${pointsDelta > 0 ? `+${pointsDelta}` : pointsDelta} แต้ม) สำเร็จ`);
      loadData();
    } catch (e: any) {
      setError(e.message);
    }
  };

  const handleTogglePassengerBan = async (p: PassengerItem & { accountStatus?: string }) => {
    const isSuspended = p.accountStatus === 'SUSPENDED' || p.accountStatus === 'BANNED';
    const nextStatus = isSuspended ? 'ACTIVE' : 'SUSPENDED';
    const reason = isSuspended
      ? 'ปลดระงับโดยผู้ดูแลระบบ'
      : window.prompt(`ระบุเหตุผลในการระงับบัญชีผู้โดยสาร "${p.name}":`, 'พฤติกรรมผิดเงื่อนไขการใช้งาน / ก่อกวนระบบ');
    if (!reason) return;
    try {
      const res = await adminFetch<{ message?: string }>('/api/v1/admin/passengers/status', {
        method: 'POST',
        body: JSON.stringify({ passengerId: p.id, status: nextStatus, reason }),
      });
      notify(res?.message || `เปลี่ยนสถานะบัญชี ${p.name} เป็น ${nextStatus} สำเร็จ`);
      loadData();
    } catch (e: any) {
      setError(e.message);
    }
  };

  const handleCreateInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await adminFetch('/api/v1/admin/invite-codes', {
        method: 'POST',
        body: JSON.stringify({
          code: newCode.code.trim() || undefined,
          winId: newCode.winId,
          maxUses: newCode.maxUses,
          note: newCode.note,
        }),
      });
      notify('สร้างรหัสเชิญคนขับ (Invite Code) สำเร็จ');
      setNewCode({ code: '', winId: 'WIN-CENTRAL-01', maxUses: 50, note: '' });
      loadData();
    } catch (err: any) {
      setError(err.message);
    }
  };

  return (
    <div className="p-6 space-y-6">
      <div className="admin-glass rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 bg-slate-950 p-1 rounded-xl border border-white/5 text-xs font-bold">
          {[
            { id: 'DRIVERS', label: 'ทำเนียบคนขับทั้งหมด', icon: UserCheck },
            { id: 'PASSENGERS', label: 'ผู้โดยสาร & แต้มสะสม', icon: Users },
            { id: 'INVITES', label: 'รหัสเชิญคนขับ (Invite)', icon: Key },
          ].map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                onClick={() => setSubTab(t.id as any)}
                className={`px-3.5 py-2 rounded-lg flex items-center gap-1.5 transition-all ${
                  subTab === t.id ? 'bg-emerald-500 text-slate-950 font-black' : 'text-slate-400 hover:text-white'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>

        <button
          onClick={loadData}
          className="px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-bold text-white flex items-center gap-1.5"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> รีเฟรช
        </button>
      </div>

      {error && <div className="p-3.5 rounded-2xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs font-bold">⚠️ {error}</div>}
      {toast && (
        <div className="p-3.5 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-bold flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4" /> {toast}
        </div>
      )}

      {subTab !== 'INVITES' && (
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[240px]">
            <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="ค้นหาชื่อ, เบอร์โทร, ป้ายทะเบียน..."
              className="w-full bg-slate-900 border border-white/10 rounded-xl pl-10 pr-4 py-2.5 text-xs text-white focus:outline-none focus:border-emerald-500"
            />
          </div>
          {subTab === 'DRIVERS' && (
            <select
              value={driverStatus}
              onChange={(e) => setDriverStatus(e.target.value)}
              className="bg-slate-900 border border-white/10 rounded-xl px-3.5 py-2.5 text-xs font-bold text-white"
            >
              <option value="ALL">สถานะทั้งหมด</option>
              <option value="APPROVED">อนุมัติแล้ว (APPROVED)</option>
              <option value="PENDING">รอตรวจ (PENDING)</option>
              <option value="IDLE">ออนไลน์ว่าง (IDLE)</option>
              <option value="BUSY">กำลังวิ่งงาน (BUSY)</option>
              <option value="SUSPENDED">ถูกระงับ (SUSPENDED)</option>
            </select>
          )}
        </div>
      )}

      {/* DRIVERS TABLE */}
      {subTab === 'DRIVERS' && (
        <div className="admin-glass rounded-3xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-900/90 text-slate-400 border-b border-white/10">
                <tr>
                  <th className="py-3.5 px-4">คนขับ / เบอร์โทร</th>
                  <th className="py-3.5 px-4">ทะเบียน / วิน</th>
                  <th className="py-3.5 px-4">อนุมัติ / สถานะสด</th>
                  <th className="py-3.5 px-4">ผลงาน (เที่ยว / รายได้)</th>
                  <th className="py-3.5 px-4 text-right">ควบคุม</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {drivers.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-14 text-center text-slate-500">ไม่พบข้อมูลคนขับ</td>
                  </tr>
                ) : (
                  drivers.map((d) => (
                    <tr key={d.id} className="hover:bg-white/[0.02]">
                      <td className="py-3.5 px-4">
                        <div className="font-bold text-white">{d.name || 'พาร์ทเนอร์คนขับ'}</div>
                        <div className="text-[11px] font-mono text-slate-400">{d.phone}</div>
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="font-mono font-bold text-amber-300">{d.plate || '-'}</div>
                        <div className="text-[10px] text-slate-500">{d.stationId || 'อิสระ'}</div>
                      </td>
                      <td className="py-3.5 px-4 space-x-1.5">
                        <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-400 text-[10px] font-bold">
                          {d.approvalStatus}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                            d.currentStatus === 'SUSPENDED'
                              ? 'bg-red-500/15 text-red-400'
                              : d.currentStatus === 'IDLE' || d.currentStatus === 'BUSY'
                              ? 'bg-sky-500/15 text-sky-300'
                              : 'bg-slate-800 text-slate-400'
                          }`}
                        >
                          {d.currentStatus}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 font-mono text-slate-300">
                        {d.totalTrips} เที่ยว • ฿{d.totalEarnings.toLocaleString()} • ⭐{d.rating.toFixed(1)}
                      </td>
                      <td className="py-3.5 px-4 text-right">
                        <button
                          onClick={() => handleToggleDriverStatus(d)}
                          className={`px-3 py-1.5 rounded-lg text-[11px] font-bold inline-flex items-center gap-1 ${
                            d.currentStatus === 'SUSPENDED'
                              ? 'bg-emerald-500/15 text-emerald-400 hover:bg-emerald-500/25'
                              : 'bg-red-500/10 text-red-400 hover:bg-red-500/20'
                          }`}
                        >
                          <Ban className="w-3 h-3" />
                          {d.currentStatus === 'SUSPENDED' ? 'ปลดระงับ' : 'ระงับชั่วคราว'}
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* PASSENGERS TABLE */}
      {subTab === 'PASSENGERS' && (
        <div className="admin-glass rounded-3xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-900/90 text-slate-400 border-b border-white/10">
                <tr>
                  <th className="py-3.5 px-4">ชื่อผู้โดยสาร</th>
                  <th className="py-3.5 px-4">เบอร์โทร</th>
                  <th className="py-3.5 px-4">แต้มคงเหลือ</th>
                  <th className="py-3.5 px-4">จำนวนเที่ยวสะสม</th>
                  <th className="py-3.5 px-4 text-right">ปรับแต้ม (Audit)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {passengers.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-14 text-center text-slate-500">ไม่พบข้อมูลผู้โดยสาร</td>
                  </tr>
                ) : (
                  passengers.map((p) => (
                    <tr key={p.id} className="hover:bg-white/[0.02]">
                      <td className="py-3.5 px-4 font-bold text-white">{p.name || 'ผู้โดยสาร GOZIPP'}</td>
                      <td className="py-3.5 px-4 font-mono text-slate-300">{p.phone}</td>
                      <td className="py-3.5 px-4 font-mono font-black text-emerald-400">
                        {p.pointsBalance.toLocaleString()} แต้ม
                      </td>
                      <td className="py-3.5 px-4 font-mono text-slate-300">{p.totalRides} เที่ยว</td>
                      <td className="py-3.5 px-4 text-right space-x-1.5">
                        <button
                          onClick={() => handleAdjustPoints(p)}
                          className="px-3 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-400 font-bold text-[11px] inline-flex items-center gap-1"
                        >
                          <Coins className="w-3.5 h-3.5" /> ปรับแต้ม
                        </button>
                        <button
                          onClick={() => handleTogglePassengerBan(p as any)}
                          className="px-3 py-1.5 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-300 font-bold text-[11px] inline-flex items-center gap-1"
                        >
                          <Ban className="w-3 h-3" /> {(p as any).accountStatus === 'SUSPENDED' ? 'ปลดระงับ' : 'ระงับบัญชี'}
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* INVITE CODES */}
      {subTab === 'INVITES' && (
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
          <form onSubmit={handleCreateInvite} className="admin-glass rounded-3xl p-6 space-y-4 text-xs">
            <h3 className="text-sm font-black text-white flex items-center gap-2">
              <Plus className="w-4 h-4 text-emerald-400" /> สร้างรหัสเชิญคนขับ (Invite Code)
            </h3>
            <div>
              <label className="text-slate-400 font-bold block mb-1">รหัส (เว้นว่างเพื่อสุ่มอัตโนมัติ)</label>
              <input
                value={newCode.code}
                onChange={(e) => setNewCode({ ...newCode, code: e.target.value.toUpperCase() })}
                placeholder="เช่น GOZIPP-TAXI-01"
                className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white font-mono"
              />
            </div>
            <div>
              <label className="text-slate-400 font-bold block mb-1">รหัสจุดวิน / โซน</label>
              <input
                value={newCode.winId}
                onChange={(e) => setNewCode({ ...newCode, winId: e.target.value })}
                className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white font-mono"
              />
            </div>
            <div>
              <label className="text-slate-400 font-bold block mb-1">จำนวนสิทธิ์สูงสุด</label>
              <input
                type="number"
                min={1}
                value={newCode.maxUses}
                onChange={(e) => setNewCode({ ...newCode, maxUses: parseInt(e.target.value, 10) || 10 })}
                className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white font-mono"
              />
            </div>
            <div>
              <label className="text-slate-400 font-bold block mb-1">หมายเหตุ</label>
              <input
                value={newCode.note}
                onChange={(e) => setNewCode({ ...newCode, note: e.target.value })}
                placeholder="เช่น สหกรณ์แท็กซี่กรุงเทพฯ"
                className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white"
              />
            </div>
            <button
              type="submit"
              className="w-full py-3 rounded-2xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black"
            >
              สร้าง Invite Code
            </button>
          </form>

          <div className="xl:col-span-2 admin-glass rounded-3xl p-6 space-y-4">
            <h3 className="text-sm font-black text-white">รหัสเชิญทั้งหมด ({invites.length})</h3>
            <div className="overflow-x-auto rounded-2xl border border-white/10 bg-slate-950/60">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-900 text-slate-400 border-b border-white/10">
                  <tr>
                    <th className="py-3 px-4">Code</th>
                    <th className="py-3 px-4">โซน/วิน</th>
                    <th className="py-3 px-4">ใช้งานแล้ว</th>
                    <th className="py-3 px-4">หมายเหตุ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {invites.map((inv) => (
                    <tr key={inv.code} className="hover:bg-white/[0.02]">
                      <td className="py-3 px-4 font-mono font-black text-emerald-400">{inv.code}</td>
                      <td className="py-3 px-4 font-mono text-slate-300">{inv.winId}</td>
                      <td className="py-3 px-4 font-mono text-white">
                        {inv.usedCount} / {inv.maxUses}
                      </td>
                      <td className="py-3 px-4 text-slate-400">{inv.note || '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
