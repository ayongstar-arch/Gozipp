import { apiFetch } from '@/services/api';
import { DRIVER_APP_URL } from '@/lib/links';

const LINK_KEY = 'gozipp_switch_link';

/** The one-time code a sign-in handed over from the driver app arrives with. It leaves the address bar at once. */
export function takeSwitchCode(): string | null {
  const code = /^#switch=([0-9a-f]{64})$/.exec(window.location.hash)?.[1] ?? null;
  if (code) window.history.replaceState(null, '', window.location.pathname + window.location.search);
  return code;
}

/** Opens the driver app signed in, or at its sign-up when this person is not a driver yet. */
export async function goToDriverApp(): Promise<void> {
  const { exists, code } = await apiFetch<{ exists: boolean; code?: string }>('/api/v1/auth/switch/start', { method: 'POST', body: '{}' });
  window.location.href = exists ? `${DRIVER_APP_URL}/#switch=${code}` : DRIVER_APP_URL;
}

export const linkAfterPin = (code: string) => sessionStorage.setItem(LINK_KEY, code);

/** After the PIN sign-in: joins the two accounts, so the next switch needs no PIN. */
export function finishLink(): void {
  const code = sessionStorage.getItem(LINK_KEY);
  if (!code) return;
  sessionStorage.removeItem(LINK_KEY);
  // Failing only means the PIN is asked again next time.
  void apiFetch('/api/v1/auth/switch/link', { method: 'POST', body: JSON.stringify({ code }) }).catch(() => {});
}
