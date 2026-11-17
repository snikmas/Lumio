import type { Metadata, Viewport } from 'next'
import {PRODUCT_NAME} from '@/lib/branding'
import './globals.css'
import './companion.css'
import './redesign-pages.css'

export const metadata: Metadata = {
  title: `${PRODUCT_NAME} · 留学申请工作台`,
  description: '探索已核对的留学项目，整理个人资料与申请材料。',
  icons: {
    icon: [
      {
        url: '/icon-light-32x32.png',
        media: '(prefers-color-scheme: light)',
      },
      {
        url: '/icon-dark-32x32.png',
        media: '(prefers-color-scheme: dark)',
      },
      {
        url: '/icon.svg',
        type: 'image/svg+xml',
      },
    ],
    apple: '/apple-icon.png',
  },
}

export const viewport: Viewport = {
  colorScheme: 'light',
  themeColor: '#f5f6f2',
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  return (
    <html lang="zh-CN">
      <body className="antialiased">
        {children}
      </body>
    </html>
  )
}
