'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { Shield, Filter, RefreshCw, ChevronLeft, ChevronRight, AlertCircle } from 'lucide-react';
import { adminFetch } from '@/lib/adminApi';

interface AuditEntry {
  id: string;
  createdAt: string;
  actorId: string;
  actorRole: string;
  action: string;
  resourceType: string;
  resourceId: string;
  ipAddress?: string;
  metadata?: Record<string, any>;
}

const ACTION_COLORS: Record<string, string> = {
  DRIVER_APPROVED: 'text-emerald-400 bg-emerald-500/10 border-emerald-500/20',
  DRIVER_REJECTED: 'text-red-400 bg-red-500/10 border-red-500/20',
  DRIVER_SUSPENDED: 'text-red-400 bg-red-500/10 border-red-500/20',
  QUEUE_OVERRIDE: 'text-amber-300 bg-amber-500/10 border-amber-500/20',
  CONFIG_CHANGED: 'text-sky-400 bg-sky-500/10 border-sky-500/20',
  POINT_ADJUSTMENT: 'text-purple-400 bg-purple-500/10 border-purple-500/20',
  DAILY_CLOSE: 'text-emerald-300 bg-emerald-500/10 border-emerald-500/20',
};

export default function AuditLogViewer() {
  const [logs, setLogs] = useState<AuditEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [resourceFilter, setResourceFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const limit = 25;

  const fetchLogs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const q = new URLSearchParams({ page: String(page), limit: String(limit) });
      if (resourceFilter) q.set('resourceType', resourceFilter);
      const res = await adminFetch<{ logs: AuditEntry[]; total: number }>(`/api/v1/admin/audit-logs?${q.toString()}`);
      setLogs(Array.isArray(res?.logs) ? res.logs : []);
      setTotal(res?.total || 0);
    } catch (e: any) {
      setError(e?.message || 'ไม่สามารถดึงบันทึก Audit Log จากฐานข้อมูลได้');
    } finally {
      setLoading(false);
    }
  }, [page, resourceFilter]);

  useEffect(() => {
    fetchLogs();
  }, [fetchLogs]);

  const totalPages = Math.max(1, Math.ceil(total / limit));

  return (
    <div className="p-4 sm:p-6 space-y-4 sm:space-y-5">
      <div className="admin-glass rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400">
            <Shield className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-sm font-black text-white">บันทึกตรวจสอบความปลอดภัยจริง (PostgreSQL Audit Trail)</h2>
            <p className="text-[11px] text-slate-400">
              บันทึกทุกการอนุมัติคนขับ/รถ เปลี่ยนสวิตช์แท็กซี่ ปรับราคา ลัดคิว และปิดยอดบัญชี ({total.toLocaleString()} รายการ)
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1.5 bg-slate-950 border border-white/10 rounded-xl px-3 py-1.5 text-xs">
            <Filter className="w-3.5 h-3.5 text-slate-500" />
            <select
              value={resourceFilter}
              onChange={(e) => {
                setPage(1);
                setResourceFilter(e.target.value);
              }}
              className="bg-transparent text-white font-bold focus:outline-none"
            >
              <option value="" className="bg-slate-900">ทรัพยากรทั้งหมด</option>
              <option value="DRIVER" className="bg-slate-900">DRIVER (คนขับ)</option>
              <option value="VEHICLE" className="bg-slate-900">VEHICLE (รถวิน/แท็กซี่)</option>
              <option value="TAXI_CONFIG" className="bg-slate-900">TAXI_CONFIG (สวิตช์แท็กซี่)</option>
              <option value="SOS_EVENT" className="bg-slate-900">SOS_EVENT (ฉุกเฉิน)</option>
              <option value="TRIP" className="bg-slate-900">TRIP (ทริป)</option>
              <option value="CONFIG" className="bg-slate-900">CONFIG (ราคา/ระบบ)</option>
              <option value="FINANCE" className="bg-slate-900">FINANCE (การเงิน)</option>
            </select>
          </div>

          <button
            onClick={fetchLogs}
            className="px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-bold text-white flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> รีเฟรช
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3.5 rounded-2xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs font-bold flex items-center gap-2">
          <AlertCircle className="w-4 h-4" /> {error}
        </div>
      )}

      <div className="admin-glass rounded-3xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-900/90 text-slate-400 border-b border-white/10">
              <tr>
                <th className="py-3.5 px-4">เวลา (Timestamp)</th>
                <th className="py-3.5 px-4">ผู้ดำเนินการ (Actor / Role)</th>
                <th className="py-3.5 px-4">การกระทำ (Action)</th>
                <th className="py-3.5 px-4">เป้าหมาย (Resource)</th>
                <th className="py-3.5 px-4">IP Address</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {loading ? (
                <tr>
                  <td colSpan={5} className="py-16 text-center text-slate-500">กำลังโหลด Audit Logs จากฐานข้อมูล...</td>
                </tr>
              ) : logs.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-16 text-center text-slate-500">ยังไม่มีรายการบันทึกการตรวจสอบ</td>
                </tr>
              ) : (
                logs.map((entry) => (
                  <tr key={entry.id} className="hover:bg-white/[0.02]">
                    <td className="py-3 px-4 font-mono text-slate-400 whitespace-nowrap">
                      {new Date(entry.createdAt).toLocaleString('th-TH')}
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-bold text-white font-mono">{entry.actorId?.slice(0, 12) || 'SYSTEM'}</div>
                      <div className="text-[10px] text-emerald-400 font-bold">{entry.actorRole}</div>
                    </td>
                    <td className="py-3 px-4">
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-[10px] font-black border ${
                          ACTION_COLORS[entry.action] || 'text-slate-300 bg-white/5 border-white/10'
                        }`}
                      >
                        {entry.action}
                      </span>
                    </td>
                    <td className="py-3 px-4">
                      <span className="font-bold text-slate-200">{entry.resourceType}</span>
                      {entry.resourceId && (
                        <span className="ml-1.5 font-mono text-slate-500">({entry.resourceId.slice(0, 16)})</span>
                      )}
                    </td>
                    <td className="py-3 px-4 font-mono text-slate-500">{entry.ipAddress || '-'}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        <div className="p-4 border-t border-white/5 flex items-center justify-between text-xs text-slate-400">
          <span>หน้า {page} จาก {totalPages}</span>
          <div className="flex items-center gap-2">
            <button
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 disabled:opacity-40 text-white flex items-center gap-1"
            >
              <ChevronLeft className="w-3.5 h-3.5" /> ก่อนหน้า
            </button>
            <button
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 disabled:opacity-40 text-white flex items-center gap-1"
            >
              ถัดไป <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
