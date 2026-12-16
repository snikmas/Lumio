/** @type {import('next').NextConfig} */
const nextConfig = {
  distDir: process.env.JINGDONG_NEXT_DIST_DIR || '.next',
  // One approved question may carry three 20 MiB files plus its metadata.
  experimental: { proxyTimeout: 300_000, proxyClientMaxBodySize: '61mb' },
  images: {
    unoptimized: true,
  },
}

export default nextConfig
