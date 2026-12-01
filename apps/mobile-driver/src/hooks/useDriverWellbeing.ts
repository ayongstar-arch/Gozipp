'use client';
import { useEffect, useState } from 'react';
import { driverSoundManager } from '../services/sound.service';
import { enableJobPush } from '../lib/push';

/**
 * While the driver is online:
 *  - keeps the screen awake (Screen Wake Lock API), re-acquiring it when the app returns to the
 *    foreground (browsers drop the lock when the page is hidden); honours the "keep screen on"
 *    switch in sound settings.
 *  - tracks continuous online time and returns a rest reminder after 4 h and a stronger one after 8 h.
 *    Going offline for 30 min or more resets the clock.
 */
const SINCE_KEY = 'gozipp_online_since';
const OFF_KEY = 'gozipp_offline_at';
const REST_RESET_MS = 30 * 60 * 1000;
const SOFT_MS = 4 * 60 * 60 * 1000;
const HARD_MS = 8 * 60 * 60 * 1000;

export function useDriverWellbeing(isOnline: boolean): { restReminder: string | null; onlineMinutes: number; dismiss: () => void } {
  const [restReminder, setRestReminder] = useState<string | null>(null);
  const [onlineMinutes, setOnlineMinutes] = useState(0);
  const [dismissedLevel, setDismissedLevel] = useState(0);

  // Background job-offer alerts (Web Push) once the driver is online.
  useEffect(() => {
    if (isOnline) void enableJobPush().catch(() => undefined);
  }, [isOnline]);

  // Screen wake lock
  useEffect(() => {
    if (!isOnline || typeof navigator === 'undefined' || !('wakeLock' in navigator)) return;
    let sentinel: any = null;
    let cancelled = false;
    const acquire = async () => {
      if (cancelled || document.visibilityState !== 'visible') return;
      if (driverSoundManager.getSettings().wakeLockEnabled === false) return;
      try {
        if (!sentinel || sentinel.released) sentinel = await (navigator as any).wakeLock.request('screen');
      } catch { /* denied (battery saver) or unsupported */ }
    };
    const onVisible = () => { void acquire(); };
    void acquire();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
      try { sentinel?.release?.(); } catch { /* ignore */ }
    };
  }, [isOnline]);

  // Continuous online time and rest reminders
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const now = Date.now();
    if (!isOnline) {
      localStorage.setItem(OFF_KEY, String(now));
      setRestReminder(null);
      return;
    }
    const offAt = Number(localStorage.getItem(OFF_KEY) || 0);
    const since = Number(localStorage.getItem(SINCE_KEY) || 0);
    if (!since || (offAt && now - offAt >= REST_RESET_MS)) {
      localStorage.setItem(SINCE_KEY, String(now));
      setDismissedLevel(0);
    }
    localStorage.removeItem(OFF_KEY);

    const check = () => {
      const start = Number(localStorage.getItem(SINCE_KEY) || Date.now());
      const elapsed = Date.now() - start;
      setOnlineMinutes(Math.floor(elapsed / 60000));
      const hours = Math.floor(elapsed / 3600000);
      const level = elapsed >= HARD_MS ? 2 : elapsed >= SOFT_MS ? 1 : 0;
      if (level > dismissedLevel) {
        const text = level === 2
          ? `คุณออนไลน์ต่อเนื่อง ${hours} ชั่วโมงแล้ว เพื่อความปลอดภัยควรหยุดพักอย่างน้อย 30 นาที`
          : `ขับมาแล้ว ${hours} ชั่วโมง แวะพักดื่มน้ำ ยืดเส้นสัก 15 นาทีนะครับ`;
        setRestReminder(text);
        try {
          if ('Notification' in window && Notification.permission === 'granted') new Notification('GOZIPP: ถึงเวลาพัก', { body: text });
        } catch { /* ignore */ }
      }
    };
    check();
    const timer = setInterval(check, 60_000);
    return () => clearInterval(timer);
  }, [isOnline, dismissedLevel]);

  const dismiss = () => {
    const start = Number(localStorage.getItem(SINCE_KEY) || Date.now());
    const elapsed = Date.now() - start;
    setDismissedLevel(elapsed >= HARD_MS ? 2 : 1);
    setRestReminder(null);
  };

  return { restReminder, onlineMinutes, dismiss };
}
