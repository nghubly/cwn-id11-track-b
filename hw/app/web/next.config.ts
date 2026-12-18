import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  output: 'standalone',
  poweredByHeader: false,
  serverExternalPackages: ['pg', 'sharp'],
  experimental: {
    authInterrupts: true, // forbidden() → HTTP 403 on pages (G12)
    serverActions: { bodySizeLimit: '200mb' },
  },
};

export default nextConfig;
