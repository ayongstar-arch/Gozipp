import React from 'react';
import type { Metadata } from 'next';
import './globals.css';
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

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="th" className="bg-slate-950 text-slate-50">
      <body className="bg-slate-950 text-slate-50 antialiased overflow-x-hidden">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
