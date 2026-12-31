'use client';

import React from 'react';
import { useAuthStore } from '@/stores/authStore';
import { useUIStore } from '@/stores/uiStore';
import { useAuth } from '@/hooks/useAuth';

// Auth Views
import OnboardingView from '@/features/auth/OnboardingView';
import LoginView from '@/features/auth/LoginView';
import RegisterMethodView from '@/features/auth/RegisterMethodView';
import RegisterView from '@/features/auth/RegisterView';
import OtpView from '@/features/auth/OtpView';
import PinView from '@/features/auth/PinView';
import SwitchView from '@/features/auth/SwitchView';

// App Views
import ToastHost from '@/components/ToastHost';
import AppLayout from '@/components/AppLayout';
import HomeView from '@/features/booking/HomeView';
import WalletView from '@/features/wallet/WalletView';
import HistoryView from '@/features/history/HistoryView';
import ProfileView from '@/features/auth/ProfileView';
import TrackingView from '@/features/tracking/TrackingView';
import { useRideStore } from '@/stores/rideStore';
import { restoreActiveRide } from '@/lib/activeRide';
import { useT } from '@/lib/i18n';
import { finishLink, takeSwitchCode } from '@/lib/roleSwitch';

export default function PassengerPage() {
  const t = useT();
  const { authStep, user, otpPurpose } = useAuthStore();
  const { activeTab } = useUIStore();
  const { restoreSession, requestOtp } = useAuth();
  const { currentTripId, rideStatus } = useRideStore();
  const [isBooting, setIsBooting] = React.useState(true);
  const [switchCode, setSwitchCode] = React.useState<string | null>(null);
  const isTracking = Boolean(currentTripId && ['ACCEPTED', 'DRIVER_ARRIVED', 'IN_PROGRESS'].includes(rideStatus || ''));
  const setAuthStep = useAuthStore((state) => state.setAuthStep);
  const setOtpPurpose = useAuthStore((state) => state.setOtpPurpose);
  const setUser = useAuthStore((state) => state.setUser);

  // Handed over from the driver app, on a fresh page or one that is already open.
  React.useEffect(() => {
    const check = () => {
      const code = takeSwitchCode();
      if (code) setSwitchCode(code);
    };
    check();
    window.addEventListener('hashchange', check);
    return () => window.removeEventListener('hashchange', check);
  }, []);
  React.useEffect(() => {
    if (authStep !== 'APP_SHELL') return;
    finishLink();
    void restoreActiveRide();
  }, [authStep]);

  React.useEffect(() => {
    let active = true;

    // Only jump straight to LOGIN_PIN when a verified PIN exists on this device
    if (typeof window !== 'undefined') {
      const savedPhone = localStorage.getItem('gozipp_saved_phone');
      const hasPin = localStorage.getItem('gozipp_has_pin') === 'true';
      const explicitSwitch = sessionStorage.getItem('gozipp_explicit_switch') === 'true';
      const isPinPassed = sessionStorage.getItem('gozipp_pin_passed') === 'true';

      if (savedPhone && hasPin && !explicitSwitch && !isPinPassed) {
        const savedName = localStorage.getItem('gozipp_saved_name') || '';
        const savedId = localStorage.getItem('gozipp_passenger_id') || '';
        if (!useAuthStore.getState().user?.phone) {
          setUser({
            id: savedId,
            name: savedName,
            phone: savedPhone,
            email: '',
            avatarSeed: 'user',
            pointsBalance: 0,
            freeRidesRemaining: 0,
          });
        }
        setAuthStep('LOGIN_PIN');
      } else if (!hasPin && useAuthStore.getState().authStep === 'LOGIN_PIN') {
        setAuthStep('LOGIN');
      }

      // Capture referral code from URL if arriving via referral link/QR
      try {
        const params = new URLSearchParams(window.location.search);
        const ref = params.get('ref') || params.get('code');
        if (ref) {
          localStorage.setItem('gozipp_referrer_code', ref.trim().toUpperCase());
        }
      } catch {
        // Silently ignore URL parsing errors
      }
    }

    const fallbackTimer = setTimeout(() => {
      if (active) setIsBooting(false);
    }, 600);

    restoreSession().finally(() => {
      if (active) {
        clearTimeout(fallbackTimer);
        setIsBooting(false);
      }
    });

    return () => {
      active = false;
      clearTimeout(fallbackTimer);
    };
  }, [restoreSession, setAuthStep, setUser]);

  if (switchCode) return <SwitchView code={switchCode} onDone={() => setSwitchCode(null)} />;

  if (isBooting) {
    return (
      <div className="gz-app min-h-[100dvh] bg-[#04070B] flex items-center justify-center px-6">
        <ToastHost />
        <div className="flex flex-col items-center gap-4 text-center">
          <img
            src="/brand/logo-gozipp-square-transparent.png"
            alt="GOZIPP"
            className="w-24 h-24 object-contain"
          />
          <div>
            <div className="text-2xl font-bold font-heading tracking-tight text-white">GOZIPP</div>
            <div className="text-zinc-400 text-sm mt-1">{t('เรียกวินและแท็กซี่ใกล้คุณ รวดเร็ว ปลอดภัย')}</div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className={
        authStep !== 'APP_SHELL'
          ? 'gz-app min-h-[100dvh] w-full flex flex-col bg-black text-white overflow-y-auto overflow-x-hidden box-border'
          : 'gz-app h-[100dvh] max-h-[100dvh] w-full flex flex-col bg-slate-950 overflow-hidden box-border'
      }
    >
      <ToastHost />
      {authStep !== 'APP_SHELL' ? (
        <div className="flex-1 flex flex-col max-w-md w-full mx-auto min-h-[100dvh] bg-black relative box-border">
          {authStep === 'ONBOARDING' && <OnboardingView />}
          {authStep === 'LOGIN' && <LoginView />}
          {authStep === 'REGISTER_METHOD' && <RegisterMethodView />}
          {authStep === 'REGISTER' && <RegisterView />}
          {authStep === 'OTP' && <OtpView phoneNumber={user?.phone || ''} isRegistering={otpPurpose === 'REGISTER'} name={user?.name} />}
          {authStep === 'LOGIN_PIN' && (
            <PinView
              mode="LOGIN"
              phoneNumber={user?.phone || (typeof window !== 'undefined' ? localStorage.getItem('gozipp_saved_phone') : null)}
              onForgotPin={async () => {
                const phone = user?.phone || (typeof window !== 'undefined' ? localStorage.getItem('gozipp_saved_phone') : null);
                if (!phone) return;
                await requestOtp(phone, true, undefined, 'RESET_PIN');
                setOtpPurpose('RESET_PIN');
                setAuthStep('OTP');
              }}
            />
          )}
          {authStep === 'SETUP_PIN' && <PinView mode="SETUP" userId={user?.id} />}
        </div>
      ) : (
        <AppLayout hideNavigation={isTracking}>
          {isTracking ? <TrackingView /> : activeTab === 'HOME' && <HomeView />}
          {!isTracking && activeTab === 'WALLET' && <WalletView />}
          {!isTracking && activeTab === 'HISTORY' && <HistoryView />}
          {!isTracking && activeTab === 'ACTIVITY' && (
            <div className="p-8 flex flex-col items-center justify-center min-h-[60vh] text-center">
              <div className="w-24 h-24 bg-slate-900 rounded-full flex items-center justify-center text-4xl mb-6 grayscale opacity-30">📋</div>
              <h3 className="text-xl font-bold text-slate-400">{t('ยังไม่มีกิจกรรมที่รอดำเนินการ')}</h3>
              <p className="text-slate-600 text-sm mt-2">{t('ประวัติการเดินทางจะปรากฏที่นี่หลังคุณใช้บริการ')}</p>
            </div>
          )}
          {!isTracking && activeTab === 'PROFILE' && <ProfileView />}
        </AppLayout>
      )}
    </div>
  );
}
