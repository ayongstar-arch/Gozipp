/** @type {import('next').NextConfig} */
const path = require('path');

/**
 * Next.js configuration for the Passenger app.
 * Adjusted for Windows build environment:
 *   - Removed turbopack root config (incompatible on Windows).
 *   - Set a custom distDir to avoid permission issues.
 */
const nextConfig = {
  reactStrictMode: true,
  distDir: '.nxt', // custom output directory to avoid EPERM errors
  outputFileTracingRoot: path.join(__dirname, '../../'), // monorepo root
  images: {
    remotePatterns: [
      { protocol: 'http', hostname: 'localhost' },
      { protocol: 'https', hostname: 'gozipp.app' },
      { protocol: 'https', hostname: '*.gozipp.app' },
      { protocol: 'https', hostname: '*.s3.amazonaws.com' },
      { protocol: 'https', hostname: '*.s3.ap-southeast-1.amazonaws.com' },
      { protocol: 'https', hostname: '*.cloudfront.net' },
    ],
  },
  async rewrites() {
    const backendUrl =
      process.env.NEST_API_URL ||
      process.env.GOZIPP_API_URL ||
      process.env.NEXT_PUBLIC_API_URL ||
      'https://gozipp-api-staging-production.up.railway.app';
    // Ensure no trailing slash when concatenating
    const cleanUrl = backendUrl.replace(/\/$/, '');
    return [
      {
        source: '/api/v1/:path*',
        destination: `${cleanUrl}/api/v1/:path*`,
      },
    ];
  },
  async headers() {
    const isProd = process.env.NODE_ENV === 'production';
    const csp = [
      "default-src 'self'",
      "base-uri 'self'",
      "object-src 'none'",
      "frame-ancestors 'none'",
      "form-action 'self'",
      `script-src 'self' 'unsafe-inline'${isProd ? '' : " 'unsafe-eval'"} https://apis.google.com https://www.google.com https://www.recaptcha.net https://*.firebaseapp.com https://*.gstatic.com https://challenges.cloudflare.com https://cdn.omise.co`,
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://unpkg.com",
      "img-src 'self' data: blob: https://tile.openstreetmap.org https://*.tile.openstreetmap.org https://server.arcgisonline.com https://*.arcgisonline.com https://*.s3.amazonaws.com https://*.s3.ap-southeast-1.amazonaws.com https://*.cloudfront.net https://*.supabase.co https://gozipp.app https://*.gozipp.app https://*.omise.co",
      "font-src 'self' data: https://fonts.gstatic.com",
      "connect-src 'self' https: wss: ws:",
      "frame-src 'self' https://www.google.com https://www.recaptcha.net https://*.firebaseapp.com https://challenges.cloudflare.com",
    ].join('; ');
    // App screens, private tracking links and the admin console must never be indexed.
    const noindex = [{ key: 'X-Robots-Tag', value: 'noindex, nofollow' }];
    const appRoutes = ['/admin', '/passenger', '/track', '/network', '/provider', '/hospital-wheelchair', '/hospital-staff', '/api'];
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: csp },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(self), microphone=(self), geolocation=(self)' },
          { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
        ],
      },
      { source: '/sw.js', headers: [{ key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' }] },
      ...appRoutes.map((route) => ({ source: `${route}/:path*`, headers: noindex })),
    ];
  },
  webpack(config) {
    config.resolve = config.resolve || {};
    config.resolve.modules = [
      path.resolve(__dirname, 'node_modules'),
      path.resolve(__dirname, '../../node_modules'),
    ];
    config.resolve.fallback = {
      ...(config.resolve.fallback || {}),
      buffer: false,
      process: false,
    };
    return config;
  },
};

module.exports = nextConfig;
