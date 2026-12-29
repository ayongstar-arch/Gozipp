import { API_BASE_URL } from '../constants';
import { useAuthStore } from '../stores/authStore';

const PASSENGER_URL = (process.env.NEXT_PUBLIC_PASSENGER_URL || 'https://gozipp.app').replace(/\/$/, '');
const LINK_KEY = 'gozipp_switch_link';

export async function switchCall<T>(step: 'start' | 'preview' | 'complete' | 'link', body: object = {}): Promise<T> {
  const token = useAuthStore.getState().token;
  let res: Response;
  try {
    res = await fetch(`${API_BASE_URL}/api/v1/auth/switch/${step}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error('เชื่อมต่อไม่ได้ กรุณาตรวจสอบสัญญาณ');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(typeof data?.message === 'string' && res.status < 500 ? data.message : 'สลับไม่สำเร็จ กรุณาลองใหม่');
  return data;
}

/** The one-time code a sign-in handed over from the passenger app arrives with. It leaves the address bar at once. */
export function takeSwitchCode(): string | null {
  const code = /^#switch=([0-9a-f]{64})$/.exec(window.location.hash)?.[1] ?? null;
  if (code) window.history.replaceState(null, '', window.location.pathname + window.location.search);
  return code;
}

/** Stops work, then opens the passenger app signed in as the same person. */
export async function goToPassengerApp(): Promise<void> {
  const { code } = await switchCall<{ code: string }>('start');
  window.location.href = `${PASSENGER_URL}/passenger#switch=${code}`;
}

export const linkAfterPin = (code: string) => sessionStorage.setItem(LINK_KEY, code);

/** After the PIN sign-in: joins the two accounts, so the next switch needs no PIN. */
export function finishLink(): void {
  const code = sessionStorage.getItem(LINK_KEY);
  if (!code) return;
  sessionStorage.removeItem(LINK_KEY);
  // Failing only means the PIN is asked again next time.
  void switchCall('link', { code }).catch(() => {});
}
