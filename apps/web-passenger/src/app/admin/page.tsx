'use client';

import React, { useEffect } from 'react';
import { Shield, ExternalLink, Lock } from 'lucide-react';
import Link from 'next/link';

const STANDALONE_ADMIN_URL =
  process.env.NEXT_PUBLIC_ADMIN_URL || 'https://admin.gozipp.com';

/**
 * Security Hardening:
 * Admin operations have been consolidated into the standalone, MFA-enforced
 * `apps/web-admin` portal (admin.gozipp.com) with zero hardcoded credentials
 * exposed inside the public passenger application bundle.
 */
export default function AdminRedirectPage() {
  useEffect(() => {
    if (typeof window !== 'undefined' && process.env.NEXT_PUBLIC_ADMIN_URL) {
      window.location.replace(process.env.NEXT_PUBLIC_ADMIN_URL);
    }
  }, []);

  return (
    <div className="min-h-screen bg-[#04070B] text-white flex items-center justify-center p-6 font-kanit">
      <div className="max-w-md w-full bg-slate-900/90 border border-emerald-500/25 rounded-3xl p-8 text-center space-y-6 shadow-2xl">
        <div className="w-16 h-16 mx-auto rounded-2xl bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center text-[#A3FF3F]">
          <Shield className="w-8 h-8" />
        </div>

        <div className="space-y-2">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-[11px] font-bold text-[#A3FF3F]">
            <Lock className="w-3 h-3" />
            Standalone Admin Portal Only
          </div>
          <h1 className="text-2xl font-black tracking-tight">GOZIPP Control Center</h1>
          <p className="text-sm text-slate-400 leading-relaxed">
            เพื่อความปลอดภัยสูงสุดตามมาตรฐานสากล ระบบผู้ดูแลได้ถูกแยกไปยังพอร์ทัลเฉพาะทางที่รองรับการยืนยันตัวตน 2 ชั้น (TOTP MFA) แล้ว
          </p>
        </div>

        <div className="space-y-3">
          <a
            href={STANDALONE_ADMIN_URL}
            className="w-full py-3.5 px-5 rounded-2xl bg-[#A3FF3F] hover:bg-[#b5ff63] text-slate-950 font-black text-sm flex items-center justify-center gap-2 transition-all shadow-lg shadow-emerald-500/20"
          >
            <span>เข้าสู่ศูนย์ควบคุม Admin</span>
            <ExternalLink className="w-4 h-4" />
          </a>

          <Link
            href="/"
            className="block w-full py-3 rounded-2xl bg-white/5 hover:bg-white/10 text-slate-300 font-bold text-xs transition-colors"
          >
            กลับหน้าหลักผู้โดยสาร
          </Link>
        </div>
      </div>
    </div>
  );
}
