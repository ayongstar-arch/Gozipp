const path = require('path');

// The /api/v1/admin, /upload and /public rewrites below send traffic to the NestJS API.
// Without a backend URL in production they would silently target localhost.
const resolvedBackendUrl = process.env.NEST_API_URL || process.env.GOZIPP_API_URL || process.env.NEXT_PUBLIC_API_URL;
if (!resolvedBackendUrl && process.env.NODE_ENV === 'production') {
  throw new Error('web-admin: set NEST_API_URL (or GOZIPP_API_URL / NEXT_PUBLIC_API_URL) for production builds');
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  distDir: '.nxt',
  outputFileTracingRoot: path.join(__dirname, '../../'),
  images: {
    remotePatterns: [
      { protocol: 'http', hostname: 'localhost' },
      { protocol: 'https', hostname: 'gozipp.app' },
      { protocol: 'https', hostname: 'gozipp.com' },
      { protocol: 'https', hostname: '*.gozipp.com' },
      { protocol: 'https', hostname: '*.s3.amazonaws.com' },
      { protocol: 'https', hostname: '*.s3.ap-southeast-1.amazonaws.com' },
      { protocol: 'https', hostname: '*.cloudfront.net' },
    ],
  },
  turbopack: {
    root: path.join(__dirname, '../..'),
  },
  async rewrites() {
    const backendUrl = (
      process.env.NEST_API_URL ||
      process.env.GOZIPP_API_URL ||
      process.env.NEXT_PUBLIC_API_URL ||
      'http://localhost:3000'
    ).replace(/\/$/, '');

    return {
      // beforeFiles guarantees all /api/v1/admin/*, /upload/*, and /public/* requests
      // hit the real JWT + RBAC + AuditLog NestJS backend instead of legacy local route stubs.
      beforeFiles: [
        {
          source: '/api/v1/admin/:path*',
          destination: `${backendUrl}/api/v1/admin/:path*`,
        },
        {
          source: '/api/v1/upload/:path*',
          destination: `${backendUrl}/api/v1/upload/:path*`,
        },
        {
          source: '/api/v1/public/:path*',
          destination: `${backendUrl}/api/v1/public/:path*`,
        },
        {
          source: '/api/v1/network/:path*',
          destination: `${backendUrl}/api/v1/network/:path*`,
        },
        {
          source: '/api/v1/hospital-wheelchair/:path*',
          destination: `${backendUrl}/api/v1/hospital-wheelchair/:path*`,
        },
        {
          source: '/api/v1/auth/:path*',
          destination: `${backendUrl}/api/v1/auth/:path*`,
        },
      ],
    };
  },
  async headers() {
    const isProd = process.env.NODE_ENV === 'production';
    const csp = [
      "default-src 'self'",
      "base-uri 'self'",
      "object-src 'none'",
      "frame-ancestors 'none'",
      "form-action 'self'",
      `script-src 'self' 'unsafe-inline'${isProd ? '' : " 'unsafe-eval'"}`,
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://unpkg.com",
      "img-src 'self' data: blob: https://*.tile.openstreetmap.org https://*.basemaps.cartocdn.com https://server.arcgisonline.com https://*.arcgisonline.com https://*.s3.amazonaws.com https://*.s3.ap-southeast-1.amazonaws.com https://*.cloudfront.net https://*.supabase.co https://gozipp.app https://*.gozipp.app https://gozipp.com https://*.gozipp.com",
      "font-src 'self' data: https://fonts.gstatic.com",
      "connect-src 'self' https: wss: ws:",
      "frame-src 'none'",
    ].join('; ');
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: csp },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(self), geolocation=(self)' },
          { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
        ],
      },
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
