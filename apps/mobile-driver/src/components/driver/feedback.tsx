'use client';

import React from 'react';
import { create } from 'zustand';

type Tone = 'info' | 'error';
interface ConfirmOptions {
  title: string;
  body?: string;
  confirmLabel: string;
  cancelLabel?: string;
  /** Green instead of red, when nothing is being cancelled. */
  positive?: boolean;
}
interface FeedbackState {
  toast: { id: number; text: string; tone: Tone } | null;
  ask: (ConfirmOptions & { resolve: (ok: boolean) => void }) | null;
}

const useFeedback = create<FeedbackState>(() => ({ toast: null, ask: null }));
let nextId = 1;

/** In-app message that replaces the browser's alert(). */
export function notify(text: string, tone: Tone = 'info') {
  const id = nextId++;
  useFeedback.setState({ toast: { id, text, tone } });
  setTimeout(() => {
    if (useFeedback.getState().toast?.id === id) useFeedback.setState({ toast: null });
  }, tone === 'error' ? 7000 : 4000);
}

/** Bottom sheet that replaces confirm(); resolves false when it is dismissed. */
export function askConfirm(options: ConfirmOptions): Promise<boolean> {
  useFeedback.getState().ask?.resolve(false);
  return new Promise((resolve) => useFeedback.setState({ ask: { ...options, resolve } }));
}

const answer = (ok: boolean) => {
  useFeedback.getState().ask?.resolve(ok);
  useFeedback.setState({ ask: null });
};

export default function FeedbackHost() {
  const { toast, ask } = useFeedback();
  return (
    <>
      <div aria-live="assertive" className="pointer-events-none fixed inset-x-4 top-[max(1rem,env(safe-area-inset-top))] z-[2100] mx-auto max-w-md">
        {toast && (
          <button
            type="button"
            onClick={() => useFeedback.setState({ toast: null })}
            className={`pointer-events-auto w-full rounded-2xl border px-4 py-3 text-left text-base font-semibold text-white shadow-2xl ${
              toast.tone === 'error' ? 'border-red-400 bg-red-700' : 'border-slate-600 bg-slate-800'
            }`}
          >
            {toast.text}
          </button>
        )}
      </div>
      {ask && (
        <div className="fixed inset-0 z-[2050] flex items-end justify-center bg-black/70" onClick={() => answer(false)}>
          <div
            role="alertdialog"
            aria-modal="true"
            aria-label={ask.title}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.key === 'Escape' && answer(false)}
            className="w-full max-w-md rounded-t-3xl border-t border-slate-700 bg-slate-900 p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-white"
          >
            <h2 className="text-xl font-bold">{ask.title}</h2>
            {ask.body && <p className="mt-1 text-base text-slate-300">{ask.body}</p>}
            <button type="button" autoFocus onClick={() => answer(false)} className="mt-5 min-h-14 w-full rounded-2xl bg-slate-700 text-lg font-bold">
              {ask.cancelLabel || 'กลับ'}
            </button>
            <button type="button" onClick={() => answer(true)} className={`mt-3 min-h-14 w-full rounded-2xl text-lg font-bold ${ask.positive ? 'bg-emerald-400 text-slate-950' : 'bg-red-600'}`}>
              {ask.confirmLabel}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
