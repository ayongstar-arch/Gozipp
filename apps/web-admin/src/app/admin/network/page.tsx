'use client';
export const dynamic = 'force-dynamic';

import React, { useState, useEffect, useCallback } from 'react';
import AdminAuthGate from '@/components/admin/AdminAuthGate';
import { adminFetch } from '@/lib/adminApi';
import { Building2, RefreshCw, Check, X, Plus, Lock, MapPin } from 'lucide-react';

function NetworkPlatformControlInner() {
  const [orgs, setOrgs] = useState<any[]>([]);
  const [killSwitchState, setKillSwitchState] = useState<boolean | null>(null);

  // Create org form
  const [orgName, setOrgName] = useState('');
  const [primaryDomain, setPrimaryDomain] = useState<'RESIDENCE' | 'COMMUNITY' | 'HOSPITAL'>('RESIDENCE');

  // Create service area form
  const [areaOrgId, setAreaOrgId] = useState('');
  const [areaName, setAreaName] = useState('');
  const [areaLat, setAreaLat] = useState('13.6152');
  const [areaLng, setAreaLng] = useState('100.7150');
  const [areaRadius, setAreaRadius] = useState(2000);

  // Bootstrap Org Admin form
  const [bootOrgId, setBootOrgId] = useState('');
  const [bootUsername, setBootUsername] = useState('');
  const [bootPassword, setBootPassword] = useState('');
  const [bootDisplayName, setBootDisplayName] = useState('');
  const [bootPhone, setBootPhone] = useState('');
  const [bootOtpAuthUrl, setBootOtpAuthUrl] = useState<string | null>(null);

  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadOrgs = useCallback(async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const data = await adminFetch<any[]>('/api/v1/network/organizations');
      const list = Array.isArray(data) ? data : [];
      setOrgs(list);
      if (list[0]) {
        if (!areaOrgId) setAreaOrgId(list[0].id);
        if (!bootOrgId) setBootOrgId(list[0].id);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'โหลดรายการองค์กรไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  }, [areaOrgId, bootOrgId]);

  useEffect(() => {
    void loadOrgs();
  }, [loadOrgs]);

  const toggleKillSwitch = async (enabled: boolean) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await adminFetch('/api/v1/network/platform/feature-flags', {
        method: 'POST',
        body: JSON.stringify({ networkPublicEnabled: enabled }),
      });
      setKillSwitchState(Boolean(res.networkPublicEnabled));
      setNotice(`ตั้งค่า NETWORK_PUBLIC_ENABLED = ${res.networkPublicEnabled}`);
    } catch (err: any) {
      setErrorMsg(err?.message || 'สลับ Kill Switch ไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const createOrg = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    try {
      await adminFetch('/api/v1/network/organizations', {
        method: 'POST',
        body: JSON.stringify({ name: orgName.trim(), primaryDomain }),
      });
      setOrgName('');
      setNotice('สร้างองค์กรใหม่เรียบร้อยแล้ว');
      await loadOrgs();
    } catch (err: any) {
      setErrorMsg(err?.message || 'สร้างองค์กรไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const setOrgStatus = async (id: string, status: 'ACTIVE' | 'SUSPENDED') => {
    setBusy(true);
    setErrorMsg(null);
    try {
      await adminFetch(`/api/v1/network/organizations/${id}/status`, {
        method: 'POST',
        body: JSON.stringify({ status }),
      });
      setNotice(`อัปเดตสถานะองค์กรเป็น ${status} แล้ว`);
      await loadOrgs();
    } catch (err: any) {
      setErrorMsg(err?.message || 'อัปเดตสถานะไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const createArea = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    try {
      await adminFetch('/api/v1/network/service-areas', {
        method: 'POST',
        body: JSON.stringify({
          organizationId: areaOrgId || undefined,
          name: areaName.trim(),
          centerLat: parseFloat(areaLat),
          centerLng: parseFloat(areaLng),
          radiusM: areaRadius,
        }),
      });
      setAreaName('');
      setNotice('สร้างพื้นที่ให้บริการ (Service Area) สำเร็จ');
    } catch (err: any) {
      setErrorMsg(err?.message || 'สร้าง Service Area ไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const bootstrapAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bootOrgId) return;
    setBusy(true);
    setErrorMsg(null);
    setBootOtpAuthUrl(null);
    try {
      const res = await adminFetch(`/api/v1/network/platform/organizations/${bootOrgId}/bootstrap-admin`, {
        method: 'POST',
        body: JSON.stringify({
          username: bootUsername.trim(),
          password: bootPassword,
          displayName: bootDisplayName.trim(),
          phone: bootPhone.trim(),
          orgRole: 'ORG_ADMIN',
        }),
      });
      setBootOtpAuthUrl(res.otpauthUrl || null);
      setBootPassword('');
      setNotice(`สร้าง ORG_ADMIN "${res.member?.username}" เรียบร้อยแล้ว`);
    } catch (err: any) {
      setErrorMsg(err?.message || 'สร้าง ORG_ADMIN ไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 p-6">
      <div className="max-w-5xl mx-auto space-y-6">
        <header className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Building2 className="w-6 h-6 text-emerald-400" />
            <div>
              <h1 className="font-bold text-lg text-white">GOZIPP Public — Platform Control</h1>
              <p className="text-xs text-slate-400">จัดการองค์กรพันธมิตร, Service Area และ Kill Switch (`/api/v1/network/platform/*`)</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadOrgs()}
            className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold flex items-center gap-1"
          >
            <RefreshCw className="w-3.5 h-3.5" /> รีเฟรช
          </button>
        </header>

        {errorMsg && (
          <div className="bg-red-950/60 border border-red-500/40 text-red-200 rounded-xl p-3 text-xs flex justify-between">
            <span>{errorMsg}</span>
            <button type="button" onClick={() => setErrorMsg(null)}><X className="w-4 h-4" /></button>
          </div>
        )}

        {notice && (
          <div className="bg-emerald-950/60 border border-emerald-500/40 text-emerald-200 rounded-xl p-3 text-xs flex justify-between">
            <span className="flex items-center gap-1.5"><Check className="w-4 h-4 text-emerald-400" /> {notice}</span>
            <button type="button" onClick={() => setNotice(null)}><X className="w-4 h-4" /></button>
          </div>
        )}

        <section className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="font-bold text-sm text-white">Runtime Kill Switch (`NETWORK_PUBLIC_ENABLED`)</h2>
            <p className="text-xs text-slate-400">
              สถานะล่าสุด: {killSwitchState === null ? 'ยังไม่ได้ปรับในรอบนี้' : killSwitchState ? 'ENABLED' : 'DISABLED (503)'}
            </p>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void toggleKillSwitch(true)}
              className="px-4 py-2 rounded-xl bg-emerald-500 text-slate-950 font-bold text-xs"
            >
              เปิดใช้งาน Public Network
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void toggleKillSwitch(false)}
              className="px-4 py-2 rounded-xl bg-red-500/20 border border-red-500/40 text-red-300 font-bold text-xs"
            >
              ปิดฉุกเฉิน (Kill Switch)
            </button>
          </div>
        </section>

        <section className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
          <h2 className="font-bold text-sm text-white">รายการองค์กรพันธมิตร ({orgs.length})</h2>
          <div className="space-y-2 max-h-64 overflow-y-auto">
            {orgs.map((o) => (
              <div key={o.id} className="bg-slate-950 border border-slate-800 rounded-xl p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div>
                  <div className="font-bold text-white">{o.name} ({o.primary_domain})</div>
                  <div className="text-slate-400 font-mono text-[11px]">{o.id} • Status: {o.status}</div>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={busy || o.status === 'ACTIVE'}
                    onClick={() => void setOrgStatus(o.id, 'ACTIVE')}
                    className="px-3 py-1.5 rounded-lg bg-emerald-500/20 text-emerald-300 font-bold disabled:opacity-40"
                  >
                    Activate
                  </button>
                  <button
                    type="button"
                    disabled={busy || o.status === 'SUSPENDED'}
                    onClick={() => void setOrgStatus(o.id, 'SUSPENDED')}
                    className="px-3 py-1.5 rounded-lg bg-amber-500/20 text-amber-300 font-bold disabled:opacity-40"
                  >
                    Suspend
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>

        <div className="grid md:grid-cols-3 gap-4">
          <form onSubmit={createOrg} className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
            <h3 className="font-bold text-sm text-white flex items-center gap-1.5">
              <Plus className="w-4 h-4 text-emerald-400" /> เพิ่มองค์กรพันธมิตร
            </h3>
            <input
              placeholder="ชื่อโครงการ / อปท."
              value={orgName}
              onChange={(e) => setOrgName(e.target.value)}
              required
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs"
            />
            <select
              value={primaryDomain}
              onChange={(e) => setPrimaryDomain(e.target.value as any)}
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs"
            >
              <option value="RESIDENCE">RESIDENCE</option>
              <option value="COMMUNITY">COMMUNITY</option>
              <option value="HOSPITAL">HOSPITAL</option>
            </select>
            <button type="submit" disabled={busy} className="w-full py-2.5 rounded-xl bg-emerald-500 text-slate-950 font-bold text-xs">
              สร้างองค์กร
            </button>
          </form>

          <form onSubmit={createArea} className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2.5">
            <h3 className="font-bold text-sm text-white flex items-center gap-1.5">
              <MapPin className="w-4 h-4 text-emerald-400" /> สร้าง Service Area
            </h3>
            <select
              value={areaOrgId}
              onChange={(e) => setAreaOrgId(e.target.value)}
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs"
            >
              <option value="">เลือกองค์กร</option>
              {orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
            <input
              placeholder="ชื่อพื้นที่ให้บริการ"
              value={areaName}
              onChange={(e) => setAreaName(e.target.value)}
              required
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs"
            />
            <div className="grid grid-cols-2 gap-2">
              <input value={areaLat} onChange={(e) => setAreaLat(e.target.value)} placeholder="Lat" className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs" />
              <input value={areaLng} onChange={(e) => setAreaLng(e.target.value)} placeholder="Lng" className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs" />
            </div>
            <input
              type="number"
              min={100}
              value={areaRadius}
              onChange={(e) => setAreaRadius(Number(e.target.value) || 2000)}
              placeholder="Radius (m)"
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs"
            />
            <button type="submit" disabled={busy} className="w-full py-2.5 rounded-xl bg-emerald-500 text-slate-950 font-bold text-xs">
              สร้างพื้นที่บริการ
            </button>
          </form>

          <form onSubmit={bootstrapAdmin} className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2.5">
            <h3 className="font-bold text-sm text-white flex items-center gap-1.5">
              <Lock className="w-4 h-4 text-emerald-400" /> สร้าง ORG_ADMIN
            </h3>
            <select
              value={bootOrgId}
              onChange={(e) => setBootOrgId(e.target.value)}
              required
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs"
            >
              <option value="">เลือกองค์กร</option>
              {orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
            <input
              placeholder="Username (e.g. parkview.admin)"
              value={bootUsername}
              onChange={(e) => setBootUsername(e.target.value)}
              required
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs"
            />
            <input
              type="password"
              minLength={10}
              placeholder="Password (>= 10 ตัว)"
              value={bootPassword}
              onChange={(e) => setBootPassword(e.target.value)}
              required
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs"
            />
            <input
              placeholder="ชื่อ-สกุลเจ้าหน้าที่"
              value={bootDisplayName}
              onChange={(e) => setBootDisplayName(e.target.value)}
              required
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs"
            />
            <input
              placeholder="เบอร์โทร (08xxxxxxxx)"
              value={bootPhone}
              onChange={(e) => setBootPhone(e.target.value)}
              required
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs"
            />
            <button type="submit" disabled={busy} className="w-full py-2.5 rounded-xl bg-emerald-500 text-slate-950 font-bold text-xs">
              ออกบัญชี ORG_ADMIN
            </button>
            {bootOtpAuthUrl && (
              <div className="bg-slate-950 border border-emerald-500/40 rounded-xl p-2 text-[10px] font-mono break-all text-emerald-300 select-all">
                {bootOtpAuthUrl}
              </div>
            )}
          </form>
        </div>
      </div>
    </div>
  );
}

export default function AdminNetworkPage() {
  return (
    <AdminAuthGate>
      <NetworkPlatformControlInner />
    </AdminAuthGate>
  );
}
