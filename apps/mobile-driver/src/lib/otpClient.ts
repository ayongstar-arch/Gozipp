/**
 * OTP client helpers (anti-abuse, request binding).
 * - deviceId: stable random id per browser/app install, lets the API rate-limit per device.
 * - captchaToken: Cloudflare Turnstile token when NEXT_PUBLIC_TURNSTILE_SITE_KEY is set.
 * - otpRequestId: returned by request-otp and echoed back on verify.
 */
const DEVICE_KEY = 'gozipp_device_id';
const REQ_PREFIX = 'gozipp_otp_req_';
const SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;

export function getDeviceId(): string | undefined {
  if (typeof window === 'undefined') return undefined;
  try {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id) {
      id = (crypto as any).randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  } catch {
    return undefined;
  }
}

let turnstileLoading: Promise<void> | null = null;
function loadTurnstile(): Promise<void> {
  if ((window as any).turnstile) return Promise.resolve();
  if (!turnstileLoading) {
    turnstileLoading = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error('captcha script failed'));
      document.head.appendChild(s);
    });
  }
  return turnstileLoading;
}

/** Returns a fresh Turnstile token, or undefined when CAPTCHA is not configured. */
export async function getCaptchaToken(): Promise<string | undefined> {
  if (!SITE_KEY || typeof window === 'undefined') return undefined;
  await loadTurnstile();
  const turnstile = (window as any).turnstile;
  return new Promise((resolve, reject) => {
    const host = document.createElement('div');
    host.style.position = 'fixed';
    host.style.bottom = '16px';
    host.style.left = '50%';
    host.style.transform = 'translateX(-50%)';
    host.style.zIndex = '9999';
    document.body.appendChild(host);
    const done = (fn: () => void) => { try { turnstile.remove(widgetId); } catch { /* ignore */ } host.remove(); fn(); };
    const widgetId = turnstile.render(host, {
      sitekey: SITE_KEY,
      appearance: 'interaction-only',
      callback: (token: string) => done(() => resolve(token)),
      'error-callback': () => done(() => reject(new Error('การยืนยันไม่ผ่าน กรุณาลองใหม่'))),
      'timeout-callback': () => done(() => reject(new Error('หมดเวลายืนยัน กรุณาลองใหม่'))),
    });
  });
}

const CONSENT_KEY = 'gozipp_consent';

/** PDPA consent chosen on the registration screen; sent with OTP and Firebase sign-up calls. */
export function setConsent(acceptTerms: boolean, marketingOptIn: boolean, trafficAnalysisOptIn = false): void {
  try {
    sessionStorage.setItem(CONSENT_KEY, JSON.stringify({ acceptTerms, marketingOptIn, trafficAnalysisOptIn }));
  } catch { /* ignore */ }
}

export function getConsent(): { acceptTerms?: boolean; marketingOptIn?: boolean; trafficAnalysisOptIn?: boolean } {
  try {
    const raw = sessionStorage.getItem(CONSENT_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

/** Extra fields to send with every request-otp call. */
export async function otpExtras(): Promise<{
  deviceId?: string;
  captchaToken?: string;
  acceptTerms?: boolean;
  marketingOptIn?: boolean;
  trafficAnalysisOptIn?: boolean;
}> {
  return { deviceId: getDeviceId(), captchaToken: await getCaptchaToken(), ...getConsent() };
}

export function rememberOtpRequest(phone: string, data: any): void {
  try {
    if (data?.otpRequestId) sessionStorage.setItem(REQ_PREFIX + phone, String(data.otpRequestId));
  } catch { /* ignore */ }
}

export function otpRequestIdFor(phone: string): string | undefined {
  try {
    return sessionStorage.getItem(REQ_PREFIX + phone) || undefined;
  } catch {
    return undefined;
  }
}

/**
 * WebOTP: Chrome on Android reads the SMS (last line "@domain #123456") and fills the code.
 * Returns a cancel function. No-op where the browser does not support it.
 */
export function listenForSmsOtp(onCode: (code: string) => void): () => void {
  if (typeof window === 'undefined' || !('OTPCredential' in window)) return () => {};
  const ac = new AbortController();
  (navigator.credentials as any)
    .get({ otp: { transport: ['sms'] }, signal: ac.signal })
    .then((cred: any) => { if (cred?.code && /^\d{6}$/.test(cred.code)) onCode(cred.code); })
    .catch(() => { /* user dismissed or unsupported */ });
  return () => ac.abort();
}
