/**
 * Unified authenticated API client for GOZIPP Control Center (apps/web-admin).
 * Uses HttpOnly session cookies minted by POST /api/v1/admin/auth/mfa/verify,
 * with automatic fallback to Bearer token when present.
 */

const getApiOrigin = () => {
  if (typeof window !== 'undefined') {
    // Prefer same-origin Next.js rewrite (/api/v1/*) when configured, or explicit NEXT_PUBLIC_API_URL
    const explicit = process.env.NEXT_PUBLIC_API_URL;
    if (explicit && !explicit.includes('localhost:3000')) {
      return explicit.replace(/\/$/, '');
    }
    return '';
  }
  return (process.env.NEST_API_URL || process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3000').replace(/\/$/, '');
};

export async function adminFetch<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const origin = getApiOrigin();
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const url = `${origin}${normalizedPath}`;

  const headers: Record<string, string> = {
    ...(init.body && !(init.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
    ...(init.headers as Record<string, string> | undefined),
  };

  if (typeof window !== 'undefined') {
    const legacyToken = localStorage.getItem('gozipp_admin_token') || localStorage.getItem('token');
    if (legacyToken && !headers['Authorization']) {
      headers['Authorization'] = `Bearer ${legacyToken}`;
    }
  }

  const res = await fetch(url, {
    ...init,
    headers,
    credentials: 'include',
  });

  if (res.status === 401) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.message || 'เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่');
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.message || `API Error (${res.status})`);
  }
  return data as T;
}

/**
 * PDPA-Compliant AWS S3 Presigned Document Resolver:
 * Converts private `s3://gozipp-docs-private/...` URIs or local `/uploads/...` keys
 * into a temporary 15-minute signed viewing URL via GET /api/v1/upload/presigned.
 */
export async function resolvePresignedDocumentUrl(
  keyOrUrl: string,
): Promise<{ url: string; expiresInSeconds: number; isPrivateVault: boolean }> {
  if (!keyOrUrl || keyOrUrl === '#') {
    return { url: '', expiresInSeconds: 0, isPrivateVault: false };
  }

  const isPrivateVault = keyOrUrl.startsWith('s3://') || keyOrUrl.startsWith('private/') || keyOrUrl.startsWith('/uploads/');
  if (!isPrivateVault && (keyOrUrl.startsWith('https://') || keyOrUrl.startsWith('http://'))) {
    return { url: keyOrUrl, expiresInSeconds: 0, isPrivateVault: false };
  }

  const data = await adminFetch<{ url: string; expiresInSeconds: number }>(
    `/api/v1/upload/presigned?key=${encodeURIComponent(keyOrUrl)}`,
  );

  // If local fallback returns relative `/upload/file/...`, normalize with `/api/v1` prefix
  const resolvedUrl =
    data.url && data.url.startsWith('/upload/file/')
      ? `${getApiOrigin()}/api/v1${data.url}`
      : data.url;

  return {
    url: resolvedUrl,
    expiresInSeconds: data.expiresInSeconds || 900,
    isPrivateVault: true,
  };
}

export const PASSENGER_PUBLIC_URL =
  process.env.NEXT_PUBLIC_PASSENGER_URL || 'https://gozipp.com';
