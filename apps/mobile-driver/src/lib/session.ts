import { API_BASE_URL } from '../constants';
import { useAuthStore } from '../stores/authStore';
import { getDeviceId } from './otpClient';

/** Fired when the session cannot be renewed; DriverApp then asks for the PIN and keeps the current job. */
export const SESSION_EXPIRED = 'gozipp:session-expired';

const isApi = (url: string) => url.startsWith(API_BASE_URL) || url.startsWith('/api/v1/');
// A 401 from these means "wrong PIN or code", never "session expired".
const SIGN_IN = /\/auth\/(refresh|logout|login-pin|check-status|request-otp|verify-otp|firebase-verify|pin-)/;

let renewing: Promise<string | null> | null = null;
let renewedAt = 0;

/** Swaps the refresh token for a new pair. One call at a time: the server treats a reused token as stolen. */
function renewSession(send: typeof fetch): Promise<string | null> {
  renewing ??= (async () => {
    const { refreshToken, user, setToken } = useAuthStore.getState();
    if (!refreshToken) {
      window.dispatchEvent(new Event(SESSION_EXPIRED));
      return null;
    }
    try {
      const res = await send(`${API_BASE_URL}/api/v1/auth/refresh`, {
        method: 'POST',
        credentials: 'omit',
        headers: { 'Content-Type': 'application/json', 'X-Device-Id': getDeviceId() || '' },
        body: JSON.stringify({ refreshToken }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.accessToken) {
        // Signed out, or signed in again, while this was in flight: leave that result alone.
        if (useAuthStore.getState().refreshToken !== refreshToken) return null;
        setToken(data.accessToken, data.refreshToken);
        localStorage.setItem('gozipp_access_token', data.accessToken);
        renewedAt = Date.now();
        return data.accessToken as string;
      }
      if (res.status === 401) window.dispatchEvent(new Event(SESSION_EXPIRED));
    } catch {
      // No signal: keep the session and try again on the next request.
    }
    return null;
  })().finally(() => { renewing = null; });
  return renewing;
}

/** For the live connection: a token other than the one the server just refused, renewed if needed. */
export async function freshAccessToken(refused: string | null): Promise<string | null> {
  const current = useAuthStore.getState().token;
  if (current && current !== refused) return current;
  // window.fetch is already wrapped by withSession, which leaves sign-in and refresh calls alone.
  return renewSession(window.fetch.bind(window));
}

/**
 * Adds the device id and the driver's token to every API call, and renews an expired session behind the
 * scenes. Cookies are never sent or stored: on this domain they belong to the passenger app.
 */
export function withSession(send: typeof fetch): typeof fetch {
  return async (resource, config: RequestInit = {}) => {
    const url = typeof resource === 'string' ? resource : resource instanceof URL ? resource.href : resource.url;
    if (!isApi(url)) return send(resource, config);

    const headers = new Headers(config.headers || (resource instanceof Request ? resource.headers : undefined));
    const deviceId = getDeviceId();
    if (deviceId) headers.set('X-Device-Id', deviceId);
    const stored = useAuthStore.getState().token || localStorage.getItem('gozipp_access_token');
    if (stored && !headers.has('Authorization') && !SIGN_IN.test(url)) headers.set('Authorization', `Bearer ${stored}`);
    const init: RequestInit = { ...config, headers, credentials: 'omit' };

    const res = await send(resource, init);
    const sent = headers.get('Authorization');
    if (res.status !== 401 || !sent || SIGN_IN.test(url)) return res;

    // Another request may have renewed it already. A fresh token that still gets a 401 is a real refusal.
    const current = useAuthStore.getState().token;
    const token = current && sent !== `Bearer ${current}` ? current
      : Date.now() - renewedAt < 60_000 ? null
      : await renewSession(send);
    if (!token) return res;
    headers.set('Authorization', `Bearer ${token}`);
    return send(resource, init);
  };
}
