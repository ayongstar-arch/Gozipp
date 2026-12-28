import React from 'react';
import type { Metadata } from 'next';
import { Noto_Sans_Thai, Inter, Prompt, Kanit } from 'next/font/google';
import './globals.css';
import 'leaflet/dist/leaflet.css';
import Providers from './providers';

const notoThai = Noto_Sans_Thai({
  subsets: ['thai'],
  weight: ['300', '400', '600', '700'],
  variable: '--font-noto-thai',
  display: 'swap',
});

const inter = Inter({
  subsets: ['latin'],
  variable: '--font-inter',
  display: 'swap',
});

const prompt = Prompt({
  subsets: ['thai'],
  weight: ['300', '400', '600'],
  variable: '--font-prompt',
  display: 'swap',
});

const kanit = Kanit({
  subsets: ['thai'],
  weight: ['600', '700', '800'],
  variable: '--font-kanit',
  display: 'swap',
});

// iPhone launch screens: [width, height, pixel ratio].
const SPLASH = [[375, 667, 2], [414, 896, 2], [414, 896, 3], [375, 812, 3], [390, 844, 3], [428, 926, 3], [393, 852, 3], [430, 932, 3], [402, 874, 3], [420, 912, 3], [440, 956, 3]];
const startupImage = SPLASH.map(([w, h, r]) => ({
  url: `/splash/${w}x${h}@${r}x.png`,
  media: `(device-width: ${w}px) and (device-height: ${h}px) and (-webkit-device-pixel-ratio: ${r}) and (orientation: portrait)`,
}));

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_APP_URL || 'https://gozipp.app'),
  title: 'GOZIPP – แอปเรียกวินอัจฉริยะ รวดเร็ว ปลอดภัย',
  description: 'จองรถมอเตอร์ไซค์รับจ้างได้ทันทีกับ GOZIPP ปลอดภัย ฉลาด และราคาประหยัด เพื่อการเดินทางในเมืองที่ไร้ขีดจำกัด',
  manifest: '/manifest.json',
  openGraph: {
    title: 'GOZIPP – แอปเรียกวินที่คนไทยไว้วางใจ',
    description: 'จุดเริ่มความเร็ว เพื่อทุกการเดินทาง ไปกับ GOZIPP',
    url: 'https://gozipp.app',
    siteName: 'GOZIPP',
    images: [
      {
        url: '/og-gozipp.png',
        width: 1200,
        height: 630,
      },
    ],
    locale: 'th_TH',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'GOZIPP – แอปเรียกวินที่คนไทยไว้วางใจ',
    description: 'จุดเริ่มความเร็ว เพื่อทุกการเดินทาง ไปกับ GOZIPP',
    images: ['/og-gozipp.png'],
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: 'GOZIPP',
    startupImage,
  },
  formatDetection: {
    telephone: false,
  },
};

export const viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover' as const,
  themeColor: '#04070B',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="th" className={`${notoThai.variable} ${inter.variable} ${prompt.variable} ${kanit.variable} bg-[#04070B] text-slate-50`}>
      <body className="bg-[#04070B] text-slate-50 antialiased overflow-x-hidden selection:bg-[#A3FF3F]/30 selection:text-[#A3FF3F] min-h-screen overscroll-none touch-pan-y">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
