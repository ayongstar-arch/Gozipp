'use client';

import React, { useEffect, useState, useCallback } from 'react';
import {
  ListOrdered,
  MapPin,
  Plus,
  Trash2,
  RefreshCw,
  ArrowUpCircle,
  CheckCircle2,
  Edit2,
} from 'lucide-react';
import { adminFetch } from '@/lib/adminApi';

interface ActiveQueueItem {
  id: string;
  name: string;
  area: string;
  queueCount: number;
  drivers: { driverId: string; score: number; driverName: string; driverPlate: string }[];
}

interface StationItem {
  id: string;
  name: string;
  area?: string;
  lat: number;
  lng: number;
  radius_m: number;
  isActive?: boolean;
}

export default function QueueStationsManager() {
  const [queues, setQueues] = useState<ActiveQueueItem[]>([]);
  const [stations, setStations] = useState<StationItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [form, setForm] = useState<StationItem>({
    id: '',
    name: '',
    area: 'กรุงเทพมหานคร',
    lat: 13.7463,
    lng: 100.5348,
    radius_m: 100,
    isActive: true,
  });

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [qRes, sRes] = await Promise.all([
        adminFetch<ActiveQueueItem[]>('/api/v1/admin/queues/active'),
        adminFetch<StationItem[]>('/api/v1/admin/stations'),
      ]);
      setQueues(Array.isArray(qRes) ? qRes : []);
      setStations(Array.isArray(sRes) ? sRes : []);
    } catch (e: any) {
      setError(e?.message || 'โหลดข้อมูลคิวและจุดตั้งวินไม่สำเร็จ');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const notify = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 4000);
  };

  const handleOverride = async (winId: string, driverId: string, driverName: string) => {
    const reason = window.prompt(`ระบุเหตุผลในการจัดลำดับคิวพิเศษให้ "${driverName}":`, 'ชดเชยงานที่ผู้โดยสารยกเลิกกะทันหัน');
    if (!reason) return;
    try {
      await adminFetch('/api/v1/admin/override', {
        method: 'POST',
        body: JSON.stringify({ winId, driverId, reason }),
      });
      notify(`จัดคิวพิเศษให้ ${driverName} สำเร็จ (บันทึก Audit Log แล้ว)`);
      loadData();
    } catch (e: any) {
      setError(e.message);
    }
  };

  const handleSaveStation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.id.trim() || !form.name.trim()) return;
    try {
      await adminFetch('/api/v1/admin/stations', {
        method: 'POST',
        body: JSON.stringify(form),
      });
      notify(`บันทึกจุดวิน "${form.name}" สำเร็จ`);
      setForm({ id: '', name: '', area: 'กรุงเทพมหานคร', lat: 13.7463, lng: 100.5348, radius_m: 100, isActive: true });
      loadData();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleDeleteStation = async (id: string, name: string) => {
    if (!window.confirm(`ยืนยันลบจุดวิน "${name}" (${id})?`)) return;
    try {
      await adminFetch(`/api/v1/admin/stations/${encodeURIComponent(id)}`, { method: 'DELETE' });
      notify(`ลบจุดวิน "${name}" สำเร็จ`);
      loadData();
    } catch (err: any) {
      setError(err.message);
    }
  };

  return (
    <div className="p-4 sm:p-6 space-y-4 sm:space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-black text-white">คิววินสด & จัดการจุดตั้งวิน Geofence</h2>
          <p className="text-xs text-slate-400">ดึงลำดับคิว Fairness Queue จาก Redis จริง และจัดการรัศมีจุดจอดวิน</p>
        </div>
        <button
          type="button"
          onClick={loadData}
          className="min-h-[38px] px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-bold text-white flex items-center gap-1.5"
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

      {/* Active Win Queues */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {queues.map((q) => (
          <div key={q.id} className="admin-glass rounded-3xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-black text-white text-sm flex items-center gap-2">
                  <ListOrdered className="w-4 h-4 text-emerald-400" />
                  {q.name}
                </h3>
                <p className="text-[11px] text-slate-500 font-mono">{q.id} • {q.area}</p>
              </div>
              <span className="px-3 py-1 rounded-full bg-emerald-500/15 text-emerald-400 text-xs font-black font-mono">
                {q.queueCount} คัน
              </span>
            </div>

            {q.drivers.length === 0 ? (
              <div className="py-6 text-center text-xs text-slate-500 bg-slate-950/60 rounded-2xl border border-white/5">
                ยังไม่มีคนขับเข้าคิวที่วินนี้ในขณะนี้
              </div>
            ) : (
              <div className="space-y-2">
                {q.drivers.map((d, idx) => (
                  <div
                    key={d.driverId}
                    className="flex items-center justify-between p-3 rounded-2xl bg-slate-950/80 border border-white/5 text-xs"
                  >
                    <div className="flex items-center gap-3">
                      <span className="w-7 h-7 rounded-xl bg-emerald-500/15 text-emerald-400 font-black flex items-center justify-center font-mono">
                        #{idx + 1}
                      </span>
                      <div>
                        <div className="font-bold text-white">{d.driverName}</div>
                        <div className="text-[11px] text-slate-400 font-mono">{d.driverPlate} • Score {d.score.toFixed(1)}</div>
                      </div>
                    </div>
                    <button
                      onClick={() => handleOverride(q.id, d.driverId, d.driverName)}
                      className="px-3 py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 font-bold text-[11px] flex items-center gap-1"
                    >
                      <ArrowUpCircle className="w-3.5 h-3.5" /> ลัดคิว (Audit)
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>

      {/* Win Station Geofence CRUD */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        <form onSubmit={handleSaveStation} className="admin-glass rounded-3xl p-6 space-y-4">
          <h3 className="text-sm font-black text-white flex items-center gap-2">
            <Plus className="w-4 h-4 text-emerald-400" />
            เพิ่ม / แก้ไขจุดตั้งวิน (Geofence)
          </h3>

          <div className="space-y-3 text-xs">
            <div>
              <label className="text-slate-400 font-bold block mb-1">รหัสจุดวิน (Station ID)</label>
              <input
                required
                placeholder="เช่น WIN-ASOK-01"
                value={form.id}
                onChange={(e) => setForm({ ...form, id: e.target.value })}
                className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white font-mono"
              />
            </div>
            <div>
              <label className="text-slate-400 font-bold block mb-1">ชื่อจุดวิน</label>
              <input
                required
                placeholder="เช่น วิน BTS อโศก"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white"
              />
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="text-slate-400 font-bold block mb-1">Latitude</label>
                <input
                  type="number"
                  step="0.0001"
                  value={form.lat}
                  onChange={(e) => setForm({ ...form, lat: parseFloat(e.target.value) || 13.75 })}
                  className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white font-mono"
                />
              </div>
              <div>
                <label className="text-slate-400 font-bold block mb-1">Longitude</label>
                <input
                  type="number"
                  step="0.0001"
                  value={form.lng}
                  onChange={(e) => setForm({ ...form, lng: parseFloat(e.target.value) || 100.53 })}
                  className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white font-mono"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="text-slate-400 font-bold block mb-1">เขตพื้นที่</label>
                <input
                  value={form.area || ''}
                  onChange={(e) => setForm({ ...form, area: e.target.value })}
                  className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="text-slate-400 font-bold block mb-1">รัศมี Geofence (ม.)</label>
                <input
                  type="number"
                  min={20}
                  max={2000}
                  value={form.radius_m}
                  onChange={(e) => setForm({ ...form, radius_m: parseInt(e.target.value, 10) || 100 })}
                  className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white font-mono"
                />
              </div>
            </div>
          </div>

          <button
            type="submit"
            className="w-full py-3 rounded-2xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs"
          >
            บันทึกจุดตั้งวิน
          </button>
        </form>

        <div className="xl:col-span-2 admin-glass rounded-3xl p-6 space-y-4">
          <h3 className="text-sm font-black text-white flex items-center gap-2">
            <MapPin className="w-4 h-4 text-sky-400" />
            รายชื่อจุดตั้งวินในระบบ ({stations.length} แห่ง)
          </h3>

          <div className="overflow-x-auto rounded-2xl border border-white/10 bg-slate-950/60">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-900 text-slate-400 border-b border-white/10">
                <tr>
                  <th className="py-3 px-4">Station ID / ชื่อวิน</th>
                  <th className="py-3 px-4">พิกัด (Lat, Lng)</th>
                  <th className="py-3 px-4">รัศมี</th>
                  <th className="py-3 px-4 text-right">จัดการ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {stations.map((st) => (
                  <tr key={st.id} className="hover:bg-white/[0.02]">
                    <td className="py-3 px-4">
                      <div className="font-bold text-white">{st.name}</div>
                      <div className="text-[10px] font-mono text-slate-500">{st.id} • {st.area}</div>
                    </td>
                    <td className="py-3 px-4 font-mono text-slate-300">
                      {st.lat.toFixed(4)}, {st.lng.toFixed(4)}
                    </td>
                    <td className="py-3 px-4 font-mono text-sky-400">{st.radius_m} ม.</td>
                    <td className="py-3 px-4 text-right space-x-2">
                      <button
                        onClick={() => setForm(st)}
                        className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-slate-300"
                        title="แก้ไข"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => handleDeleteStation(st.id, st.name)}
                        className="p-1.5 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-400"
                        title="ลบ"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
