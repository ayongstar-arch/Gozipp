import React from 'react';
import { useUIStore } from '../stores/uiStore';
import { useAuthStore } from '../stores/authStore';
import { Home, Clock, Wallet, User } from 'lucide-react';
import { useT } from '@/lib/i18n';

const AppLayout: React.FC<{ children: React.ReactNode; hideNavigation?: boolean }> = ({
  children,
  hideNavigation = false,
}) => {
  const t = useT();
  const { activeTab, setActiveTab } = useUIStore();
  const { user } = useAuthStore();

  const tabs = [
    { id: 'HOME', label: t('หน้าแรก'), icon: Home },
    { id: 'HISTORY', label: t('ประวัติ'), icon: Clock },
    { id: 'WALLET', label: t('กระเป๋าเงิน'), icon: Wallet },
    { id: 'PROFILE', label: t('โปรไฟล์'), icon: User },
  ];

  return (
    // The home tab draws behind the status bar and pads its own header; the other screens start below it.
    <div
      className={`flex flex-col h-[100dvh] max-h-[100dvh] w-full max-w-md mx-auto bg-[#07131d] font-kanit shadow-2xl relative overflow-hidden text-white box-border ${
        activeTab === 'HOME' && !hideNavigation ? '' : 'pt-[env(safe-area-inset-top)]'
      } ${hideNavigation ? 'pb-[env(safe-area-inset-bottom)]' : ''}`}
    >
      {/* Main Content Area - flex-1 fills exactly between top and bottom nav */}
      <main
        className={`flex-1 min-h-0 relative z-10 w-full max-w-full overflow-hidden ${
          activeTab === 'HOME' ? 'h-full flex flex-col' : 'overflow-y-auto custom-scrollbar'
        }`}
      >
        {children}
      </main>

      {/* Bottom Navigation - flex child directly below main, never overlays content */}
      {!hideNavigation && (
        <nav className="shrink-0 w-full bg-[#07131d] border-t border-slate-800 flex justify-around items-stretch px-2 pb-[max(0.6rem,env(safe-area-inset-bottom))] z-[1000] box-border">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id as any)}
                aria-current={isActive ? 'page' : undefined}
                className={`relative flex flex-col items-center gap-1 transition-colors duration-200 flex-1 pt-2 pb-1 ${
                  isActive ? 'text-[#00e58b]' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <div className="relative flex items-center justify-center w-6 h-6">
                  <Icon
                    className={`w-6 h-6 ${
                      isActive ? 'stroke-[2.2]' : 'stroke-[1.8]'
                    }`}
                  />
                </div>
                <span
                  className={`text-xs leading-none ${
                    isActive ? 'font-bold text-[#00e58b]' : 'font-medium text-slate-400'
                  }`}
                >
                  {tab.label}
                </span>
                {isActive && (
                  <div aria-hidden="true" className="absolute -top-px left-3 right-3 h-0.5 rounded-full bg-[#00e58b]" />
                )}
              </button>
            );
          })}
        </nav>
      )}
    </div>
  );
};

export default AppLayout;
