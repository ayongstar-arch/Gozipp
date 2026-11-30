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
      ],
    };
  },
};

module.exports = nextConfig;
