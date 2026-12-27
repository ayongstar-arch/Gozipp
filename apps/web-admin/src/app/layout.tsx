import React from 'react';
import type { Metadata, Viewport } from 'next';
import './globals.css';
import 'leaflet/dist/leaflet.css';
import Providers from './providers';

export const metadata: Metadata = {
  title: 'GOZIPP Control Center – ศูนย์บริหารปฏิบัติการวินและแท็กซี่',
  description: 'ศูนย์ควบคุมและบริหารจัดการแพลตฟอร์ม GOZIPP แบบ Real-time รองรับวินมอเตอร์ไซค์ แท็กซี่มิเตอร์ DLT ระบบ KYC PDPA และศูนย์ความปลอดภัย SOS',
  manifest: '/manifest.json',
  icons: {
    icon: '/logo-gozipp-symbol-transparent.png',
    apple: '/logo-gozipp-symbol-transparent.png',
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#020617',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="th" className="bg-slate-950 text-slate-50">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=Noto+Sans+Thai:wght@400;500;600;700;800&display=swap"
        />
      </head>
      <body className="bg-slate-950 text-slate-50 antialiased overflow-x-hidden">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
