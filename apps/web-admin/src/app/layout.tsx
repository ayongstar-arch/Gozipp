import React from 'react';
import type { Metadata } from 'next';
import { Noto_Sans_Thai, Inter, Prompt, Kanit } from 'next/font/google';
import './globals.css';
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

export const metadata: Metadata = {
  title: 'GOZIPP Control Center – ศูนย์บริหารปฏิบัติการวินและแท็กซี่',
  description: 'ศูนย์ควบคุมและบริหารจัดการแพลตฟอร์ม GOZIPP แบบ Real-time รองรับวินมอเตอร์ไซค์ แท็กซี่มิเตอร์ DLT ระบบ KYC PDPA และศูนย์ความปลอดภัย SOS',
  manifest: '/manifest.json',
  icons: {
    icon: '/logo-gozipp-symbol-transparent.png',
    apple: '/logo-gozipp-symbol-transparent.png',
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="th" className={`${notoThai.variable} ${inter.variable} ${prompt.variable} ${kanit.variable}`}>
      <body className="bg-slate-950 text-slate-50 antialiased overflow-x-hidden">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
