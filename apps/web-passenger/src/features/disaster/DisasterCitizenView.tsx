'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { io, type Socket } from 'socket.io-client';
import {
  AlertTriangle,
  Bell,
  Check,
  Clock,
  Loader2,
  MapPin,
  RefreshCw,
  Siren,
} from 'lucide-react';
import { apiFetch, ApiError } from '@/services/api';
import { enableDisasterPush } from '@/lib/disasterPush';

/** DAR citizen surface: file a request, watch its state, read verified alerts. */

const CATEGORIES: Array<{ value: string; label: string }> = [
  { value: 'EMERGENCY_EVACUATION', label: 'อพยพฉุกเฉิน' },
  { value: 'TRAPPED_PERSON', label: 'มีคนติดอยู่ในพื้นที่' },
  { value: 'ELDERLY_DISABILITY', label: 'ผู้สูงอายุ / ผู้พิการ' },
  { value: 'MEDICAL_TRANSPORT', label: 'ขนย้ายผู้ป่วย / การแพทย์' },
  { value: 'FOOD_WATER', label: 'อาหารและน้ำดื่ม' },
  { value: 'RELIEF_SUPPLIES', label: 'สิ่งของยังชีพ' },
  { value: 'FLOOD_INFORMATION', label: 'แจ้งข้อมูลน้ำท่วม' },
];

const STATE_LABELS: Record<string, string> = {
  NEW: 'รับเรื่องแล้ว รอตรวจสอบ',
  VERIFIED: 'เจ้าหน้าที่ตรวจสอบแล้ว',
  ASSIGNED: 'มอบหมายทีมแล้ว',
  EN_ROUTE: 'ทีมกำลังเดินทาง',
  IN_PROGRESS: 'ทีมถึงพื้นที่แล้ว',
  COMPLETED: 'ช่วยเหลือสำเร็จ',
  CLOSED: 'ปิดเหตุแล้ว',
  REFERRED: 'ส่งต่อหน่วยงานที่เกี่ยวข้อง',
  CANCELLED: 'ยกเลิกแล้ว',
  ABORTED: 'ทีมยุติภารกิจ',
};

const PRIORITY_COLORS: Record<string, string> = {
  P1: 'bg-rose-600',
  P2: 'bg-orange-500',
  P3: 'bg-amber-500',
  P4: 'bg-slate-500',
};

interface Incident {
  id: string;
  category: string;
  incidentState: string;
  priority: string;
  affectedCount: number;
  addressText: string | null;
  createdAt: string;
}

interface AlertItem {
  id: string;
  category: string;
  title: string;
  body: string;
  confidence: string;
  publishedAt: string | null;
}

interface Notification {
  id: string;
  type: string;
  title: string;
  body: string;
  createdAt: string;
  readAt: string | null;
}

const card = 'rounded-2xl border border-slate-200 bg-white p-4 shadow-sm';
const input =
  'w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:border-cyan-500 focus:outline-none';
const button =
  'inline-flex items-center justify-center gap-2 rounded-xl bg-cyan-600 px-4 py-2 text-sm font-medium text-white hover:bg-cyan-500 disabled:opacity-50';

export default function DisasterCitizenView() {
  const [authed, setAuthed] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [unread, setUnread] = useState(0);
  const [bellOpen, setBellOpen] = useState(false);
  const [pushState, setPushState] = useState<'idle' | 'enabled' | 'denied' | 'unsupported' | 'failed'>(
    'idle',
  );

  const socketRef = useRef<Socket | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [requests, alertFeed, inbox] = await Promise.all([
        apiFetch<Incident[]>('/api/v1/disaster/me/requests'),
        apiFetch<AlertItem[]>('/api/v1/disaster/me/alerts?limit=20'),
        apiFetch<{ items: Notification[]; unread: number }>('/api/v1/disaster/me/notifications'),
      ]);
      setIncidents(requests);
      setAlerts(alertFeed);
      setNotifications(inbox.items ?? []);
      setUnread(inbox.unread ?? 0);
      setAuthed(true);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) setAuthed(false);
      else setError(err instanceof Error ? err.message : 'โหลดข้อมูลไม่สำเร็จ');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Live updates: the citizen room only ever carries this user's own events.
  useEffect(() => {
    if (!authed || typeof window === 'undefined') return;
    const wsBase = process.env.NEXT_PUBLIC_SOCKET_URL || process.env.NEXT_PUBLIC_API_URL || '';
    const socket = io(`${wsBase}/disaster`, {
      withCredentials: true,
      transports: ['websocket', 'polling'],
    });
    socketRef.current = socket;

    const refresh = () => void loadAll();
    socket.on('DISASTER_INCIDENT_ACKNOWLEDGED', refresh);
    socket.on('DISASTER_INCIDENT_UPDATED', refresh);
    socket.on('DISASTER_ALERT_PUBLISHED', refresh);

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [authed, loadAll]);

  const markAllRead = async () => {
    await apiFetch('/api/v1/disaster/me/notifications/read-all', { method: 'POST' });
    setUnread(0);
    setNotifications((prev) => prev.map((n) => ({ ...n, readAt: n.readAt ?? new Date().toISOString() })));
  };

  if (!authed) {
    return (
      <div className="mx-auto max-w-lg p-6 text-center">
        <Siren className="mx-auto mb-3 h-10 w-10 text-rose-500" />
        <h1 className="text-xl font-bold">ศูนย์ขอความช่วยเหลือภัยพิบัติ</h1>
        <p className="mt-2 text-sm text-slate-600">
          กรุณาเข้าสู่ระบบผู้โดยสารก่อนยื่นคำขอความช่วยเหลือ เพื่อให้เจ้าหน้าที่ติดต่อกลับได้
        </p>
        <Link href="/passenger" className={`${button} mt-4`}>
          ไปหน้าเข้าสู่ระบบ
        </Link>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl space-y-4 p-4 pb-24">
      <header className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">ขอความช่วยเหลือภัยพิบัติ</h1>
          <p className="text-xs text-slate-500">GOZIPP ช่วยเหลือสาธารณประโยชน์ · ไม่มีค่าใช้จ่าย</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            className="rounded-full border border-slate-300 px-3 py-2 text-xs"
            onClick={async () => {
              const result = await enableDisasterPush('USER');
              setPushState(result);
              setNotice(
                result === 'enabled'
                  ? 'เปิดแจ้งเตือนบนอุปกรณ์นี้แล้ว แม้ปิดแอปก็จะได้รับแจ้งเตือน'
                  : result === 'denied'
                    ? 'คุณไม่อนุญาตการแจ้งเตือน เปิดได้จากตั้งค่าเบราว์เซอร์'
                    : result === 'unsupported'
                      ? 'เบราว์เซอร์นี้ไม่รองรับการแจ้งเตือนแบบปิดแอป'
                      : 'เปิดแจ้งเตือนไม่สำเร็จ กรุณาลองใหม่',
              );
            }}
          >
            {pushState === 'enabled' ? 'เปิดแจ้งเตือนแล้ว' : 'เปิดแจ้งเตือน'}
          </button>
          <button
            className="relative rounded-full border border-slate-300 p-2"
            onClick={() => setBellOpen((open) => !open)}
            aria-label="การแจ้งเตือน"
          >
            <Bell className="h-5 w-5" />
            {unread > 0 && (
              <span className="absolute -right-1 -top-1 rounded-full bg-rose-600 px-1.5 text-[10px] font-semibold text-white">
                {unread}
              </span>
            )}
          </button>
          <button className="rounded-full border border-slate-300 p-2" onClick={() => void loadAll()} aria-label="รีเฟรช">
            {loading ? <Loader2 className="h-5 w-5 animate-spin" /> : <RefreshCw className="h-5 w-5" />}
          </button>
        </div>
      </header>

      {error && (
        <div className="rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</div>
      )}
      {notice && (
        <div className="rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-700">
          {notice}
        </div>
      )}

      {bellOpen && (
        <section className={card}>
          <div className="mb-2 flex items-center justify-between">
            <h2 className="font-semibold">การแจ้งเตือน</h2>
            {unread > 0 && (
              <button className="text-xs text-cyan-700 underline" onClick={() => void markAllRead()}>
                อ่านทั้งหมด
              </button>
            )}
          </div>
          {notifications.length === 0 && <p className="text-sm text-slate-500">ยังไม่มีการแจ้งเตือน</p>}
          <ul className="divide-y divide-slate-100">
            {notifications.map((item) => (
              <li key={item.id} className="py-2">
                <p className={`text-sm ${item.readAt ? 'text-slate-500' : 'font-medium text-slate-900'}`}>
                  {item.title}
                </p>
                <p className="text-xs text-slate-500">{item.body}</p>
                <p className="text-[10px] text-slate-400">
                  {new Date(item.createdAt).toLocaleString('th-TH')}
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}

      {alerts.length > 0 && (
        <section className="space-y-2">
          {alerts.slice(0, 2).map((alert) => (
            <article key={alert.id} className="rounded-xl border border-amber-300 bg-amber-50 p-4">
              <div className="flex items-center gap-2 text-amber-800">
                <AlertTriangle className="h-4 w-4" />
                <p className="text-sm font-semibold">{alert.title}</p>
              </div>
              <p className="mt-1 text-xs text-amber-900">{alert.body}</p>
            </article>
          ))}
        </section>
      )}

      <RequestForm
        onCreated={() => {
          setNotice('ส่งคำขอแล้ว เจ้าหน้าที่จะติดต่อกลับโดยเร็วที่สุด');
          void loadAll();
        }}
        onError={setError}
      />

      <section className="space-y-2">
        <h2 className="text-sm font-semibold text-slate-700">คำขอของฉัน</h2>
        {incidents.length === 0 && <p className="text-sm text-slate-500">ยังไม่มีคำขอ</p>}
        {incidents.map((incident) => (
          <article key={incident.id} className={`${card} space-y-1`}>
            <div className="flex items-center justify-between">
              <p className="text-sm font-semibold">
                {CATEGORIES.find((c) => c.value === incident.category)?.label ?? incident.category}
              </p>
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold text-white ${
                  PRIORITY_COLORS[incident.priority] ?? 'bg-slate-500'
                }`}
              >
                {incident.priority}
              </span>
            </div>
            <p className="flex items-center gap-1 text-xs text-slate-600">
              <Clock className="h-3 w-3" />
              {STATE_LABELS[incident.incidentState] ?? incident.incidentState}
            </p>
            {incident.addressText && (
              <p className="flex items-center gap-1 text-xs text-slate-500">
                <MapPin className="h-3 w-3" />
                {incident.addressText}
              </p>
            )}
            <p className="text-[10px] text-slate-400">
              แจ้งเมื่อ {new Date(incident.createdAt).toLocaleString('th-TH')}
            </p>
          </article>
        ))}
      </section>
    </div>
  );
}

function RequestForm({
  onCreated,
  onError,
}: {
  onCreated: () => void;
  onError: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    category: CATEGORIES[0].value,
    requesterPhone: '',
    addressText: '',
    needDescription: '',
    affectedCount: '1',
    vulnerableElderly: '0',
    vulnerableChildren: '0',
    vulnerableDisabled: '0',
    vulnerableMedical: '0',
    termsAccepted: false,
  });

  const useMyLocation = () => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setForm((prev) => ({
          ...prev,
          addressText: prev.addressText || `พิกัด ${pos.coords.latitude.toFixed(5)}, ${pos.coords.longitude.toFixed(5)}`,
        }));
      },
      () => onError('อ่านพิกัดไม่สำเร็จ กรุณากรอกที่อยู่ด้วยตัวเอง'),
    );
  };

  const submit = async () => {
    setBusy(true);
    try {
      await apiFetch('/api/v1/disaster/me/requests', {
        method: 'POST',
        body: JSON.stringify({
          category: form.category,
          requesterPhone: form.requesterPhone.trim(),
          addressText: form.addressText.trim() || undefined,
          needDescription: form.needDescription.trim() || undefined,
          affectedCount: Number(form.affectedCount) || undefined,
          vulnerableElderly: Number(form.vulnerableElderly) || undefined,
          vulnerableChildren: Number(form.vulnerableChildren) || undefined,
          vulnerableDisabled: Number(form.vulnerableDisabled) || undefined,
          vulnerableMedical: Number(form.vulnerableMedical) || undefined,
          termsAccepted: form.termsAccepted,
        }),
      });
      setForm((prev) => ({ ...prev, needDescription: '', termsAccepted: false }));
      onCreated();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'ส่งคำขอไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const valid =
    /^[0-9+\-\s]{9,20}$/.test(form.requesterPhone.trim()) && form.termsAccepted;

  return (
    <section className={`${card} space-y-3`}>
      <h2 className="flex items-center gap-2 font-semibold">
        <Siren className="h-4 w-4 text-rose-500" />
        แจ้งขอความช่วยเหลือ
      </h2>

      <select className={input} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
        {CATEGORIES.map((c) => (
          <option key={c.value} value={c.value}>
            {c.label}
          </option>
        ))}
      </select>

      <input
        className={input}
        inputMode="tel"
        placeholder="เบอร์โทรที่ติดต่อกลับได้"
        value={form.requesterPhone}
        onChange={(e) => setForm({ ...form, requesterPhone: e.target.value })}
      />

      <div className="flex gap-2">
        <input
          className={input}
          placeholder="ที่อยู่ / จุดสังเกตใกล้เคียง"
          value={form.addressText}
          onChange={(e) => setForm({ ...form, addressText: e.target.value })}
        />
        <button type="button" className="rounded-xl border border-slate-300 px-3 text-xs" onClick={useMyLocation}>
          ใช้พิกัด
        </button>
      </div>

      <textarea
        className={input}
        rows={3}
        placeholder="รายละเอียดที่ต้องการความช่วยเหลือ"
        value={form.needDescription}
        onChange={(e) => setForm({ ...form, needDescription: e.target.value })}
      />

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        {(
          [
            ['affectedCount', 'ผู้ได้รับผลกระทบ'],
            ['vulnerableElderly', 'ผู้สูงอายุ'],
            ['vulnerableChildren', 'เด็ก'],
            ['vulnerableDisabled', 'ผู้พิการ'],
            ['vulnerableMedical', 'ผู้ป่วย'],
          ] as const
        ).map(([key, label]) => (
          <label key={key} className="text-[11px] text-slate-600">
            {label}
            <input
              className={input}
              inputMode="numeric"
              value={form[key]}
              onChange={(e) => setForm({ ...form, [key]: e.target.value })}
            />
          </label>
        ))}
      </div>

      <label className="flex items-start gap-2 text-xs text-slate-600">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={form.termsAccepted}
          onChange={(e) => setForm({ ...form, termsAccepted: e.target.checked })}
        />
        ยินยอมให้เจ้าหน้าที่และทีมช่วยเหลือที่ได้รับมอบหมายเห็นข้อมูลนี้เพื่อการช่วยเหลือ
      </label>

      <button className={button} disabled={!valid || busy} onClick={submit}>
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
        ส่งคำขอความช่วยเหลือ
      </button>
    </section>
  );
}
