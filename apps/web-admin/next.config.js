const path = require('path');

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
