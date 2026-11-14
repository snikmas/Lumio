const backendPort = process.env.JINGDONG_BACKEND_PORT || '8769'
if (!/^\d+$/.test(backendPort) || Number(backendPort) < 1024 || Number(backendPort) > 65535) {
  throw new Error('JINGDONG_BACKEND_PORT must be a local port between 1024 and 65535.')
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  distDir: process.env.JINGDONG_NEXT_DIST_DIR || '.next',
  experimental: { proxyTimeout: 300_000, proxyClientMaxBodySize: '21mb' },
  async rewrites() {
    return [{ source: '/api/:path*', destination: `http://127.0.0.1:${backendPort}/api/:path*` }]
  },
  images: {
    unoptimized: true,
  },
}

export default nextConfig
