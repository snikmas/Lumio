/** @type {import('next').NextConfig} */
const nextConfig = {
  distDir: process.env.JINGDONG_NEXT_DIST_DIR || '.next',
  experimental: { proxyTimeout: 300_000, proxyClientMaxBodySize: '21mb' },
  images: {
    unoptimized: true,
  },
}

export default nextConfig
