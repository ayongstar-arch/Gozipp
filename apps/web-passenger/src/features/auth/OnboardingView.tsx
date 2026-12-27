'use client';
import React, { useEffect } from 'react';
import { ArrowRight } from 'lucide-react';
import { useAuthStore } from '../../stores/authStore';
import InstallPwaPrompt from '../../components/InstallPwaPrompt';
import { useT } from '@/lib/i18n';
import AuthShell from './AuthShell';

const OnboardingView: React.FC = () => {
  const t = useT();
  const setAuthStep = useAuthStore((state) => state.setAuthStep);
  const setUser = useAuthStore((state) => state.setUser);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const savedPhone = localStorage.getItem('gozipp_saved_phone');
    const hasPin = localStorage.getItem('gozipp_has_pin') === 'true';
    const explicitSwitch = sessionStorage.getItem('gozipp_explicit_switch') === 'true';
    if (savedPhone && hasPin && !explicitSwitch) {
      const savedName = localStorage.getItem('gozipp_saved_name') || '';
      setUser({
        id: '',
        name: savedName,
        phone: savedPhone,
        email: '',
        avatarSeed: 'user',
        pointsBalance: 0,
        freeRidesRemaining: 0,
      });
      setAuthStep('LOGIN_PIN');
    }
  }, [setAuthStep, setUser]);

  return (
    <AuthShell
      heroLogo="square"
      title={t('เรียกวินและแท็กซี่ใกล้คุณ')}
      subtitle={t('เข้าถึงคนขับจริงในพื้นที่ จ่ายค่าโดยสารตรงกับคนขับ 100%')}
    >
      <InstallPwaPrompt />

      <div className="space-y-3 pt-2">
        <button
          type="button"
          onClick={() => setAuthStep('LOGIN')}
          className="w-full bg-[#A3FF3F] hover:bg-[#b5ff63] active:scale-[0.99] text-[#04070B] font-bold py-4 px-6 rounded-2xl text-base sm:text-lg flex items-center justify-center gap-2 transition-all shadow-[0_8px_24px_rgba(163,255,63,0.18)]"
        >
          <span>{t('เข้าสู่ระบบหรือสมัครใช้งาน')}</span>
          <ArrowRight className="w-5 h-5" aria-hidden="true" />
        </button>

        <button
          type="button"
          onClick={() => setAuthStep('REGISTER')}
          className="w-full bg-zinc-900 border border-zinc-700 hover:border-zinc-500 text-white font-semibold py-3.5 px-6 rounded-2xl text-base transition-colors"
        >
          {t('ลงทะเบียนผู้ใช้ใหม่')}
        </button>
      </div>
    </AuthShell>
  );
};

export default OnboardingView;
