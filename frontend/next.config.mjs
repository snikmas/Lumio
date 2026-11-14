/** @type {import('next').NextConfig} */
const nextConfig = {
  experimental: { proxyTimeout: 300_000, proxyClientMaxBodySize: '21mb' },
  async rewrites() {
    return [{ source: '/api/:path*', destination: 'http://127.0.0.1:8769/api/:path*' }]
  },
  images: {
    unoptimized: true,
  },
}

export default nextConfig
