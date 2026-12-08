import type { MetadataRoute } from 'next';

const SITE_URL = (process.env.NEXT_PUBLIC_APP_URL || 'https://gozipp.app').replace(/\/$/, '');

/**
 * App screens (/admin, /passenger, /track, /network, /provider, /hospital-*) are NOT
 * disallowed here on purpose: they send `X-Robots-Tag: noindex` (next.config.js), and a
 * crawler must be able to fetch a page to see that header. Non-production Vercel builds
 * block everything so previews never compete with gozipp.app.
 */
export default function robots(): MetadataRoute.Robots {
  if (process.env.VERCEL_ENV && process.env.VERCEL_ENV !== 'production') {
    return { rules: [{ userAgent: '*', disallow: '/' }] };
  }
  return {
    rules: [{ userAgent: '*', allow: '/', disallow: ['/api/'] }],
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
