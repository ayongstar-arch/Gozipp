import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from '@/services/api';
import { socket } from '@/services/socket';
import { metresBetween } from '@/lib/distance';

export type LiveShareState = 'IDLE' | 'STARTING' | 'ACTIVE';
type Reply = { ok: boolean; code?: string };

const MOVE_M = 10;
const MIN_MS = 5_000;
const MAX_MS = 15_000;
const MAX_ACCURACY_M = 100;

/** One message, one answer; no answer within 8 s counts as unavailable. */
const ask = (event: string, payload: object) =>
  new Promise<Reply>((resolve) => {
    const timer = setTimeout(() => resolve({ ok: false, code: 'UNAVAILABLE' }), 8_000);
    socket.emit(event, payload, (reply: Reply) => {
      clearTimeout(timer);
      resolve(reply || { ok: false, code: 'UNAVAILABLE' });
    });
  });

/**
 * Shares how far the waiting passenger is from the pickup, with the assigned driver only.
 * GPS runs only while the state is ACTIVE. The server repeats every check and may end it at any time.
 */
export function useLiveShare(tripId: string | null, waiting: boolean) {
  const [options, setOptions] = useState({ enabled: false, consented: false });
  const [state, setState] = useState<LiveShareState>('IDLE');
  const [notice, setNotice] = useState<string | null>(null);
  const active = state === 'ACTIVE' && waiting && !!tripId;
  const attempt = useRef(0);

  useEffect(() => {
    if (!tripId || !waiting) return;
    let current = true;
    apiFetch('/api/v1/passenger/ride/live-location')
      .then((res) => current && setOptions({ enabled: !!res?.enabled, consented: !!res?.consented }))
      .catch(() => undefined);
    return () => { current = false; };
  }, [tripId, waiting]);

  const stop = useCallback(async () => {
    attempt.current++;
    setState('IDLE');
    if (tripId) await ask('PASSENGER_LIVE_STOP', { tripId });
  }, [tripId]);

  const start = useCallback(async (acceptConsent: boolean) => {
    if (!tripId) return;
    const mine = ++attempt.current;
    setNotice(null);
    setState('STARTING');
    const allowed = await new Promise<boolean>((resolve) =>
      navigator.geolocation
        ? navigator.geolocation.getCurrentPosition(() => resolve(true), (e) => resolve(e.code !== e.PERMISSION_DENIED), { enableHighAccuracy: true, timeout: 10_000, maximumAge: 10_000 })
        : resolve(false));
    if (mine !== attempt.current) return;
    if (!allowed) {
      setState('IDLE');
      setNotice('เปิดสิทธิ์ตำแหน่งในตั้งค่าของเบราว์เซอร์ก่อน แล้วลองใหม่');
      return;
    }
    const reply = await ask('PASSENGER_LIVE_START', { tripId, acceptConsent });
    if (mine !== attempt.current) return;
    if (acceptConsent && reply.ok) setOptions((o) => ({ ...o, consented: true }));
    if (reply.code === 'CONSENT_REQUIRED') setOptions((o) => ({ ...o, consented: false }));
    if (!reply.ok && reply.code !== 'CONSENT_REQUIRED') setNotice('แชร์ตำแหน่งไม่ได้ในขณะนี้ คนขับยังเห็นจุดรับและจุดสังเกตตามปกติ');
    setState(reply.ok ? 'ACTIVE' : 'IDLE');
  }, [tripId]);

  // The ride moved on (boarded, ended, another trip): a tap is needed to share again.
  useEffect(() => {
    if (waiting) return;
    attempt.current++;
    setState('IDLE');
    setNotice(null);
  }, [waiting, tripId]);

  useEffect(() => {
    const onEnded = (data: any) => {
      if (data?.tripId !== tripId) return;
      attempt.current++;
      setState('IDLE');
      if (data.reason === 'REASSIGNED') setNotice('มีคนขับคนใหม่ แตะเพื่อแชร์ตำแหน่งกับคนขับคนนี้');
      if (data.reason === 'EXPIRED') setNotice('หยุดแชร์แล้วเพราะครบ 30 นาที');
    };
    socket.on('PASSENGER_LIVE_ENDED', onEnded);
    return () => void socket.off('PASSENGER_LIVE_ENDED', onEnded);
  }, [tripId]);

  useEffect(() => {
    if (!active || !tripId) return;
    let latest: GeolocationPosition | null = null;
    let sent: { lat: number; lng: number; at: number } | null = null;
    let lastTry = 0;
    let busy = false;
    let live = true;

    const send = async () => {
      if (!live || busy || document.hidden || !latest || latest.coords.accuracy > MAX_ACCURACY_M) return;
      const here = { lat: latest.coords.latitude, lng: latest.coords.longitude };
      const now = Date.now();
      if (now - lastTry < MIN_MS) return;
      if (sent && now - sent.at < MAX_MS && metresBetween(sent, here) < MOVE_M) return;
      busy = true;
      lastTry = now;
      const reply = await ask('PASSENGER_LIVE_UPDATE', { tripId, ...here, accuracyM: latest.coords.accuracy, capturedAt: latest.timestamp });
      busy = false;
      if (reply.ok) sent = { ...here, at: now };
      else if (live && ['ENDED', 'NOT_ALLOWED', 'DISABLED'].includes(reply.code || '')) setState('IDLE');
    };
    const onPosition = (pos: GeolocationPosition) => {
      latest = pos;
      void send();
    };
    const onError = (err: GeolocationPositionError) => {
      if (err.code !== err.PERMISSION_DENIED) return; // weak signal: the driver sees the last distance age
      setNotice('หยุดแชร์แล้วเพราะปิดสิทธิ์ตำแหน่ง');
      void stop();
    };
    const gps = { enableHighAccuracy: true, timeout: 20_000, maximumAge: 5_000 };
    const watch = navigator.geolocation.watchPosition(onPosition, onError, gps);
    // Somebody standing still produces no GPS events, but the driver should still see a fresh time.
    const timer = setInterval(() => {
      if (!document.hidden && (!sent || Date.now() - sent.at >= MAX_MS)) {
        navigator.geolocation.getCurrentPosition(onPosition, onError, gps);
      }
    }, MIN_MS);
    // Phones stop GPS for a hidden page: say so instead of leaving an old distance on the driver's screen.
    const onVisibility = () => {
      if (document.hidden) void ask('PASSENGER_LIVE_PAUSE', { tripId });
      else {
        sent = null;
        lastTry = 0;
        navigator.geolocation.getCurrentPosition(onPosition, onError, { ...gps, maximumAge: 0 });
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      live = false;
      navigator.geolocation.clearWatch(watch);
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [active, tripId, stop]);

  return { ...options, state, notice, start, stop };
}
