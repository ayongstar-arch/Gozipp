'use client';

import { initializeApp, getApps, getApp } from 'firebase/app';
import { getMessaging, getToken, isSupported } from 'firebase/messaging';
import { adminFetch } from './adminApi';

/**
 * Disaster desk Web Push (FCM). Firebase web config is public by design; the
 * push token is bound to the authenticated admin session by the API.
 */

const firebaseConfig = {
  apiKey: 'AIzaSyBvEH9qYBComoC8nh1LaNIvFJW9_3gV-5Q',
  authDomain: 'gozipp-706bd.firebaseapp.com',
  projectId: 'gozipp-706bd',
  storageBucket: 'gozipp-706bd.firebasestorage.app',
  messagingSenderId: '292265529664',
  appId: '1:292265529664:web:1bf9e0207928bba73beaa5',
};

const app = !getApps().length ? initializeApp(firebaseConfig) : getApp();
const STORAGE_KEY = 'gozipp_disaster_push_admin';

export async function enableAdminDisasterPush(): Promise<
  'enabled' | 'denied' | 'unsupported' | 'failed'
> {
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
    const registration = await navigator.serviceWorker.register('/firebase-messaging-sw.js');
    const token = await getToken(getMessaging(app), {
      vapidKey,
      serviceWorkerRegistration: registration,
    });
    if (!token) return 'unsupported';
    if (localStorage.getItem(STORAGE_KEY) === token) return 'enabled';

    await adminFetch('/api/v1/admin/disaster/push-token', {
      method: 'POST',
      body: JSON.stringify({ token }),
    });
    localStorage.setItem(STORAGE_KEY, token);
    return 'enabled';
  } catch {
    return 'failed';
  }
}
