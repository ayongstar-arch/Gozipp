'use client';
import React from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { CheckCircle2, X } from 'lucide-react';
import { useUIStore } from '@/stores/uiStore';

const ToastHost: React.FC = () => {
  const toastMessage = useUIStore((state) => state.toastMessage);
  const setToastMessage = useUIStore((state) => state.setToastMessage);

  return (
    <div className="fixed top-[max(0.75rem,env(safe-area-inset-top))] inset-x-3 max-w-md mx-auto z-[3000] pointer-events-none">
      <AnimatePresence>
        {toastMessage && (
          <motion.div
            key={toastMessage}
            initial={{ opacity: 0, y: -24, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -16, scale: 0.98 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            role="status"
            aria-live="polite"
            className="pointer-events-auto bg-zinc-900/95 border border-zinc-700 text-white px-4 py-3 rounded-2xl shadow-[0_12px_32px_rgba(0,0,0,0.65)] flex items-center gap-3"
          >
            <CheckCircle2 className="w-5 h-5 text-[#A3FF3F] shrink-0" aria-hidden="true" />
            <span className="text-sm font-medium text-zinc-100 flex-1 leading-snug">{toastMessage}</span>
            <button
              type="button"
              onClick={() => setToastMessage(null)}
              aria-label="ปิดการแจ้งเตือน"
              className="w-8 h-8 min-w-[32px] min-h-[32px] rounded-full flex items-center justify-center text-zinc-400 hover:text-white hover:bg-zinc-800 transition-colors shrink-0"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};

export default ToastHost;
