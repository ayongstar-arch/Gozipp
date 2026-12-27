'use client';
import React from 'react';
import { Phone, ChevronRight, ShieldCheck } from 'lucide-react';
import { useAuthStore } from '../../stores/authStore';
import { useT } from '@/lib/i18n';
import AuthShell from './AuthShell';

const RegisterMethodView: React.FC = () => {
  const t = useT();
  const setAuthStep = useAuthStore((state) => state.setAuthStep);

  return (
    <AuthShell
      title={t('สมัครสมาชิกใหม่')}
      subtitle={t('ยืนยันเบอร์โทรศัพท์ครั้งแรกด้วย OTP แล้วตั้ง PIN เพื่อเข้าใช้งานครั้งถัดไป')}
      onBack={() => setAuthStep('LOGIN')}
      footer={
        <div className="flex items-start gap-2.5 text-xs text-zinc-400 leading-relaxed">
          <ShieldCheck className="w-4 h-4 text-[#A3FF3F] shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <p className="text-zinc-200 font-semibold">{t('ข้อมูลของคุณปลอดภัย')}</p>
            <p>{t('เราปกป้องข้อมูลส่วนบุคคลตามมาตรฐานสากล')}</p>
          </div>
        </div>
      }
    >
      <button
        type="button"
        onClick={() => setAuthStep('REGISTER')}
        className="w-full bg-zinc-900 border border-[#A3FF3F]/60 hover:bg-zinc-800 rounded-2xl p-4 flex items-center gap-4 transition-colors text-left"
      >
        <div className="w-11 h-11 rounded-xl bg-[#A3FF3F]/15 text-[#A3FF3F] flex items-center justify-center shrink-0">
          <Phone className="w-5 h-5" aria-hidden="true" />
        </div>
        <div className="flex-1">
          <div className="text-white font-bold text-base">{t('เบอร์โทรศัพท์มือถือ')}</div>
          <p className="text-zinc-300 text-xs mt-0.5">{t('ยืนยันเบอร์และตั้ง PIN 6 หลักครั้งแรก')}</p>
        </div>
        <ChevronRight className="w-5 h-5 text-[#A3FF3F] shrink-0" aria-hidden="true" />
      </button>
    </AuthShell>
  );
};

export default RegisterMethodView;
