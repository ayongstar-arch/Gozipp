'use client';
import React, { useCallback, useEffect, useState } from 'react';
import { API_BASE_URL } from '../constants';
import { useAuthStore } from '../stores/authStore';

/**
 * Driver vehicles + MOTO/TAXI service switch (Dual-Mobility).
 * Uses: GET/POST /driver/vehicles, POST /driver/vehicles/:id/documents, PATCH /driver/vehicles/:id/select,
 * GET /driver/services, PATCH /driver/services/:type/toggle, POST /upload/onboarding (file -> url).
 * TAXI can go online only after the vehicle is VERIFIED and the driver is ELIGIBLE (server-enforced).
 */
type Category = 'MOTORCYCLE' | 'PUBLIC_TAXI' | 'PRIVATE_CAR_FOR_HIRE';
interface Vehicle {
  id: string; category: Category; plate: string; province: string; brand: string; model: string;
  color: string; year?: number; verification_status: string;
}
interface ServiceProfile {
  service_type: 'MOTO' | 'TAXI'; is_enabled?: boolean; is_online?: boolean; eligibility_status?: string;
  active_vehicle_id?: string | null; active_vehicle?: Vehicle | null;
}

const CATEGORY_LABEL: Record<Category, string> = {
  MOTORCYCLE: 'มอเตอร์ไซค์รับจ้าง',
  PUBLIC_TAXI: 'แท็กซี่ (ป้ายเหลือง/เขียว)',
  PRIVATE_CAR_FOR_HIRE: 'รถยนต์รับจ้างผ่านแอป',
};
/** Private cars (รย.18) are closed by the server (PRIVATE_CAR_ENABLED), so they are not offered here. */
const OPEN_CATEGORIES: Category[] = ['MOTORCYCLE', 'PUBLIC_TAXI'];
const DOC_LABEL: Record<string, string> = {
  VEHICLE_REGISTRATION: 'สำเนาทะเบียนรถ',
  COMPULSORY_INSURANCE: 'พ.ร.บ.',
  VOLUNTARY_INSURANCE: 'ประกันภัยภาคสมัครใจ',
  TAXI_METER_CERT: 'ใบรับรองมิเตอร์',
  DLT_INSPECTION_CERT: 'ใบตรวจสภาพรถ (ขบ.)',
  TAXI_SIGN_PERMIT: 'ใบอนุญาตป้ายแท็กซี่',
  VEHICLE_FRONT: 'รูปรถด้านหน้า (เห็นทะเบียน)',
  VEHICLE_SIDE: 'รูปรถด้านข้าง',
};
const DOCS_FOR: Record<Category, string[]> = {
  MOTORCYCLE: ['VEHICLE_REGISTRATION', 'COMPULSORY_INSURANCE', 'VEHICLE_FRONT', 'VEHICLE_SIDE'],
  PUBLIC_TAXI: ['VEHICLE_REGISTRATION', 'COMPULSORY_INSURANCE', 'VOLUNTARY_INSURANCE', 'TAXI_METER_CERT', 'DLT_INSPECTION_CERT', 'TAXI_SIGN_PERMIT', 'VEHICLE_FRONT', 'VEHICLE_SIDE'],
  PRIVATE_CAR_FOR_HIRE: ['VEHICLE_REGISTRATION', 'COMPULSORY_INSURANCE', 'VOLUNTARY_INSURANCE', 'DLT_INSPECTION_CERT', 'VEHICLE_FRONT', 'VEHICLE_SIDE'],
};
const NEEDS_EXPIRY = new Set(['COMPULSORY_INSURANCE', 'VOLUNTARY_INSURANCE', 'DLT_INSPECTION_CERT', 'TAXI_METER_CERT', 'TAXI_SIGN_PERMIT']);
const STATUS_STYLE: Record<string, string> = {
  VERIFIED: 'bg-emerald-500/15 text-emerald-300', ELIGIBLE: 'bg-emerald-500/15 text-emerald-300',
  PENDING: 'bg-amber-500/15 text-amber-300', REJECTED: 'bg-red-500/15 text-red-300',
};
const STATUS_LABEL: Record<string, string> = {
  VERIFIED: 'อนุมัติแล้ว', ELIGIBLE: 'พร้อมรับงาน', PENDING: 'รอตรวจสอบ', REJECTED: 'ไม่ผ่าน', SUSPENDED: 'ถูกระงับ',
};

function token(): string | null {
  return useAuthStore.getState().token || (typeof window !== 'undefined' ? localStorage.getItem('gozipp_access_token') : null);
}
async function api<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const t = token();
  const isForm = init.body instanceof FormData;
  const res = await fetch(`${API_BASE_URL}/api/v1${path}`, {
    ...init,
    credentials: 'omit',
    headers: { ...(isForm ? {} : { 'Content-Type': 'application/json' }), ...(t ? { Authorization: `Bearer ${t}` } : {}), ...(init.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(Array.isArray(data?.message) ? data.message.join(', ') : data?.message || `เกิดข้อผิดพลาด (${res.status})`);
  return data as T;
}

const Badge = ({ status }: { status?: string }) => (
  <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${STATUS_STYLE[status || ''] || 'bg-slate-700 text-slate-300'}`}>
    {STATUS_LABEL[status || ''] || status || '-'}
  </span>
);

export default function VehicleManager({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [profiles, setProfiles] = useState<ServiceProfile[]>([]);
  const [vest, setVest] = useState('');
  const [savedVest, setSavedVest] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [docFor, setDocFor] = useState<string | null>(null);
  const [form, setForm] = useState({ category: 'MOTORCYCLE' as Category, plate: '', province: '', brand: '', model: '', color: '', year: '', passenger_capacity: '' });
  const [doc, setDoc] = useState<{ type: string; expiry: string; file: File | null }>({ type: '', expiry: '', file: null });

  const load = useCallback(async () => {
    try {
      const [v, s] = await Promise.all([api<Vehicle[]>('/driver/vehicles'), api<{ profiles: ServiceProfile[] }>('/driver/services')]);
      setVehicles(Array.isArray(v) ? v : []);
      setProfiles(s?.profiles || []);
    } catch (e: any) {
      setMsg({ ok: false, text: e.message });
    }
  }, []);

  useEffect(() => { if (isOpen) load(); }, [isOpen, load]);

  useEffect(() => {
    if (!isOpen) return;
    api<{ vestNumber?: string | null }>('/driver/profile')
      .then((p) => { setVest(p.vestNumber || ''); setSavedVest(p.vestNumber || ''); })
      .catch((e: any) => setMsg({ ok: false, text: e.message }));
  }, [isOpen]);

  const run = async (fn: () => Promise<any>, okText: string) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      setMsg({ ok: true, text: okText });
      await load();
    } catch (e: any) {
      setMsg({ ok: false, text: e.message });
    } finally {
      setBusy(false);
    }
  };

  const saveVest = () =>
    run(async () => {
      const r = await api<{ vestNumber: string | null }>('/driver/vest-number', { method: 'PATCH', body: JSON.stringify({ vestNumber: vest }) });
      setVest(r.vestNumber || '');
      setSavedVest(r.vestNumber || '');
    }, 'บันทึกเบอร์เสื้อแล้ว');

  const toggleOnline = (type: 'MOTO' | 'TAXI', online: boolean) =>
    run(() => api(`/driver/services/${type}/toggle`, { method: 'PATCH', body: JSON.stringify({ is_online: online }) }),
      online ? `เปิดรับงาน ${type} แล้ว` : `ปิดรับงาน ${type} แล้ว`);

  const selectVehicle = (id: string) =>
    run(() => api(`/driver/vehicles/${id}/select`, { method: 'PATCH' }), 'ตั้งเป็นรถที่ใช้งานแล้ว');

  const addVehicle = () => {
    if (!form.plate.trim() || !form.province.trim() || !form.brand.trim() || !form.model.trim() || !form.color.trim()) {
      setMsg({ ok: false, text: 'กรุณากรอกทะเบียน จังหวัด ยี่ห้อ รุ่น และสีรถให้ครบ' });
      return;
    }
    run(async () => {
      await api('/driver/vehicles', {
        method: 'POST',
        body: JSON.stringify({
          category: form.category, plate: form.plate.trim(), province: form.province.trim(), brand: form.brand.trim(),
          model: form.model.trim(), color: form.color.trim(),
          ...(form.year ? { year: Number(form.year) } : {}),
          ...(form.passenger_capacity ? { passenger_capacity: Number(form.passenger_capacity) } : {}),
        }),
      });
      setShowAdd(false);
      setForm({ ...form, plate: '', brand: '', model: '', color: '', year: '', passenger_capacity: '' });
    }, 'เพิ่มรถแล้ว กรุณาอัปโหลดเอกสารเพื่อรอการตรวจสอบ');
  };

  const uploadDoc = (vehicleId: string) => {
    if (!doc.type || !doc.file) { setMsg({ ok: false, text: 'กรุณาเลือกประเภทเอกสารและไฟล์' }); return; }
    if (NEEDS_EXPIRY.has(doc.type) && !doc.expiry) { setMsg({ ok: false, text: 'เอกสารนี้ต้องระบุวันหมดอายุ' }); return; }
    run(async () => {
      const fd = new FormData();
      fd.append('file', doc.file as File);
      const up = await api<{ url: string }>('/upload/onboarding', { method: 'POST', body: fd });
      await api(`/driver/vehicles/${vehicleId}/documents`, {
        method: 'POST',
        body: JSON.stringify({ document_type: doc.type, file_url: up.url, ...(doc.expiry ? { expiry_date: doc.expiry } : {}) }),
      });
      setDoc({ type: '', expiry: '', file: null });
    }, 'อัปโหลดเอกสารแล้ว รอเจ้าหน้าที่ตรวจสอบ');
  };

  if (!isOpen) return null;
  const input = 'w-full rounded-xl border border-slate-700 bg-slate-800 px-3 py-2.5 text-sm text-white placeholder-slate-500';

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 sm:items-center" role="dialog" aria-modal="true">
      <div className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-slate-900 p-5 text-white sm:rounded-3xl">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-black">รถและบริการของฉัน</h2>
          <button onClick={onClose} className="rounded-xl bg-slate-800 px-3 py-1.5 text-sm" aria-label="ปิด">ปิด</button>
        </div>

        {msg && <div className={`mb-4 rounded-xl px-3 py-2 text-sm ${msg.ok ? 'bg-emerald-500/15 text-emerald-200' : 'bg-red-500/15 text-red-200'}`}>{msg.text}</div>}

        {/* Service switches */}
        <div className="mb-6 grid grid-cols-2 gap-3">
          {(['MOTO', 'TAXI'] as const).map((type) => {
            const p = profiles.find((x) => x.service_type === type);
            const online = !!p?.is_online;
            return (
              <div key={type} className="rounded-2xl border border-slate-700 bg-slate-800/60 p-3">
                <div className="mb-1 text-sm font-bold">{type === 'MOTO' ? '🏍️ วินมอเตอร์ไซค์' : '🚕 แท็กซี่'}</div>
                <div className="mb-2 flex flex-wrap gap-1"><Badge status={p?.eligibility_status || (p ? undefined : 'PENDING')} /></div>
                <div className="mb-3 truncate text-xs text-slate-400">
                  {p?.active_vehicle ? `รถ: ${p.active_vehicle.plate}` : 'ยังไม่ได้เลือกรถ'}
                </div>
                <button
                  disabled={busy || !p}
                  onClick={() => toggleOnline(type, !online)}
                  className={`w-full rounded-xl py-2.5 text-sm font-black disabled:opacity-40 ${online ? 'bg-red-500/20 text-red-200' : 'bg-[#A3FF3F] text-[#04070B]'}`}
                >
                  {online ? 'ปิดรับงาน' : 'เปิดรับงาน'}
                </button>
              </div>
            );
          })}
        </div>

        {/* Vest number: how regular passengers find this driver */}
        <div className="mb-6">
          <label htmlFor="vest-number" className="text-base font-bold">เบอร์เสื้อวิน</label>
          <p className="mb-2 text-xs text-slate-300">ผู้โดยสารขาประจำใช้ค้นหาคุณ เว้นว่างได้ถ้าไม่มี</p>
          <div className="flex gap-2">
            <input id="vest-number" className="h-12 min-w-0 flex-1 rounded-xl border border-slate-600 bg-slate-800 px-3 text-base text-white placeholder-slate-400"
              placeholder="เช่น 12" maxLength={10} autoComplete="off" value={vest}
              onChange={(e) => setVest(e.target.value.replace(/[^0-9A-Za-zก-ฮ/-]/g, ''))} />
            <button disabled={busy || vest === savedVest} onClick={saveVest} className="h-12 shrink-0 rounded-xl bg-[#A3FF3F] px-5 text-sm font-black text-[#04070B] disabled:opacity-40">บันทึก</button>
          </div>
        </div>

        {/* Vehicles */}
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-base font-bold">ยานพาหนะ</h3>
          <button onClick={() => setShowAdd(!showAdd)} className="rounded-xl bg-slate-800 px-3 py-1.5 text-sm font-semibold text-[#A3FF3F]">
            {showAdd ? 'ยกเลิก' : '+ เพิ่มรถ'}
          </button>
        </div>

        {showAdd && (
          <div className="mb-4 space-y-2 rounded-2xl border border-slate-700 p-3">
            <select className={input} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value as Category })}>
              {OPEN_CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}
            </select>
            <div className="grid grid-cols-2 gap-2">
              <input className={input} placeholder="ทะเบียน เช่น 1กข 1234" value={form.plate} onChange={(e) => setForm({ ...form, plate: e.target.value })} />
              <input className={input} placeholder="จังหวัด" value={form.province} onChange={(e) => setForm({ ...form, province: e.target.value })} />
              <input className={input} placeholder="ยี่ห้อ" value={form.brand} onChange={(e) => setForm({ ...form, brand: e.target.value })} />
              <input className={input} placeholder="รุ่น" value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} />
              <input className={input} placeholder="สี" value={form.color} onChange={(e) => setForm({ ...form, color: e.target.value })} />
              <input className={input} placeholder="ปีจดทะเบียน (ค.ศ.)" inputMode="numeric" value={form.year} onChange={(e) => setForm({ ...form, year: e.target.value.replace(/\D/g, '').slice(0, 4) })} />
            </div>
            {form.category !== 'MOTORCYCLE' && (
              <input className={input} placeholder="จำนวนที่นั่งผู้โดยสาร" inputMode="numeric" value={form.passenger_capacity} onChange={(e) => setForm({ ...form, passenger_capacity: e.target.value.replace(/\D/g, '').slice(0, 2) })} />
            )}
            <button disabled={busy} onClick={addVehicle} className="w-full rounded-xl bg-[#A3FF3F] py-3 text-sm font-black text-[#04070B] disabled:opacity-40">บันทึกรถ</button>
          </div>
        )}

        {vehicles.length === 0 && !showAdd && <p className="text-sm text-slate-400">ยังไม่มีรถในระบบ กด “+ เพิ่มรถ” เพื่อเริ่ม</p>}

        <div className="space-y-3">
          {vehicles.map((v) => {
            const isActive = profiles.some((p) => p.active_vehicle_id === v.id || p.active_vehicle?.id === v.id);
            return (
              <div key={v.id} className={`rounded-2xl border p-3 ${isActive ? 'border-[#A3FF3F]/60' : 'border-slate-700'}`}>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-bold">{v.plate} <span className="text-xs font-normal text-slate-400">{v.province}</span></div>
                    <div className="text-xs text-slate-400">{CATEGORY_LABEL[v.category]} · {v.brand} {v.model} · {v.color}{v.year ? ` · ${v.year}` : ''}</div>
                  </div>
                  <Badge status={v.verification_status} />
                </div>
                <div className="mt-3 flex gap-2">
                  {!isActive && (
                    <button disabled={busy} onClick={() => selectVehicle(v.id)} className="flex-1 rounded-xl bg-slate-800 py-2 text-xs font-bold disabled:opacity-40">ใช้คันนี้</button>
                  )}
                  <button onClick={() => { setDocFor(docFor === v.id ? null : v.id); setDoc({ type: '', expiry: '', file: null }); }} className="flex-1 rounded-xl bg-slate-800 py-2 text-xs font-bold">
                    {docFor === v.id ? 'ซ่อน' : 'อัปโหลดเอกสาร'}
                  </button>
                </div>
                {docFor === v.id && (
                  <div className="mt-3 space-y-2">
                    <select className={input} value={doc.type} onChange={(e) => setDoc({ ...doc, type: e.target.value })}>
                      <option value="">เลือกประเภทเอกสาร</option>
                      {DOCS_FOR[v.category].map((d) => <option key={d} value={d}>{DOC_LABEL[d]}</option>)}
                    </select>
                    {NEEDS_EXPIRY.has(doc.type) && (
                      <label className="block text-xs text-slate-400">วันหมดอายุ
                        <input type="date" className={`${input} mt-1`} value={doc.expiry} onChange={(e) => setDoc({ ...doc, expiry: e.target.value })} />
                      </label>
                    )}
                    <input type="file" accept="image/*,application/pdf" capture="environment" className="block w-full text-xs text-slate-300"
                      onChange={(e) => setDoc({ ...doc, file: e.target.files?.[0] || null })} />
                    <button disabled={busy} onClick={() => uploadDoc(v.id)} className="w-full rounded-xl bg-[#A3FF3F] py-2.5 text-sm font-black text-[#04070B] disabled:opacity-40">ส่งเอกสาร</button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <p className="mt-5 text-xs text-slate-400">แท็กซี่เปิดรับงานได้เมื่อรถได้รับการอนุมัติ (อนุมัติแล้ว) และบัญชีผ่านคุณสมบัติผู้ขับแท็กซี่</p>
      </div>
    </div>
  );
}
