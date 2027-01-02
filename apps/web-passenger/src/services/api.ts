import { API_BASE_URL } from '@/constants';

const getDeviceId = () => {
  if (typeof window === 'undefined') return '';
  let deviceId = localStorage.getItem('gozipp_device_id');
  if (!deviceId) {
    deviceId = crypto.randomUUID();
    localStorage.setItem('gozipp_device_id', deviceId);
  }
  return deviceId;
};

export class ApiError extends Error {
  constructor(message: string, public readonly status: number, public readonly data: any = {}) {
    super(message);
    this.name = 'ApiError';
  }
}

// Here a 401 means "wrong PIN/OTP", not "session expired": repeating the call would count the mistake twice.
const SIGN_IN_PATHS = ['/auth/refresh', '/auth/login-pin', '/auth/verify-otp', '/auth/request-otp', '/auth/check-status', '/auth/pin-', '/auth/webauthn/verify-authentication'];

const request = (path: string, options: RequestInit, headers: Record<string, string>) => {
  // In browser, use relative path to route through Next.js same-origin API proxy (eliminates CORS and Failed to fetch)
  const url = typeof window !== 'undefined' ? path : `${API_BASE_URL}${path}`;
  return fetch(url, {
    ...options,
    headers,
    credentials: 'include',
  });
};

export type RefreshResult = 'ok' | 'denied' | 'offline';

let refreshing: Promise<RefreshResult> | null = null;

/**
 * Renews the session cookies, one call at a time. The server treats a second use of the same refresh
 * token as theft and signs the user out everywhere, so every caller must share this one, also across tabs.
 */
export const refreshSession = (): Promise<RefreshResult> => {
  const renew = async (): Promise<RefreshResult> => {
    try {
      const res = await request('/api/v1/auth/refresh', { method: 'POST', body: JSON.stringify({}) }, baseHeaders());
      if (res.ok) return 'ok';
      return res.status === 401 || res.status === 403 ? 'denied' : 'offline';
    } catch {
      return 'offline';
    }
  };
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  refreshing ??= Promise.resolve(locks ? locks.request('gozipp-refresh', renew) : renew())
    .finally(() => { refreshing = null; });
  return refreshing;
};

const baseHeaders = (): Record<string, string> => ({
  'Content-Type': 'application/json',
  'X-Device-Id': getDeviceId(),
  ...(typeof window !== 'undefined' ? { 'x-client-platform': 'web' } : {}),
});

export const apiFetch = async <T = any>(path: string, options: RequestInit = {}): Promise<T> => {
  const headers: Record<string, string> = {
    ...baseHeaders(),
    ...((options.headers as Record<string, string>) || {}),
  };
  if (options.body instanceof FormData) delete headers['Content-Type']; // the browser adds it with the boundary

  let response = await request(path, options, headers);
  if (response.status === 401 && !SIGN_IN_PATHS.some((p) => path.includes(p))) {
    if ((await refreshSession()) === 'ok') {
      response = await request(path, options, headers);
    }
  }

  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new ApiError(data.message || `HTTP ${response.status}`, response.status, data);
  return data as T;
};
