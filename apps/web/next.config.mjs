/**
 * The browser talks only to this origin: /api/* is proxied to the NestJS API (loopback by default), so the session
 * cookie the API sets is first-party and HttpOnly, and no CORS is needed.
 */
const API = process.env.ACS_API_URL ?? 'http://127.0.0.1:4000';

/** @type {import('next').NextConfig} */
export default {
  reactStrictMode: true,
  poweredByHeader: false,
  // Dev server reached as http://127.0.0.1:<port> (loopback) as well as localhost.
  allowedDevOrigins: ['127.0.0.1'],
  // The dev badge sat on top of the sidebar's account row (bottom-left).
  devIndicators: { position: 'bottom-right' },
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${API}/:path*` }];
  },
  async headers() {
    return [{
      source: '/:path*',
      headers: [
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'no-referrer' },
        { key: 'X-Frame-Options', value: 'DENY' },
      ],
    }];
  },
};
