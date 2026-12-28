'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { io, type Socket } from 'socket.io-client';
import { Bell, Check, Loader2, MapPin, RefreshCw, Siren, Truck, X } from 'lucide-react';
import { apiFetch, ApiError } from '@/services/api';
import { enableDisasterPush } from '@/lib/disasterPush';

/** DAR team surface: availability, offers, mission progress and the team inbox. */

const CATEGORY_LABELS: Record<string, string> = {
  EMERGENCY_EVACUATION: 'อพยพฉุกเฉิน',
  TRAPPED_PERSON: 'คนติดอยู่ในพื้นที่',
  ELDERLY_DISABILITY: 'ผู้สูงอายุ / ผู้พิการ',
  MEDICAL_TRANSPORT: 'ขนย้ายผู้ป่วย',
  FOOD_WATER: 'อาหารและน้ำดื่ม',
  RELIEF_SUPPLIES: 'สิ่งของยังชีพ',
  FLOOD_INFORMATION: 'ข้อมูลน้ำท่วม',
};

const AVAILABILITY_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'AVAILABLE', label: 'พร้อมออกปฏิบัติ' },
  { value: 'TEMPORARILY_UNAVAILABLE', label: 'พักชั่วคราว' },
  { value: 'OFFLINE', label: 'ปิดรับงาน' },
];

const PROGRESS_STEPS: Array<{ value: string; label: string }> = [
  { value: 'EN_ROUTE', label: 'ออกเดินทาง' },
  { value: 'ARRIVED', label: 'ถึงพื้นที่' },
  { value: 'IN_PROGRESS', label: 'กำลังช่วยเหลือ' },
  { value: 'COMPLETED', label: 'สำเร็จ' },
];

interface Offer {
  assignmentId: string;
  incidentId: string;
  category: string;
  priority: string;
  incidentState: string;
  affectedCount: number | null;
  addressText: string | null;
  distanceMeters: number;
  offeredAt: string | null;
}

interface Availability {
  status?: string;
  updated_at?: string;
  available_at?: string;
}

interface Capability {
  capability: string;
  status: string;
  expiresAt?: string | null;
  expiringSoon?: boolean;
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
const button =
  'inline-flex items-center justify-center gap-2 rounded-xl bg-cyan-600 px-3 py-2 text-sm font-medium text-white hover:bg-cyan-500 disabled:opacity-50';
const ghost = 'inline-flex items-center gap-2 rounded-xl border border-slate-300 px-3 py-2 text-sm';

export default function DisasterProviderView() {
  const [authed, setAuthed] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [offers, setOffers] = useState<Offer[]>([]);
  const [availability, setAvailability] = useState<Availability | null>(null);
  const [capabilities, setCapabilities] = useState<Capability[]>([]);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [unread, setUnread] = useState(0);
  const [pushEnabled, setPushEnabled] = useState(false);

  const socketRef = useRef<Socket | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [offerList, availabilityState, caps, inbox] = await Promise.all([
        apiFetch<Offer[]>('/api/v1/disaster/provider/offers'),
        apiFetch<Availability>('/api/v1/disaster/provider/availability'),
        apiFetch<Capability[]>('/api/v1/disaster/provider/capabilities'),
        apiFetch<{ items: Notification[]; unread: number }>('/api/v1/disaster/provider/notifications'),
      ]);
      setOffers(offerList);
      setAvailability(availabilityState);
      setCapabilities(caps);
      setNotifications(inbox.items ?? []);
      setUnread(inbox.unread ?? 0);
      setAuthed(true);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) setAuthed(false);
      else setError(err instanceof Error ? err.message : 'โหลดข้อมูลไม่สำเร็จ');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (!authed || typeof window === 'undefined') return;
    const wsBase = process.env.NEXT_PUBLIC_SOCKET_URL || process.env.NEXT_PUBLIC_API_URL || '';
    const socket = io(`${wsBase}/disaster`, {
      withCredentials: true,
      transports: ['websocket', 'polling'],
    });
    socketRef.current = socket;

    const onOffer = (payload: any) => {
      void loadAll();
      // A browser notification is what makes the offer visible when the tab is
      // in the background; the inbox keeps it after the event is gone.
      if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
        new Notification('มีงานช่วยเหลือใหม่', {
          body: `${payload?.category ?? ''} ${payload?.priority ?? ''}`.trim(),
          tag: payload?.assignmentId ? `disaster-offer-${payload.assignmentId}` : undefined,
        });
      }
    };
    socket.on('DISASTER_OFFER_NEW', onOffer);
    socket.on('DISASTER_OFFER_EXPIRED', () => void loadAll());

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [authed, loadAll]);

  const setAvailabilityState = async (status: string) => {
    setError(null);
    try {
      const payload: Record<string, unknown> = { status };
      if (typeof navigator !== 'undefined' && navigator.geolocation) {
        await new Promise<void>((resolve) => {
          navigator.geolocation.getCurrentPosition(
            (pos) => {
              payload.lat = pos.coords.latitude;
              payload.lng = pos.coords.longitude;
              resolve();
            },
            () => resolve(),
            { timeout: 5000 },
          );
        });
      }
      await apiFetch('/api/v1/disaster/provider/availability', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setNotice(`อัปเดตสถานะทีมเป็น ${AVAILABILITY_OPTIONS.find((o) => o.value === status)?.label ?? status} แล้ว`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'อัปเดตสถานะทีมไม่สำเร็จ');
    }
  };

  const [declining, setDeclining] = useState<string | null>(null);
  const [declineReason, setDeclineReason] = useState('');

  const respond = async (offer: Offer, decision: 'ACCEPT' | 'DECLINE') => {
    setError(null);
    try {
      const body =
        decision === 'DECLINE'
          ? JSON.stringify({ reason: declineReason.trim() })
          : undefined;
      await apiFetch(`/api/v1/disaster/provider/offers/${offer.assignmentId}/${decision.toLowerCase()}`, {
        method: 'POST',
        body,
      });
      setDeclining(null);
      setNotice(decision === 'ACCEPT' ? 'รับงานแล้ว กรุณากด "ออกเดินทาง" เมื่อเริ่มเคลื่อนที่' : 'ปฏิเสธงานแล้ว');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ดำเนินการไม่สำเร็จ');
    }
  };

  const progress = async (offer: Offer, status: string) => {
    setError(null);
    try {
      await apiFetch(`/api/v1/disaster/provider/assignments/${offer.assignmentId}/progress`, {
        method: 'POST',
        body: JSON.stringify({ status }),
      });
      setNotice('อัปเดตความคืบหน้าแล้ว');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'อัปเดตความคืบหน้าไม่สำเร็จ');
    }
  };

  const markAllRead = async () => {
    await apiFetch('/api/v1/disaster/provider/notifications/read-all', { method: 'POST' });
    setUnread(0);
    setNotifications((prev) => prev.map((n) => ({ ...n, readAt: n.readAt ?? new Date().toISOString() })));
  };

  const askPermission = async () => {
    const result = await enableDisasterPush('PROVIDER');
    setPushEnabled(result === 'enabled');
    setNotice(
      result === 'enabled'
        ? 'เปิดแจ้งเตือนบนอุปกรณ์นี้แล้ว แม้ปิดแอปก็จะได้รับงานใหม่'
        : result === 'denied'
          ? 'คุณไม่อนุญาตการแจ้งเตือน เปิดได้จากตั้งค่าเบราว์เซอร์'
          : result === 'unsupported'
            ? 'เบราว์เซอร์นี้ไม่รองรับการแจ้งเตือนแบบปิดแอป'
            : 'เปิดแจ้งเตือนไม่สำเร็จ กรุณาลองใหม่',
    );
  };

  if (!authed) {
    return (
      <div className="mx-auto max-w-lg p-6 text-center">
        <Truck className="mx-auto mb-3 h-10 w-10 text-cyan-600" />
        <h1 className="text-xl font-bold">ศูนย์ทีมช่วยเหลือภัยพิบัติ</h1>
        <p className="mt-2 text-sm text-slate-600">
          หน้านี้สำหรับทีมกู้ภัย/อาสาสมัครที่ลงทะเบียนเป็นผู้ให้บริการในระบบ GOZIPP Public
          กรุณาเข้าสู่ระบบด้วยบัญชีทีม
        </p>
        <Link href="/provider" className={`${button} mt-4`}>
          ไปหน้าทีมผู้ให้บริการ
        </Link>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl space-y-4 p-4 pb-24">
      <header className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">ศูนย์ทีมช่วยเหลือภัยพิบัติ</h1>
          <p className="text-xs text-slate-500">รับงาน · รายงานความคืบหน้า · แจ้งความพร้อม</p>
        </div>
        <div className="flex items-center gap-2">
          {unread > 0 && (
            <button className="relative rounded-full border border-slate-300 p-2" onClick={() => void markAllRead()}>
              <Bell className="h-5 w-5" />
              <span className="absolute -right-1 -top-1 rounded-full bg-rose-600 px-1.5 text-xs font-semibold text-white">
                {unread}
              </span>
            </button>
          )}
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

      <section className={`${card} space-y-3`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-semibold">สถานะความพร้อมของทีม</h2>
            <p className="text-xs text-slate-500">
              {availability?.status ? `ปัจจุบัน: ${availability.status}` : 'ยังไม่เคยรายงานสถานะ'}
            </p>
          </div>
          <button className={ghost} onClick={() => void askPermission()}>
            <Bell className="h-4 w-4" />
            {pushEnabled ? 'เปิดแจ้งเตือนแล้ว' : 'เปิดแจ้งเตือนปิดแอป'}
          </button>
        </div>
        <div className="flex flex-wrap gap-2">
          {AVAILABILITY_OPTIONS.map((option) => (
            <button
              key={option.value}
              className={availability?.status === option.value ? button : ghost}
              onClick={() => void setAvailabilityState(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
        <p className="text-xs text-slate-500">
          ระบบจะส่งพิกัดปัจจุบันไปพร้อมสถานะ เพื่อให้ศูนย์สั่งงานเลือกทีมที่ใกล้ที่สุดและตรวจความปลอดภัยเส้นทาง
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-sm font-semibold text-slate-700">งานที่รอตอบรับ</h2>
        {offers.length === 0 && <p className="text-sm text-slate-500">ยังไม่มีงานที่มอบหมายให้ทีมนี้</p>}
        {offers.map((offer) => (
          <article key={offer.assignmentId} className={`${card} space-y-2`}>
            <div className="flex items-center justify-between">
              <p className="font-semibold">
                {CATEGORY_LABELS[offer.category] ?? offer.category} · {offer.priority}
              </p>
              <span className="text-xs text-slate-500">
                {offer.distanceMeters < 100000 ? `${(offer.distanceMeters / 1000).toFixed(1)} กม.` : 'ไม่ทราบระยะ'}
              </span>
            </div>
            <p className="flex items-center gap-1 text-xs text-slate-600">
              <MapPin className="h-3 w-3" />
              {offer.addressText || 'ไม่ระบุที่อยู่'}
            </p>
            <p className="text-xs text-slate-500">
              ผู้ได้รับผลกระทบ {offer.affectedCount ?? '-'} คน · สถานะเหตุ {offer.incidentState}
            </p>
            <div className="flex flex-wrap gap-2">
              <button className={button} onClick={() => void respond(offer, 'ACCEPT')}>
                <Check className="h-4 w-4" /> รับงาน
              </button>
              <button className={ghost} onClick={() => { setDeclineReason(''); setDeclining(offer.assignmentId); }}>
                <X className="h-4 w-4" /> ปฏิเสธ
              </button>
            </div>
            {declining === offer.assignmentId && (
              <div className="space-y-2">
                <label className="block text-sm font-medium" htmlFor={`decline-${offer.assignmentId}`}>
                  เหตุผลที่ไม่รับงานนี้ (อย่างน้อย 5 ตัวอักษร)
                </label>
                <textarea
                  id={`decline-${offer.assignmentId}`}
                  autoFocus
                  rows={2}
                  value={declineReason}
                  onChange={(e) => setDeclineReason(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 p-3 text-base"
                />
                <div className="flex gap-2">
                  <button className={button} disabled={declineReason.trim().length < 5} onClick={() => void respond(offer, 'DECLINE')}>
                    ยืนยันไม่รับงาน
                  </button>
                  <button className={ghost} onClick={() => setDeclining(null)}>กลับ</button>
                </div>
              </div>
            )}
            <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-2">
              {PROGRESS_STEPS.map((step) => (
                <button key={step.value} className={ghost} onClick={() => void progress(offer, step.value)}>
                  {step.label}
                </button>
              ))}
            </div>
          </article>
        ))}
      </section>

      <section className={`${card} space-y-2`}>
        <h2 className="font-semibold">ศักยภาพทีมที่อนุมัติแล้ว</h2>
        {capabilities.length === 0 && (
          <p className="text-sm text-slate-500">
            ยังไม่มีศักยภาพที่อนุมัติ — ศูนย์ปฏิบัติการต้องอนุมัติความสามารถของทีมก่อนจึงจะได้รับงาน
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {capabilities.map((cap) => (
            <span
              key={cap.capability}
              className={`rounded-full px-2.5 py-1 text-xs ${
                cap.status === 'ACTIVE' ? 'bg-cyan-50 text-cyan-700' : 'bg-slate-100 text-slate-600'
              }`}
            >
              {cap.capability} · {cap.status}
              {cap.expiringSoon ? ' · ใกล้หมดอายุ' : ''}
            </span>
          ))}
        </div>
      </section>

      <section className={`${card} space-y-2`}>
        <h2 className="flex items-center gap-2 font-semibold">
          <Siren className="h-4 w-4 text-rose-500" />
          กล่องแจ้งเตือนของทีม
        </h2>
        {notifications.length === 0 && <p className="text-sm text-slate-500">ยังไม่มีการแจ้งเตือน</p>}
        <ul className="divide-y divide-slate-100">
          {notifications.map((item) => (
            <li key={item.id} className="py-2">
              <p className={`text-sm ${item.readAt ? 'text-slate-500' : 'font-medium text-slate-900'}`}>
                {item.title}
              </p>
              <p className="text-xs text-slate-500">{item.body}</p>
              <p className="text-xs text-slate-400">{new Date(item.createdAt).toLocaleString('th-TH')}</p>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
