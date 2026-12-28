'use client';

import { getMessaging, getToken, isSupported } from 'firebase/messaging';
import { firebaseApp } from './firebaseClient';
import { apiFetch } from '@/services/api';

/**
 * Registers this device for Disaster Web Push (FCM). This is the only channel
 * that reaches the person when the tab is closed — socket and inbox both need
 * the app to be open.
 *
 * Needs NEXT_PUBLIC_FIREBASE_VAPID_KEY. Safe to call repeatedly; does nothing
 * when the browser does not support it, the key is missing, or the user
 * declines notifications.
 */
export type DisasterPushAudience = 'USER' | 'PROVIDER';

export async function enableDisasterPush(
  audience: DisasterPushAudience,
): Promise<'enabled' | 'denied' | 'unsupported' | 'failed'> {
  const vapidKey = process.env.NEXT_PUBLIC_FIREBASE_VAPID_KEY;
  if (
    typeof window === 'undefined' ||
    !vapidKey ||
    !('serviceWorker' in navigator) ||
    !('Notification' in window)
  ) {
    return 'unsupported';
  }

  if (!(await isSupported().catch(() => false))) return 'unsupported';

  const permission =
    Notification.permission === 'default'
      ? await Notification.requestPermission()
      : Notification.permission;
  if (permission !== 'granted') return 'denied';

  try {
    const registration = await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
    const token = await getToken(getMessaging(firebaseApp), {
      vapidKey,
      serviceWorkerRegistration: registration,
    });
    if (!token) return 'unsupported';

    const storageKey = `gozipp_disaster_push_${audience.toLowerCase()}`;
    if (localStorage.getItem(storageKey) === token) return 'enabled';

    await apiFetch(
      audience === 'PROVIDER'
        ? '/api/v1/disaster/provider/push-token'
        : '/api/v1/disaster/me/push-token',
      { method: 'POST', body: JSON.stringify({ token }) },
    );
    localStorage.setItem(storageKey, token);
    return 'enabled';
  } catch {
    return 'failed';
  }
}
