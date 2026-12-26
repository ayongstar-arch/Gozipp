'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { adminFetch } from '@/lib/adminApi';
import { enableAdminDisasterPush } from '@/lib/disasterPush';
import { io, type Socket } from 'socket.io-client';
import {
  AlertTriangle,
  Bell,
  Building2,
  CheckCircle2,
  Loader2,
  MapPinned,
  RefreshCw,
  Siren,
  Users,
} from 'lucide-react';

type Tab = 'overview' | 'incidents' | 'alerts' | 'shelters' | 'teams';

interface Incident {
  id: string;
  category: string;
  incidentState: string;
  priority: string;
  affectedCount: number;
  addressText: string | null;
  createdAt: string;
}

interface Proposal {
  providerId: string;
  score: number;
  reasons?: string[];
}

interface AlertItem {
  id: string;
  category: string;
  title: string;
  status: string;
  confidence: string;
  published_at?: string | null;
}

interface Shelter {
  id: string;
  name: string;
  kind: string;
  status: string;
  capacity: number | null;
  occupancy: number | null;
}

interface Hazard {
  id: string;
  kind: string;
  severity: number;
  passable: boolean;
  sourceName: string;
}

interface AvailableProvider {
  provider_id: string;
  status: string;
  capability?: string | null;
}

const INCIDENT_CATEGORIES = [
  'EMERGENCY_EVACUATION', 'TRAPPED_PERSON', 'ELDERLY_DISABILITY', 'MEDICAL_TRANSPORT',
  'FOOD_WATER', 'RELIEF_SUPPLIES', 'FLOOD_INFORMATION',
];
const PRIORITIES = ['P1', 'P2', 'P3', 'P4'];
const VERIFIED_SOURCES = ['PHONE_CALL', 'FIELD_TEAM', 'SHELTER_CHECKIN', 'WALK_IN'];
const CLOSE_OUTCOMES = ['RESOLVED', 'UNABLE_TO_COMPLETE'];
const ALERT_CATEGORIES = [
  'FLOOD_WARNING', 'EVACUATION_NOTICE', 'ROAD_CLOSURE', 'SHELTER_INFORMATION',
  'RELIEF_DISTRIBUTION', 'COMMUNITY_ANNOUNCEMENT', 'SITUATION_UPDATE',
];
const ALERT_CONFIDENCE = ['OFFICIAL', 'VERIFIED', 'FIELD_REPORT', 'UNVERIFIED'];
const ALERT_PUBLISHER_KINDS = ['ORG', 'AUTHORITY', 'SYSTEM'];
const SHELTER_KINDS = ['SHELTER', 'RELIEF_POINT', 'MEDICAL_POST'];
const SHELTER_STATUSES = ['OPEN', 'FULL', 'CLOSED'];
const HAZARD_KINDS = ['FLOOD', 'DANGER', 'RESTRICTED', 'ROAD_CLOSED'];
const HAZARD_SOURCE_KINDS = ['OFFICIAL', 'FIELD_TEAM', 'DISPATCHER', 'ADAPTER'];
const CAPABILITIES = [
  'GENERAL_SUPPORT', 'RELIEF_DELIVERY', 'GROUND_TRANSPORT',
  'BOAT_EVACUATION', 'WATER_RESCUE', 'MEDICAL_SUPPORT',
];

const inputCls =
  'w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none';
const btnCls =
  'inline-flex items-center gap-2 rounded-lg bg-cyan-600 px-3 py-2 text-sm font-medium text-white hover:bg-cyan-500 disabled:opacity-50';

export default function DisasterCenter() {
  const [tab, setTab] = useState<Tab>('overview');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [overview, setOverview] = useState<any>(null);
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const [shelters, setShelters] = useState<Shelter[]>([]);
  const [hazards, setHazards] = useState<Hazard[]>([]);
  const [providers, setProviders] = useState<AvailableProvider[]>([]);

  const [selectedIncident, setSelectedIncident] = useState<Incident | null>(null);
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [overrideReason, setOverrideReason] = useState('');

  const [inbox, setInbox] = useState<{ items: any[]; unread: number }>({ items: [], unread: 0 });
  const [inboxOpen, setInboxOpen] = useState(false);
  const [pushState, setPushState] = useState<'idle' | 'enabled' | 'denied' | 'unsupported' | 'failed'>(
    'idle',
  );
  const socketRef = useRef<Socket | null>(null);

  const loadInbox = useCallback(async () => {
    try {
      setInbox(await adminFetch('/api/v1/admin/disaster/notifications'));
    } catch {
      // The inbox is an aid, never a reason to block the console.
    }
  }, []);

  useEffect(() => {
    void loadInbox();
  }, [loadInbox]);

  const load = useCallback(async (which: Tab) => {
    setLoading(true);
    setError(null);
    try {
      if (which === 'overview') setOverview(await adminFetch('/api/v1/admin/disaster/overview'));
      if (which === 'incidents') setIncidents(await adminFetch('/api/v1/admin/disaster/incidents'));
      if (which === 'alerts') setAlerts(await adminFetch('/api/v1/admin/disaster/alerts'));
      if (which === 'shelters') {
        const [s, h] = await Promise.all([
          adminFetch<Shelter[]>('/api/v1/admin/disaster/shelters'),
          adminFetch<Hazard[]>('/api/v1/admin/disaster/hazards'),
        ]);
        setShelters(s);
        setHazards(h);
      }
      if (which === 'teams') setProviders(await adminFetch('/api/v1/admin/disaster/providers/available'));
    } catch (err: any) {
      setError(err?.message || 'โหลดข้อมูลไม่สำเร็จ');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load(tab);
  }, [tab, load]);

  /**
   * Live desk feed: the `/disaster` namespace puts an admin token in the
   * `disaster:admin` room, so a new incident or a team's answer shows up
   * without pressing refresh. Socket is the instant signal; the inbox below is
   * what survives a closed laptop.
   */
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const wsBase = process.env.NEXT_PUBLIC_SOCKET_URL || process.env.NEXT_PUBLIC_API_URL || '';
    const socket = io(`${wsBase}/disaster`, {
      withCredentials: true,
      transports: ['websocket', 'polling'],
    });
    socketRef.current = socket;

    const onDisasterEvent = () => {
      void loadInbox();
      load(tab);
    };
    for (const event of [
      'DISASTER_INCIDENT_CREATED',
      'DISASTER_INCIDENT_UPDATED',
      'DISASTER_OFFER_ACCEPTED',
      'DISASTER_OFFER_DECLINED',
      'DISASTER_SAFETY_UNCONFIRMED',
      'DISASTER_ALERT_PUBLISHED',
      'DISASTER_TEAM_AVAILABILITY',
    ]) {
      socket.on(event, onDisasterEvent);
    }

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [load, loadInbox, tab]);

  const markInboxRead = async () => {
    try {
      await adminFetch('/api/v1/admin/disaster/notifications/read-all', { method: 'POST' });
      await loadInbox();
    } catch {
      // ignore
    }
  };

  const run = async (fn: () => Promise<any>, message: string) => {
    setError(null);
    setNotice(null);
    try {
      await fn();
      setNotice(message);
      await load(tab);
    } catch (err: any) {
      setError(err?.message || 'ดำเนินการไม่สำเร็จ');
    }
  };

  const verifyIncident = (incident: Incident, verifiedSource: string, priority: string) =>
    run(
      () =>
        adminFetch(`/api/v1/admin/disaster/incidents/${incident.id}/verify`, {
          method: 'POST',
          body: JSON.stringify({ verifiedSource, priority }),
        }),
      'ยืนยันเหตุเรียบร้อย',
    );

  const loadProposals = async (incident: Incident) => {
    setSelectedIncident(incident);
    setProposals([]);
    try {
      const res = await adminFetch<{ candidates: Proposal[] }>(
        `/api/v1/admin/disaster/incidents/${incident.id}/proposals`,
      );
      setProposals(res.candidates || []);
    } catch (err: any) {
      setError(err?.message || 'โหลดข้อเสนอทีมไม่สำเร็จ');
    }
  };

  const assign = (incident: Incident, providerId: string) =>
    run(
      () =>
        adminFetch(`/api/v1/admin/disaster/incidents/${incident.id}/assign`, {
          method: 'POST',
          body: JSON.stringify({
            providerId,
            overrideReason: overrideReason.trim() ? overrideReason.trim() : undefined,
          }),
        }),
      'มอบหมายทีมเรียบร้อย',
    );

  const closeIncident = (incident: Incident, outcome: string, proofNote: string) =>
    run(
      () =>
        adminFetch(`/api/v1/admin/disaster/incidents/${incident.id}/close`, {
          method: 'POST',
          body: JSON.stringify({ outcome, proofNote }),
        }),
      'ปิดเหตุเรียบร้อย',
    );

  const tabs: Array<{ id: Tab; label: string; icon: React.ElementType }> = [
    { id: 'overview', label: 'ภาพรวม', icon: MapPinned },
    { id: 'incidents', label: 'เหตุที่ขอความช่วยเหลือ', icon: Siren },
    { id: 'alerts', label: 'ประกาศภัย', icon: AlertTriangle },
    { id: 'shelters', label: 'ที่พักพิง & พื้นที่เสี่ยง', icon: Building2 },
    { id: 'teams', label: 'ทีมพร้อมออกปฏิบัติ', icon: Users },
  ];

  return (
    <div className="p-4 sm:p-6 space-y-4 sm:space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-100">ศูนย์ภัยพิบัติ & ช่วยเหลือ (DAR)</h1>
          <p className="text-sm text-slate-400">
            ตรวจรับเหตุ มอบหมายทีม ประกาศภัย และจัดการที่พักพิง — เฉพาะเจ้าหน้าที่เท่านั้น
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-200 hover:bg-slate-800"
            onClick={async () => {
              const result = await enableAdminDisasterPush();
              setPushState(result);
              setNotice(
                result === 'enabled'
                  ? 'เปิดแจ้งเตือนปิดแท็บแล้ว ศูนย์จะได้รับแจ้งเตือนแม้ไม่มีแท็บเปิดอยู่'
                  : result === 'denied'
                    ? 'ไม่ได้รับอนุญาตการแจ้งเตือนจากเบราว์เซอร์'
                    : result === 'unsupported'
                      ? 'เบราว์เซอร์นี้ไม่รองรับ Web Push'
                      : 'เปิดแจ้งเตือนไม่สำเร็จ',
              );
            }}
          >
            {pushState === 'enabled' ? 'Push เปิดแล้ว' : 'เปิด Push'}
          </button>
          <button
            className="relative rounded-lg border border-slate-700 bg-slate-900 p-2 text-slate-200 hover:bg-slate-800"
            onClick={() => setInboxOpen((open) => !open)}
            aria-label="การแจ้งเตือนศูนย์ภัยพิบัติ"
          >
            <Bell className="h-4 w-4" />
            {inbox.unread > 0 && (
              <span className="absolute -right-1 -top-1 rounded-full bg-rose-600 px-1.5 text-[10px] font-semibold text-white">
                {inbox.unread}
              </span>
            )}
          </button>
          <button className={btnCls} onClick={() => load(tab)} disabled={loading}>
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            รีเฟรช
          </button>
        </div>
      </header>

      {inboxOpen && (
        <section className="rounded-xl border border-slate-800 bg-slate-900 p-4">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-100">การแจ้งเตือนศูนย์ภัยพิบัติ</h2>
            {inbox.unread > 0 && (
              <button className="text-xs text-cyan-300 underline" onClick={() => void markInboxRead()}>
                อ่านทั้งหมด
              </button>
            )}
          </div>
          {inbox.items.length === 0 && <p className="text-xs text-slate-500">ยังไม่มีการแจ้งเตือน</p>}
          <ul className="divide-y divide-slate-800">
            {inbox.items.slice(0, 20).map((item) => (
              <li key={item.id} className="py-2">
                <p className={`text-sm ${item.readAt ? 'text-slate-400' : 'font-medium text-slate-100'}`}>
                  {item.title}
                </p>
                <p className="text-xs text-slate-400">{item.body}</p>
                <p className="text-[10px] text-slate-500">
                  {new Date(item.createdAt).toLocaleString('th-TH')}
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}

      {error && <div className="rounded-lg border border-rose-800 bg-rose-950/60 px-4 py-3 text-sm text-rose-200">{error}</div>}
      {notice && <div className="rounded-lg border border-emerald-800 bg-emerald-950/60 px-4 py-3 text-sm text-emerald-200">{notice}</div>}

      <nav className="flex flex-wrap gap-2">
        {tabs.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            className={`inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm ${
              tab === id ? 'bg-cyan-600 text-white' : 'bg-slate-900 text-slate-300 hover:bg-slate-800'
            }`}
          >
            <Icon className="h-4 w-4" />
            {label}
          </button>
        ))}
      </nav>

      {tab === 'overview' && (
        <section className="grid gap-4 sm:grid-cols-3">
          {overview
            ? Object.entries(overview.counters || {}).map(([key, value]) => (
                <div key={key} className="rounded-xl border border-slate-800 bg-slate-900 p-4">
                  <p className="text-xs uppercase tracking-wide text-slate-400">{key}</p>
                  <p className="mt-1 text-2xl font-semibold text-slate-100">{String(value)}</p>
                </div>
              ))
            : !loading && <p className="text-sm text-slate-400">ไม่มีข้อมูลภาพรวม</p>}
        </section>
      )}

      {tab === 'incidents' && (
        <section className="space-y-4">
          {incidents.length === 0 && !loading && (
            <p className="text-sm text-slate-400">ยังไม่มีเหตุในระบบ</p>
          )}
          {incidents.map((incident) => (
            <article key={incident.id} className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="font-semibold text-slate-100">
                    {incident.category} · {incident.priority}
                  </p>
                  <p className="text-xs text-slate-400">
                    {incident.incidentState} · ผู้ได้รับผลกระทบ {incident.affectedCount} คน
                    {incident.addressText ? ` · ${incident.addressText}` : ''}
                  </p>
                </div>
                <button className={btnCls} onClick={() => loadProposals(incident)}>
                  ดูทีมที่แนะนำ
                </button>
              </div>

              <div className="grid gap-3 md:grid-cols-3">
                <VerifyForm onSubmit={(source, priority) => verifyIncident(incident, source, priority)} />
                <CloseForm onSubmit={(outcome, proof) => closeIncident(incident, outcome, proof)} />
                <div className="rounded-lg border border-slate-800 bg-slate-950 p-3">
                  <p className="mb-2 text-xs font-medium text-slate-300">เหตุผลกำกับ (ถ้าเลือกทีมที่ระบบไม่ได้จัดอันดับ 1)</p>
                  <input
                    className={inputCls}
                    value={overrideReason}
                    onChange={(e) => setOverrideReason(e.target.value)}
                    placeholder="ระบุเหตุผลการ override"
                  />
                </div>
              </div>

              {selectedIncident?.id === incident.id && (
                <div className="rounded-lg border border-slate-800 bg-slate-950 p-3">
                  <p className="mb-2 text-xs font-medium text-slate-300">ทีมที่แนะนำ (ตามคะแนน)</p>
                  {proposals.length === 0 && <p className="text-xs text-slate-500">ไม่มีทีมที่ผ่านเงื่อนไข</p>}
                  <div className="space-y-2">
                    {proposals.map((proposal) => (
                      <div key={proposal.providerId} className="flex items-center justify-between gap-2 text-sm">
                        <span className="text-slate-200">
                          {proposal.providerId} · คะแนน {proposal.score}
                        </span>
                        <button className={btnCls} onClick={() => assign(incident, proposal.providerId)}>
                          มอบหมาย
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </article>
          ))}
        </section>
      )}

      {tab === 'alerts' && (
        <section className="grid gap-4 lg:grid-cols-2">
          <AlertForm
            onCreated={() => {
              setNotice('สร้างประกาศแล้ว (สถานะ DRAFT)');
              load('alerts');
            }}
            onError={setError}
          />
          <div className="space-y-3">
            {alerts.length === 0 && !loading && <p className="text-sm text-slate-400">ยังไม่มีประกาศ</p>}
            {alerts.map((alert) => (
              <article key={alert.id} className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="font-semibold text-slate-100">{alert.title}</p>
                  <span className="rounded-full bg-slate-800 px-2 py-0.5 text-xs text-slate-300">{alert.status}</span>
                </div>
                <p className="text-xs text-slate-400">
                  {alert.category} · {alert.confidence}
                </p>
                {alert.status === 'DRAFT' && (
                  <button
                    className={btnCls}
                    onClick={() =>
                      run(
                        () =>
                          adminFetch(`/api/v1/admin/disaster/alerts/${alert.id}/publish`, { method: 'POST' }),
                        'เผยแพร่ประกาศแล้ว',
                      )
                    }
                  >
                    <CheckCircle2 className="h-4 w-4" />
                    เผยแพร่
                  </button>
                )}
              </article>
            ))}
          </div>
        </section>
      )}

      {tab === 'shelters' && (
        <section className="grid gap-4 lg:grid-cols-2">
          <ShelterForm
            onCreated={() => {
              setNotice('เพิ่มที่พักพิงแล้ว');
              load('shelters');
            }}
            onError={setError}
          />
          <div className="space-y-3">
            {shelters.map((shelter) => (
              <article key={shelter.id} className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="font-semibold text-slate-100">{shelter.name}</p>
                  <span className="rounded-full bg-slate-800 px-2 py-0.5 text-xs text-slate-300">
                    {shelter.kind} · {shelter.status}
                  </span>
                </div>
                <p className="text-xs text-slate-400">
                  ความจุ {shelter.capacity ?? '-'} · ใช้อยู่ {shelter.occupancy ?? '-'}
                </p>
                <ShelterStatusForm
                  onSubmit={(status, occupancy) =>
                    run(
                      () =>
                        adminFetch(`/api/v1/admin/disaster/shelters/${shelter.id}/status`, {
                          method: 'POST',
                          body: JSON.stringify({ status, occupancy }),
                        }),
                      'อัปเดตสถานะที่พักพิงแล้ว',
                    )
                  }
                />
              </article>
            ))}
          </div>
          <div className="lg:col-span-2 space-y-3">
            <h2 className="text-lg font-semibold text-slate-100">พื้นที่เสี่ยง / ถนนปิด</h2>
            <HazardForm
              onCreated={() => {
                setNotice('เพิ่มพื้นที่เสี่ยงแล้ว');
                load('shelters');
              }}
              onError={setError}
            />
            {hazards.map((hazard) => (
              <div key={hazard.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900 px-4 py-3 text-sm">
                <span className="text-slate-200">
                  {hazard.kind} · ระดับ {hazard.severity} · {hazard.passable ? 'ผ่านได้' : 'ผ่านไม่ได้'}
                </span>
                <span className="text-xs text-slate-400">ที่มา: {hazard.sourceName}</span>
              </div>
            ))}
          </div>
        </section>
      )}

      {tab === 'teams' && (
        <section className="space-y-3">
          {providers.length === 0 && !loading && (
            <p className="text-sm text-slate-400">ยังไม่มีทีมที่พร้อมออกปฏิบัติ</p>
          )}
          {providers.map((provider) => (
            <ProviderCard key={provider.provider_id} provider={provider} onError={setError} />
          ))}
        </section>
      )}
    </div>
  );
}

/* ------------------------------------------------------------- subforms */

function VerifyForm({ onSubmit }: { onSubmit: (source: string, priority: string) => void }) {
  const [source, setSource] = useState(VERIFIED_SOURCES[0]);
  const [priority, setPriority] = useState('P3');
  return (
    <div className="rounded-lg border border-slate-800 bg-slate-950 p-3 space-y-2">
      <p className="text-xs font-medium text-slate-300">ตรวจรับเหตุ</p>
      <select className={inputCls} value={source} onChange={(e) => setSource(e.target.value)}>
        {VERIFIED_SOURCES.map((s) => <option key={s} value={s}>{s}</option>)}
      </select>
      <select className={inputCls} value={priority} onChange={(e) => setPriority(e.target.value)}>
        {PRIORITIES.map((p) => <option key={p} value={p}>{p}</option>)}
      </select>
      <button className={btnCls} onClick={() => onSubmit(source, priority)}>ยืนยันเหตุ</button>
    </div>
  );
}

function CloseForm({ onSubmit }: { onSubmit: (outcome: string, proof: string) => void }) {
  const [outcome, setOutcome] = useState(CLOSE_OUTCOMES[0]);
  const [proof, setProof] = useState('');
  return (
    <div className="rounded-lg border border-slate-800 bg-slate-950 p-3 space-y-2">
      <p className="text-xs font-medium text-slate-300">ปิดเหตุ (ต้องมีหลักฐานผลลัพธ์)</p>
      <select className={inputCls} value={outcome} onChange={(e) => setOutcome(e.target.value)}>
        {CLOSE_OUTCOMES.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
      <input className={inputCls} value={proof} onChange={(e) => setProof(e.target.value)} placeholder="หลักฐาน/หมายเหตุผลลัพธ์" />
      <button className={btnCls} disabled={proof.trim().length < 5} onClick={() => onSubmit(outcome, proof)}>
        ปิดเหตุ
      </button>
    </div>
  );
}

function AlertForm({ onCreated, onError }: { onCreated: () => void; onError: (message: string) => void }) {
  const [form, setForm] = useState({
    category: ALERT_CATEGORIES[0],
    title: '',
    body: '',
    publisherKind: ALERT_PUBLISHER_KINDS[0],
    confidence: 'VERIFIED',
    isPublic: true,
  });
  const submit = async () => {
    try {
      await adminFetch('/api/v1/admin/disaster/alerts', { method: 'POST', body: JSON.stringify(form) });
      setForm({ ...form, title: '', body: '' });
      onCreated();
    } catch (err: any) {
      onError(err?.message || 'สร้างประกาศไม่สำเร็จ');
    }
  };
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-2">
      <h2 className="font-semibold text-slate-100">สร้างประกาศภัย</h2>
      <select className={inputCls} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
        {ALERT_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
      </select>
      <input className={inputCls} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="หัวข้อประกาศ" />
      <textarea className={inputCls} rows={4} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} placeholder="รายละเอียด" />
      <div className="grid gap-2 sm:grid-cols-2">
        <select className={inputCls} value={form.publisherKind} onChange={(e) => setForm({ ...form, publisherKind: e.target.value })}>
          {ALERT_PUBLISHER_KINDS.map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
        <select className={inputCls} value={form.confidence} onChange={(e) => setForm({ ...form, confidence: e.target.value })}>
          {ALERT_CONFIDENCE.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      </div>
      <label className="flex items-center gap-2 text-sm text-slate-300">
        <input type="checkbox" checked={form.isPublic} onChange={(e) => setForm({ ...form, isPublic: e.target.checked })} />
        เผยแพร่ต่อสาธารณะ
      </label>
      <button className={btnCls} disabled={form.title.trim().length < 3 || form.body.trim().length < 3} onClick={submit}>
        บันทึกเป็น DRAFT
      </button>
    </div>
  );
}

function ShelterForm({ onCreated, onError }: { onCreated: () => void; onError: (message: string) => void }) {
  const [form, setForm] = useState({
    kind: SHELTER_KINDS[0], name: '', lat: '13.7563', lng: '100.5018', capacity: '',
  });
  const submit = async () => {
    try {
      await adminFetch('/api/v1/admin/disaster/shelters', {
        method: 'POST',
        body: JSON.stringify({
          kind: form.kind,
          name: form.name,
          lat: Number(form.lat),
          lng: Number(form.lng),
          capacity: form.capacity ? Number(form.capacity) : undefined,
        }),
      });
      setForm({ ...form, name: '', capacity: '' });
      onCreated();
    } catch (err: any) {
      onError(err?.message || 'เพิ่มที่พักพิงไม่สำเร็จ');
    }
  };
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-2">
      <h2 className="font-semibold text-slate-100">เพิ่มที่พักพิง / จุดแจกจ่าย</h2>
      <select className={inputCls} value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
        {SHELTER_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
      </select>
      <input className={inputCls} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="ชื่อสถานที่" />
      <div className="grid gap-2 sm:grid-cols-3">
        <input className={inputCls} value={form.lat} onChange={(e) => setForm({ ...form, lat: e.target.value })} placeholder="lat" />
        <input className={inputCls} value={form.lng} onChange={(e) => setForm({ ...form, lng: e.target.value })} placeholder="lng" />
        <input className={inputCls} value={form.capacity} onChange={(e) => setForm({ ...form, capacity: e.target.value })} placeholder="capacity" />
      </div>
      <button className={btnCls} disabled={form.name.trim().length < 2} onClick={submit}>เพิ่มสถานที่</button>
    </div>
  );
}

function ShelterStatusForm({ onSubmit }: { onSubmit: (status: string, occupancy?: number) => void }) {
  const [status, setStatus] = useState(SHELTER_STATUSES[0]);
  const [occupancy, setOccupancy] = useState('');
  return (
    <div className="flex flex-wrap items-center gap-2">
      <select className={inputCls + ' max-w-[9rem]'} value={status} onChange={(e) => setStatus(e.target.value)}>
        {SHELTER_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
      </select>
      <input
        className={inputCls + ' max-w-[8rem]'}
        value={occupancy}
        onChange={(e) => setOccupancy(e.target.value)}
        placeholder="จำนวนคน"
      />
      <button
        className={btnCls}
        onClick={() => onSubmit(status, occupancy ? Number(occupancy) : undefined)}
      >
        อัปเดต
      </button>
    </div>
  );
}

function HazardForm({ onCreated, onError }: { onCreated: () => void; onError: (message: string) => void }) {
  const [form, setForm] = useState({
    kind: HAZARD_KINDS[0], lat: '13.7563', lng: '100.5018', radiusMeters: '500',
    severity: '2', sourceName: 'ศูนย์ปฏิบัติการ', sourceKind: HAZARD_SOURCE_KINDS[2],
  });
  const submit = async () => {
    try {
      await adminFetch('/api/v1/admin/disaster/hazards', {
        method: 'POST',
        body: JSON.stringify({
          ...form,
          lat: Number(form.lat),
          lng: Number(form.lng),
          radiusMeters: Number(form.radiusMeters),
          severity: Number(form.severity),
        }),
      });
      onCreated();
    } catch (err: any) {
      onError(err?.message || 'เพิ่มพื้นที่เสี่ยงไม่สำเร็จ');
    }
  };
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-2">
      <div className="grid gap-2 sm:grid-cols-4">
        <select className={inputCls} value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
          {HAZARD_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
        </select>
        <input className={inputCls} value={form.lat} onChange={(e) => setForm({ ...form, lat: e.target.value })} placeholder="lat" />
        <input className={inputCls} value={form.lng} onChange={(e) => setForm({ ...form, lng: e.target.value })} placeholder="lng" />
        <input className={inputCls} value={form.radiusMeters} onChange={(e) => setForm({ ...form, radiusMeters: e.target.value })} placeholder="รัศมี (ม.)" />
      </div>
      <div className="grid gap-2 sm:grid-cols-3">
        <select className={inputCls} value={form.sourceKind} onChange={(e) => setForm({ ...form, sourceKind: e.target.value })}>
          {HAZARD_SOURCE_KINDS.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <input className={inputCls} value={form.sourceName} onChange={(e) => setForm({ ...form, sourceName: e.target.value })} placeholder="แหล่งข้อมูล" />
        <select className={inputCls} value={form.severity} onChange={(e) => setForm({ ...form, severity: e.target.value })}>
          {['1', '2', '3'].map((s) => <option key={s} value={s}>ระดับ {s}</option>)}
        </select>
      </div>
      <button className={btnCls} disabled={form.sourceName.trim().length < 2} onClick={submit}>เพิ่มพื้นที่เสี่ยง</button>
    </div>
  );
}

function ProviderCard({ provider, onError }: { provider: AvailableProvider; onError: (message: string) => void }) {
  const [capability, setCapability] = useState(CAPABILITIES[0]);
  const [certificateRef, setCertificateRef] = useState('');
  const [caps, setCaps] = useState<any[]>([]);

  const loadCaps = useCallback(async () => {
    try {
      setCaps(await adminFetch(`/api/v1/admin/disaster/providers/${provider.provider_id}/capabilities`));
    } catch (err: any) {
      onError(err?.message || 'โหลดศักยภาพทีมไม่สำเร็จ');
    }
  }, [provider.provider_id, onError]);

  useEffect(() => {
    loadCaps();
  }, [loadCaps]);

  const approve = async () => {
    try {
      await adminFetch(`/api/v1/admin/disaster/providers/${provider.provider_id}/capabilities`, {
        method: 'POST',
        body: JSON.stringify({
          capability,
          status: 'ACTIVE',
          certificateRef: certificateRef || undefined,
        }),
      });
      setCertificateRef('');
      await loadCaps();
    } catch (err: any) {
      onError(err?.message || 'อนุมัติศักยภาพไม่สำเร็จ');
    }
  };

  return (
    <article className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-semibold text-slate-100">{provider.provider_id}</p>
        <span className="rounded-full bg-slate-800 px-2 py-0.5 text-xs text-slate-300">{provider.status}</span>
      </div>
      <div className="flex flex-wrap gap-1">
        {caps.length === 0 && <span className="text-xs text-slate-500">ยังไม่มีศักยภาพที่อนุมัติ</span>}
        {caps.map((cap) => (
          <span key={cap.capability} className="rounded-full bg-cyan-950 px-2 py-0.5 text-xs text-cyan-200">
            {cap.capability} · {cap.status}
          </span>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <select className={inputCls + ' max-w-[13rem]'} value={capability} onChange={(e) => setCapability(e.target.value)}>
          {CAPABILITIES.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <input
          className={inputCls + ' max-w-[13rem]'}
          value={certificateRef}
          onChange={(e) => setCertificateRef(e.target.value)}
          placeholder="เลขใบรับรอง / อ้างอิง"
        />
        <button className={btnCls} onClick={approve}>อนุมัติ ACTIVE</button>
      </div>
    </article>
  );
}
