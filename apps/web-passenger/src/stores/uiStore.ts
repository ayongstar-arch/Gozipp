import { create } from 'zustand';

type AppTab = 'HOME' | 'WALLET' | 'HISTORY' | 'ACTIVITY' | 'PROFILE';

export type ToastTone = 'success' | 'warning' | 'location';

// Messages that report a problem: they get the warning look without every caller having to say so.
const PROBLEM = /^(⚠|❌)|ไม่สำเร็จ|ไม่สามารถ|ผิดพลาด|ยังไม่พบ/;
let toastTimer: ReturnType<typeof setTimeout> | undefined;

interface UIState {
  activeTab: AppTab;
  showTopupModal: boolean;
  showChatModal: boolean;
  toastMessage: string | null;
  toastTone: ToastTone;
  isLoading: boolean;
  
  setActiveTab: (tab: AppTab) => void;
  setShowTopupModal: (show: boolean) => void;
  setShowChatModal: (show: boolean) => void;
  setToastMessage: (msg: string | null, tone?: ToastTone) => void;
  setIsLoading: (loading: boolean) => void;
}

export const useUIStore = create<UIState>((set) => ({
  activeTab: 'HOME',
  showTopupModal: false,
  showChatModal: false,
  toastMessage: null,
  toastTone: 'success',
  isLoading: false,

  setActiveTab: (activeTab) => set({ activeTab }),
  setShowTopupModal: (showTopupModal) => set({ showTopupModal }),
  setShowChatModal: (showChatModal) => set({ showChatModal }),
  setToastMessage: (toastMessage, tone) => {
    clearTimeout(toastTimer); // or an older toast's timer would cut this one short
    if (!toastMessage) {
      set({ toastMessage: null });
      return;
    }
    const toastTone = tone || (PROBLEM.test(toastMessage) ? 'warning' : 'success');
    set({ toastMessage, toastTone });
    toastTimer = setTimeout(() => set({ toastMessage: null }), toastTone === 'success' ? 3000 : 4500);
  },
  setIsLoading: (isLoading) => set({ isLoading }),
}));
