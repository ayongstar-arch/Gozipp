import type { NextRequest } from 'next/server';

/**
 * Phase 1 of the auth consolidation plan: record every hit on the legacy
 * Next.js auth routes in web-admin so we can prove they are unused before
 * deleting them. Logs one JSON line per request; no body, phone number,
 * token or cookie is logged. Search logs for "LEGACY_AUTH_HIT".
 */
export function logLegacyAuthHit(route: string, req: NextRequest): void {
  try {
    console.warn(
      JSON.stringify({
        event: 'LEGACY_AUTH_HIT',
        route,
        at: new Date().toISOString(),
        userAgent: (req.headers.get('user-agent') || '').slice(0, 160),
        referer: req.headers.get('referer') || null,
        origin: req.headers.get('origin') || null,
      }),
    );
  } catch {
    // Logging must never break the request.
  }
}
