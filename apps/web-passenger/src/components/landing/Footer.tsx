'use client';

import Link from 'next/link';
import { Facebook, Twitter, Instagram, MapPin, Mail, Phone } from 'lucide-react';
import { APP_STORE_URL, PLAY_STORE_URL, SOCIAL_LINKS } from '@/lib/links';

export default function Footer() {
  return (
    <footer className="bg-[#04070B] border-t border-[#A3FF3F]/30 pt-20 pb-10">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-12 mb-16">
          {/* Brand Info */}
          <div className="space-y-6">
            <Link href="/" className="flex items-center gap-2 group inline-block">
              <div className="relative">
                <div className="absolute -inset-1.5 bg-gradient-to-r from-emerald-500/20 via-[#A3FF3F]/25 to-transparent rounded-2xl blur-md opacity-30 group-hover:opacity-100 transition duration-300 pointer-events-none" />
                <img loading="lazy" decoding="async" 
                  src="/brand/logo-gozipp-horizontal-transparent.png" 
                  alt="GOZIPP - RIDE FAST. MOVE SMART." 
                  className="relative h-16 md:h-20 w-auto object-contain drop-shadow-[0_0_25px_rgba(163,255,63,0.3)] group-hover:scale-105 transition-all duration-300" 
                />
              </div>
            </Link>
            <p className="text-gray-400 font-kanit text-sm leading-relaxed">
              แพลตฟอร์มวินมอเตอร์ไซค์ชุมชนยุคใหม่ที่มุ่งเน้นความยุติธรรม ปลอดภัย และยั่งยืนสำหรับทุกคนในชุมชน
            </p>
            <div className="flex gap-4">
              {SOCIAL_LINKS.map((l) => (
                <a key={l.key} href={l.url} target="_blank" rel="noopener noreferrer" aria-label={l.label} className="w-10 h-10 rounded-full bg-gray-900 flex items-center justify-center text-gray-400 hover:bg-[#A3FF3F] hover:text-[#04070B] transition-all hover:shadow-[0_0_15px_rgba(163,255,63,0.5)]">
                  {l.key === 'facebook' ? <Facebook className="w-5 h-5" /> : l.key === 'x' ? <Twitter className="w-5 h-5" /> : <Instagram className="w-5 h-5" />}
                </a>
              ))}
            </div>
          </div>

          {/* Quick Links */}
          <div>
            <h4 className="text-white font-bold font-kanit mb-6 text-lg">การนำทาง</h4>
            <ul className="space-y-3">
              {['หน้าแรก', 'สำหรับผู้โดยสาร', 'สำหรับคนขับ', 'ฟีเจอร์', 'คำถามที่พบบ่อย'].map((link, idx) => (
                <li key={idx}>
                  <Link href="/" className="text-gray-400 hover:text-[#A3FF3F] font-kanit text-sm transition-colors">
                    {link}
                  </Link>
                </li>
              ))}
            </ul>
          </div>

          {/* Legal */}
          <div>
            <h4 className="text-white font-bold font-kanit mb-6 text-lg">นโยบาย</h4>
            <ul className="space-y-3">
              {[['ข้อกำหนดการใช้งาน', '/terms'], ['นโยบายความเป็นส่วนตัว', '/privacy'], ['นโยบายคุกกี้', '/privacy#cookies'], ['ข้อกำหนดสำหรับคนขับ', '/terms#drivers']].map(([link, href], idx) => (
                <li key={idx}>
                  <Link href={href} className="text-gray-400 hover:text-[#A3FF3F] font-kanit text-sm transition-colors">
                    {link}
                  </Link>
                </li>
              ))}
            </ul>
          </div>

          {/* Contact */}
          <div>
            <h4 className="text-white font-bold font-kanit mb-6 text-lg">ติดต่อเรา</h4>
            <ul className="space-y-4">
              <li className="flex items-start gap-3 text-gray-400 font-kanit text-sm">
                <MapPin className="w-5 h-5 text-[#A3FF3F] flex-shrink-0" />
                <span>98/139 ถนนศรีนครินทร์ ต.บางเมืองใหม่<br />อ.เมืองสมุทรปราการ จ.สมุทรปราการ 10270</span>
              </li>
              <li className="flex items-start gap-3 text-gray-400 font-kanit text-sm">
                <Phone className="w-5 h-5 text-[#A3FF3F] flex-shrink-0" />
                <a href="tel:0952387891" className="-my-3 py-3 hover:text-white transition-colors">
                  095-238-7891<br />เวลา 08:00–17:00 น.
                </a>
              </li>
              <li className="flex items-center gap-3 text-gray-400 font-kanit text-sm">
                <Mail className="w-5 h-5 text-[#A3FF3F] flex-shrink-0" />
                <span>gozippapp@gmail.com</span>
              </li>
            </ul>
          </div>
        </div>

        <div className="border-t border-gray-900 pt-8 flex flex-col md:flex-row justify-between items-center gap-4">
          <p className="text-gray-500 font-kanit text-sm">
            © {new Date().getFullYear()} GOZIPP. All rights reserved.
          </p>
          <div className="flex gap-4 items-center">
             {APP_STORE_URL && (
               <a href={APP_STORE_URL} target="_blank" rel="noopener noreferrer" className="hover:opacity-80 transition-opacity">
                 <img loading="lazy" decoding="async" src="https://upload.wikimedia.org/wikipedia/commons/3/3c/Download_on_the_App_Store_Badge.svg" alt="App Store" className="h-8 object-contain" />
               </a>
             )}
             {PLAY_STORE_URL && (
               <a href={PLAY_STORE_URL} target="_blank" rel="noopener noreferrer" className="hover:opacity-80 transition-opacity">
                 <img loading="lazy" decoding="async" src="https://upload.wikimedia.org/wikipedia/commons/7/78/Google_Play_Store_badge_EN.svg" alt="Google Play" className="h-8 object-contain" />
               </a>
             )}
          </div>
        </div>
      </div>
    </footer>
  );
}
