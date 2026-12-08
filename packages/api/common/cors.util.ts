import { Logger } from '@nestjs/common';

const corsLogger = new Logger('CorsPolicy');

const PRODUCTION_ORIGINS = [
  'https://gozipp.app',
  'https://www.gozipp.app',
  'https://driver.gozipp.app',
  'https://admin.gozipp.app',
  'https://gozipp.com',
  'https://www.gozipp.com',
  'https://driver.gozipp.com',
  'https://admin.gozipp.com',
];

const DEV_ORIGINS = [
  'http://localhost:3000',
  'http://localhost:3001',
  'http://localhost:3002',
  'http://localhost:5173',
  'http://localhost:5174',
  'http://127.0.0.1:3000',
];

/**
 * Returns the deduplicated list of permitted CORS origins for the active NODE_ENV.
 */
export function getAllowedOrigins(): string[] {
  const configured = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  const base =
    process.env.NODE_ENV === 'production'
      ? PRODUCTION_ORIGINS
      : [...PRODUCTION_ORIGINS, ...DEV_ORIGINS];
  return Array.from(new Set([...base, ...configured]));
}

/**
 * Validates whether an incoming Origin header matches an explicitly allowed GOZIPP origin.
 */
export function isAllowedOrigin(origin?: string): boolean {
  if (!origin) return true; // Native mobile / server-to-server requests without Origin header
  const normalized = origin.trim().toLowerCase();
  const allowed = getAllowedOrigins().map((o) => o.toLowerCase());
  if (allowed.includes(normalized)) return true;
  if (/^https:\/\/((www|driver|admin|api|org|network)\.)?gozipp\.(app|com)$/.test(normalized)) {
    return true;
  }
  if (
    process.env.NODE_ENV !== 'production' &&
    /^http:\/\/(localhost|127\.0\.0\.1):[0-9]+$/.test(normalized)
  ) {
    return true;
  }
  return false;
}

/**
 * Express / Socket.IO CORS origin callback enforcing the GOZIPP allowlist.
 */
export function corsOriginValidator(
  origin: string | undefined,
  callback: (err: Error | null, allow?: boolean) => void,
): void {
  if (isAllowedOrigin(origin)) {
    callback(null, true);
    return;
  }
  corsLogger.warn(`Blocked request from unauthorized CORS origin: ${origin}`);
  callback(new Error(`Origin ${origin} not allowed by CORS policy`), false);
}
