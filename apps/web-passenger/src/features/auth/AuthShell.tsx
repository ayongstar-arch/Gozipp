'use client';
import React from 'react';
import { ChevronLeft, AlertCircle } from 'lucide-react';

export interface AuthShellProps {
  title: string;
  subtitle?: React.ReactNode;
  onBack?: () => void;
  backLabel?: string;
  rightSlot?: React.ReactNode;
  error?: string | null;
  onRetry?: () => void;
  footer?: React.ReactNode;
  heroLogo?: 'horizontal' | 'square';
  children: React.ReactNode;
}

const AuthShell: React.FC<AuthShellProps> = ({
  title,
  subtitle,
  onBack,
  backLabel = 'ย้อนกลับ',
  rightSlot,
  error,
  onRetry,
  footer,
  heroLogo = 'horizontal',
  children,
}) => {
  return (
    <main className="min-h-[100dvh] w-full max-w-md mx-auto bg-black text-white flex flex-col justify-between px-5 sm:px-6 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))] relative box-border selection:bg-[#A3FF3F]/30 selection:text-[#A3FF3F]">
      {/* Subtle brand top glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-56 z-0"
        style={{
          background: 'radial-gradient(ellipse at 50% 0%, rgba(163,255,63,0.10) 0%, rgba(0,0,0,0) 70%)',
        }}
      />

      {/* Top Navigation / Brand Header */}
      <header className="relative z-10 flex items-center justify-between min-h-[44px] mb-5">
        {onBack ? (
          <button
            type="button"
            onClick={onBack}
            aria-label={backLabel}
            className="w-11 h-11 min-w-[44px] min-h-[44px] rounded-full bg-zinc-900 border border-zinc-700 hover:border-zinc-500 active:scale-95 text-white flex items-center justify-center transition-colors shrink-0"
          >
            <ChevronLeft className="w-5 h-5" aria-hidden="true" />
          </button>
        ) : (
          <div className="w-11 h-11 shrink-0" aria-hidden="true" />
        )}

        {heroLogo === 'horizontal' ? (
          <img
            src="/brand/logo-gozipp-horizontal-transparent.png"
            alt="GOZIPP"
            className="h-8 sm:h-9 w-auto object-contain"
          />
        ) : (
          <div className="w-11 h-11 shrink-0" aria-hidden="true" />
        )}

        {rightSlot ? rightSlot : <div className="w-11 h-11 shrink-0" aria-hidden="true" />}
      </header>

      {/* Main Content */}
      <section className="relative z-10 flex-1 flex flex-col justify-start">
        {heroLogo === 'square' && (
          <img
            src="/brand/logo-gozipp-square-transparent.png"
            alt="GOZIPP"
            className="w-20 h-20 object-contain mx-auto mb-4"
          />
        )}

        <h1 className="text-2xl sm:text-[28px] font-bold font-heading tracking-tight text-white text-balance leading-snug">
          {title}
        </h1>

        {subtitle && (
          <div className="mt-2 text-sm text-zinc-300 leading-relaxed">
            {subtitle}
          </div>
        )}

        {error && (
          <div
            role="alert"
            aria-live="assertive"
            className="mt-4 bg-red-950/80 border border-red-500/50 text-red-200 px-4 py-3 rounded-2xl text-sm flex items-start gap-2.5"
          >
            <AlertCircle className="w-5 h-5 text-red-400 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="flex-1 leading-relaxed">{error}</div>
            {onRetry && (
              <button
                type="button"
                onClick={onRetry}
                className="shrink-0 text-xs font-bold text-[#A3FF3F] underline underline-offset-2 px-2 py-1 min-h-[36px] min-w-[44px]"
              >
                ลองใหม่
              </button>
            )}
          </div>
        )}

        <div className="mt-6">{children}</div>
      </section>

      {footer && (
        <footer className="relative z-10 pt-5 mt-8 border-t border-zinc-900">
          {footer}
        </footer>
      )}
    </main>
  );
};

export default AuthShell;
