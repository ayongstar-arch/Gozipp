import React from 'react';
import { useAuthStore } from '../../stores/authStore';
import { useUIStore } from '../../stores/uiStore';
import { useActivePromotion } from '../../hooks/useActivePromotion';
import InstallPwaPrompt from '../../components/InstallPwaPrompt';
import { API_BASE_URL } from '@/constants';
import { motion } from 'framer-motion';
import { useT } from '@/lib/i18n';

const OnboardingView: React.FC = () => {
  const t = useT();
  const setAuthStep = useAuthStore((state) => state.setAuthStep);
  const setUser = useAuthStore((state) => state.setUser);
  const setToastMessage = useUIStore((state) => state.setToastMessage);
  const { newPassengerPoints } = useActivePromotion();

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const savedPhone = localStorage.getItem('gozipp_saved_phone');
    const explicitSwitch = sessionStorage.getItem('gozipp_explicit_switch') === 'true';
    if (savedPhone && !explicitSwitch) {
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

  const containerVariants = {
    hidden: { opacity: 0 },
    visible: { opacity: 1, transition: { staggerChildren: 0.1 } }
  };

  const itemVariants = {
    hidden: { opacity: 0, y: 20 },
    visible: { opacity: 1, y: 0, transition: { duration: 0.6, ease: 'easeOut' } }
  };

  const handleGoogleLogin = () => {
    window.location.href = API_BASE_URL + '/auth/google?type=PASSENGER';
  };

  const handleAppleLogin = () => {
    setToastMessage('ระบบล็อกอินด้วย Apple ID ยังไม่เปิดให้บริการในขณะนี้');
  };

  return (
    <div className="flex flex-col justify-between h-[100dvh] bg-black font-kanit selection:bg-[#39B54A]/30 relative overflow-hidden text-white">
      
      <InstallPwaPrompt />

      {/* Main Content Area (Logo + Slogans) */}
      <motion.div 
        variants={containerVariants}
        initial="hidden"
        animate="visible"
        className="flex-1 flex flex-col items-center justify-start mt-0 space-y-2 relative z-10 w-full pt-8"
      >
        {/* Background SVG Cityscape anchored to the bottom of THIS container (above dock) */}
        <div className="absolute bottom-0 left-0 right-0 h-[45vh] pointer-events-none z-0 overflow-hidden flex items-end w-full">
          <div className="absolute inset-0 bg-gradient-to-t from-black via-transparent to-black z-10"></div>
          <img src="/bg-city-realistic.png" alt="Cityscape" className="w-full h-full object-cover object-bottom opacity-80 mix-blend-screen" />
        </div>
        {/* Radial glow background wrapper */}
        <motion.div 
          variants={itemVariants} 
          className="relative flex items-center justify-center w-48 h-48 mx-auto mix-blend-screen"
        >
          {/* Radial Glow Effect */}
          <div 
            className="absolute inset-0 rounded-full pointer-events-none scale-125"
            style={{
              background: 'radial-gradient(circle, rgba(163,255,63,0.12) 0%, transparent 65%)'
            }}
          />
          <img 
            src="/logo-gozipp.png" 
            alt="GOZIPP Logo" 
            className="w-40 h-auto relative z-10 object-contain contrast-125"
          />
        </motion.div>
        
        {/* Texts */}
        <motion.div variants={itemVariants} className="space-y-2.5 text-center mt-2">
          <h1 className="text-3xl lg:text-4xl font-extrabold text-white tracking-tight drop-shadow-lg">
            {t('เรียกวินใกล้คุณ')}
          </h1>
          <p className="text-gray-100 font-medium text-lg drop-shadow-md">
            {t('เข้าถึงคนขับจริงในพื้นที่')}
          </p>
          <p className="text-gray-400 font-medium text-sm drop-shadow">
            {t('สมัครครั้งแรกด้วย OTP จากนั้นเข้าใช้งานด้วย PIN')}
          </p>
        </motion.div>
      </motion.div>

      {/* Actions Area - Glassmorphism Dock */}
      <motion.div 
        initial={{ opacity: 0, y: 40 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.3, duration: 0.6 }}
        className="relative z-20 w-full flex flex-col space-y-3.5 bg-black/40 backdrop-blur-2xl border-t border-white/5 px-6 pt-5 pb-8 shadow-[0_-20px_40px_rgba(0,0,0,0.5)]"
      >
        {/* Dynamic New Passenger Promotion Badge */}
        {newPassengerPoints > 0 && (
          <motion.div
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            className="mx-auto flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-bold tracking-wide shadow-sm"
          >
            <span className="text-sm">🎁</span>
            <span>{t('สมัครสมาชิกใหม่วันนี้ รับแต้มฟรี')} <strong>{newPassengerPoints} แต้ม</strong></span>
          </motion.div>
        )}

        {/* Primary Action */}
        <motion.button
          whileHover={{ scale: 1.02 }}
          whileTap={{ scale: 0.98 }}
          onClick={() => setAuthStep('REGISTER')} 
          className="bg-gradient-to-b from-[#4ADE80] to-[#22C55E] text-black font-extrabold w-full py-4 rounded-3xl text-lg flex items-center justify-center gap-2 shadow-[0_0_20px_rgba(57,181,74,0.2)] hover:shadow-[0_0_30px_rgba(57,181,74,0.4)] border border-white/20 transition-shadow"
        >
          <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M14 5l7 7m0 0l-7 7m7-7H3" />
          </svg>
          ลงทะเบียนใช้งาน {newPassengerPoints > 0 ? `• รับฟรี ${newPassengerPoints} แต้ม` : ''}
        </motion.button>

        {/* Divider */}
        <div className="flex items-center w-full px-2 mt-2">
          <div className="flex-1 h-px bg-white/5"></div>
          <span className="px-4 text-sm font-medium text-gray-500 tracking-wide">{t('หรือ')}</span>
          <div className="flex-1 h-px bg-white/5"></div>
        </div>

        {/* Footer Link */}
        <div className="text-center pt-2">
          <p className="text-gray-400 font-medium text-sm mb-4 tracking-wide text-balance">{t('มีบัญชีอยู่แล้ว?')}</p>
          <motion.button
            whileHover={{ scale: 1.02, backgroundColor: 'rgba(255,255,255,0.1)' }}
            whileTap={{ scale: 0.98 }}
            onClick={() => setAuthStep('LOGIN')} 
            className="w-full bg-white/5 border border-white/5 text-white font-bold py-3.5 rounded-3xl text-lg backdrop-blur-sm transition-colors shadow-sm"
          >
            {t('เข้าสู่ระบบ')}
          </motion.button>
        </div>
      </motion.div>
    </div>
  );
};

export default OnboardingView;
