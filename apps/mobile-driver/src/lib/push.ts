'use client';
import { getMessaging, getToken, isSupported } from 'firebase/messaging';
import { firebaseApp } from './firebaseClient';
import { API_BASE_URL } from '../constants';
import { useAuthStore } from '../stores/authStore';

/**
 * Registers this device for background job-offer alerts (Web Push via FCM).
 * Needs NEXT_PUBLIC_FIREBASE_VAPID_KEY. Safe to call repeatedly; does nothing when unsupported,
 * when the key is missing, or when the driver declines notifications.
 * iOS: works only for the installed home-screen app (iOS 16.4+).
 */
export async function enableJobPush(): Promise<'enabled' | 'denied' | 'unsupported'> {
  const vapidKey = process.env.NEXT_PUBLIC_FIREBASE_VAPID_KEY;
  if (typeof window === 'undefined' || !vapidKey || !('serviceWorker' in navigator) || !('Notification' in window)) return 'unsupported';
  if (!(await isSupported().catch(() => false))) return 'unsupported';
  const permission = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
  if (permission !== 'granted') return 'denied';

  const registration = await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
  const token = await getToken(getMessaging(firebaseApp), { vapidKey, serviceWorkerRegistration: registration });
  if (!token) return 'unsupported';
  if (localStorage.getItem('gozipp_push_token') === token) return 'enabled';

  const auth = useAuthStore.getState().token || localStorage.getItem('gozipp_access_token');
  const res = await fetch(`${API_BASE_URL}/api/v1/driver/push-token`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: `Bearer ${auth}` } : {}) },
    body: JSON.stringify({ token }),
  });
  if (res.ok) localStorage.setItem('gozipp_push_token', token);
  return 'enabled';
}
