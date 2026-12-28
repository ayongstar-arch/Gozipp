'use client';

import { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Menu, X, Globe, User, LogIn } from 'lucide-react';
import Link from 'next/link';

export default function Navbar() {
  const [scrolled, setScrolled] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  useEffect(() => {
    const handleScroll = () => {
      setScrolled(window.scrollY > 50);
    };
    window.addEventListener('scroll', handleScroll);
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileMenuOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [mobileMenuOpen]);

  const navLinks = [
    { name: 'หน้าแรก', href: '#' },
    { name: 'สำหรับผู้โดยสาร', href: '#passenger' },
    { name: 'สำหรับคนขับ', href: '#driver' },
    { name: 'วิธีการใช้งาน', href: '#how-it-works' },
    { name: 'คำถามที่พบบ่อย', href: '#faq' },
  ];

  return (
    <>
      <motion.nav
        initial={{ y: -100 }}
        animate={{ y: 0 }}
        transition={{ duration: 0.5 }}
        className={`fixed w-full top-0 z-50 transition-all duration-300 ${
          scrolled ? 'bg-[#0B1120]/80 backdrop-blur-xl border-b border-[#A3FF3F]/20 shadow-[0_4px_30px_rgba(163,255,63,0.1)] py-3' : 'bg-transparent py-5'
        }`}
      >
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex justify-between items-center">
            {/* Logo */}
            <Link href="/" className="flex items-center gap-3 group py-1">
              <div className="relative flex items-center">
                {/* Ambient glow behind logo */}
                <div className="absolute -inset-2 bg-gradient-to-r from-emerald-500/20 via-[#A3FF3F]/25 to-transparent rounded-2xl blur-lg opacity-40 group-hover:opacity-100 transition-all duration-500 pointer-events-none" />
                <img 
                  src="/brand/logo-gozipp-horizontal-transparent.png" 
                  alt="GOZIPP - RIDE FAST. MOVE SMART." 
                  className={`w-auto object-contain transition-all duration-300 group-hover:scale-[1.03] drop-shadow-[0_0_18px_rgba(163,255,63,0.35)] ${
                    scrolled 
                      ? 'h-8 sm:h-9 md:h-10' 
                      : 'h-9 sm:h-10 md:h-11'
                  }`} 
                />
              </div>
            </Link>

            {/* Desktop Menu */}
            <div className="hidden lg:flex items-center space-x-6 xl:space-x-8">
              {navLinks.map((link) => (
                <Link
                  key={link.name}
                  href={link.href}
                  className="text-gray-300 hover:text-[#A3FF3F] font-medium transition-colors text-sm uppercase tracking-wider whitespace-nowrap"
                >
                  {link.name}
                </Link>
              ))}
            </div>

            {/* Desktop Actions */}
            <div className="hidden lg:flex items-center space-x-4 shrink-0">
              <button type="button" className="text-gray-300 hover:text-white transition-colors flex items-center gap-1">
                <Globe className="w-4 h-4" />
                <span className="text-sm font-medium">TH</span>
              </button>
              <Link
                href="/passenger"
                className="text-white hover:text-[#A3FF3F] font-medium transition-colors flex items-center gap-2 text-sm whitespace-nowrap"
              >
                เข้าสู่ระบบ
              </Link>
              <Link
                href="/passenger"
                className="bg-[#A3FF3F] hover:bg-[#B7FF57] text-[#04070B] px-6 py-2.5 rounded-full font-bold transition-all shadow-[0_0_20px_rgba(163,255,63,0.3)] hover:shadow-[0_0_30px_rgba(163,255,63,0.6)] flex items-center gap-2 text-sm hover:scale-105 whitespace-nowrap"
              >
                สมัครผู้โดยสาร
              </Link>
            </div>

            {/* Mobile Menu Button */}
            <div className="lg:hidden flex items-center">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
                aria-label={mobileMenuOpen ? 'ปิดเมนู' : 'เปิดเมนู'}
                aria-expanded={mobileMenuOpen}
                className="text-white hover:text-[#A3FF3F] transition-colors p-2 min-w-[44px] min-h-[44px] flex items-center justify-center"
              >
                {mobileMenuOpen ? <X className="w-7 h-7" aria-hidden="true" /> : <Menu className="w-7 h-7" aria-hidden="true" />}
              </button>
            </div>
          </div>
        </div>
      </motion.nav>

      {/* Mobile Drawer */}
      <AnimatePresence>
        {mobileMenuOpen && (
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="เมนูหลัก"
            initial={{ opacity: 0, x: '100%' }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: '100%' }}
            transition={{ type: 'spring', bounce: 0, duration: 0.4 }}
            className="fixed inset-0 z-[60] bg-[#04070B] flex flex-col pt-[max(1.25rem,env(safe-area-inset-top))] pb-[max(2rem,env(safe-area-inset-bottom))] px-6 lg:hidden overflow-y-auto"
          >
            {/* Drawer Header with Single Brand Logo and Close Button */}
            <div className="flex items-center justify-between pb-5 mb-6 border-b border-gray-800">
              <Link href="/" onClick={() => setMobileMenuOpen(false)} className="flex items-center">
                <img
                  src="/brand/logo-gozipp-horizontal-transparent.png"
                  alt="GOZIPP"
                  className="h-9 w-auto object-contain"
                />
              </Link>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="w-11 h-11 min-w-[44px] min-h-[44px] bg-zinc-900 border border-zinc-700 hover:border-zinc-500 text-white rounded-full flex items-center justify-center transition-colors"
                aria-label="ปิดเมนู"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>
            <div className="flex flex-col space-y-6 flex-1">
              {navLinks.map((link) => (
                <Link
                  key={link.name}
                  href={link.href}
                  onClick={() => setMobileMenuOpen(false)}
                  className="text-2xl font-bold text-gray-300 hover:text-[#A3FF3F] transition-colors"
                >
                  {link.name}
                </Link>
              ))}
            </div>
            <div className="pb-10 space-y-4 flex flex-col">
              <Link
                href="/passenger"
                onClick={() => setMobileMenuOpen(false)}
                className="w-full text-center py-4 border border-gray-800 rounded-xl text-white font-bold text-lg"
              >
                เข้าสู่ระบบ
              </Link>
              <Link
                href="/passenger"
                onClick={() => setMobileMenuOpen(false)}
                className="w-full text-center py-4 bg-[#A3FF3F] text-[#04070B] rounded-xl font-bold text-lg shadow-[0_0_20px_rgba(163,255,63,0.3)]"
              >
                สมัครผู้โดยสาร
              </Link>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
