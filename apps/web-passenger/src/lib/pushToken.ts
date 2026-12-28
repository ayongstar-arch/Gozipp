'use client';

import { getMessaging, getToken, isSupported } from 'firebase/messaging';
import { firebaseApp } from './firebaseClient';
import { apiFetch } from '@/services/api';

/** Asks once for permission, then registers this device for top-up alerts. Never throws. */
export async function enableTopupPush(): Promise<void> {
  try {
    const vapidKey = process.env.NEXT_PUBLIC_FIREBASE_VAPID_KEY;
    if (typeof window === 'undefined' || !vapidKey || !('serviceWorker' in navigator) || !('Notification' in window)) return;
    // Must be the first await: browsers only show the prompt while handling the tap.
    const permission = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
    if (permission !== 'granted' || !(await isSupported())) return;
    const serviceWorkerRegistration = await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
    const token = await getToken(getMessaging(firebaseApp), { vapidKey, serviceWorkerRegistration });
    if (token) await apiFetch('/api/v1/passenger/push-token', { method: 'POST', body: JSON.stringify({ token }) });
  } catch {
    /* the wallet still shows the result; push is only an extra */
  }
}
