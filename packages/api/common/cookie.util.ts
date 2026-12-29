import { Response } from 'express';

/**
 * Cookies on `.gozipp.app` reach every GOZIPP site, so staff and passengers each have their own names.
 * Otherwise signing in to one signs the same browser out of the other.
 */
export const SESSION_COOKIES = {
    app: { access: 'access_token', refresh: 'refresh_token' },
    admin: { access: 'admin_access_token', refresh: 'admin_refresh_token' },
} as const;
export type SessionKind = keyof typeof SESSION_COOKIES;

interface RequestLike {
    originalUrl?: string;
    url?: string;
    headers?: Record<string, any>;
    cookies?: Record<string, string>;
}

function adminOrigins(): string[] {
    const fallback = process.env.NODE_ENV === 'production' ? 'https://admin.gozipp.app' : 'https://admin.gozipp.app,http://localhost:3002';
    return (process.env.ADMIN_ORIGINS || fallback).split(',').map((o) => o.trim().toLowerCase()).filter(Boolean);
}

/**
 * Which of the two sessions a request is about: admin routes and anything sent by the admin site are staff.
 * This only chooses between cookies the browser already sent; roles are still checked on the token.
 */
export function sessionKind(req: RequestLike | undefined): SessionKind {
    if (/^(\/api\/v1)?\/admin(\/|\?|$)/.test(String(req?.originalUrl || req?.url || ''))) return 'admin';
    let origin = String(req?.headers?.origin || '');
    if (!origin || origin === 'null') {
        try {
            origin = new URL(String(req?.headers?.referer || '')).origin;
        } catch {
            return 'app';
        }
    }
    return adminOrigins().includes(origin.toLowerCase()) ? 'admin' : 'app';
}

export function sessionCookie(req: RequestLike | undefined, which: 'access' | 'refresh' = 'access'): string | undefined {
    return req?.cookies?.[SESSION_COOKIES[sessionKind(req)][which]];
}

function cookieOptions(): any {
    return {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        domain: process.env.COOKIE_DOMAIN || undefined,
        path: '/',
    };
}

export function setAuthCookies(res: Response, accessToken?: string, refreshToken?: string, kind: SessionKind = 'app') {
    const names = SESSION_COOKIES[kind];
    if (accessToken) {
        res.cookie(names.access, accessToken, { ...cookieOptions(), maxAge: 15 * 60 * 1000 }); // 15 mins
    }
    if (refreshToken) {
        res.cookie(names.refresh, refreshToken, { ...cookieOptions(), maxAge: 30 * 24 * 60 * 60 * 1000 }); // 30 days
    }
}

export function clearAuthCookies(res: Response, kind: SessionKind = 'app') {
    const names = SESSION_COOKIES[kind];
    res.clearCookie(names.access, cookieOptions());
    res.clearCookie(names.refresh, cookieOptions());
}
