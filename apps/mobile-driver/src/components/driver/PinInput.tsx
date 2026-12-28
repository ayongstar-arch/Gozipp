'use client';

import React from 'react';

/** The API accepts 6-digit PINs only (auth.service setPin). */
export const PIN_LENGTH = 6;

interface PinInputProps {
  value: string;
  onChange: (pin: string) => void;
  onComplete?: (pin: string) => void;
  label: string;
  disabled?: boolean;
  autoFocus?: boolean;
}

/** One real input under six boxes, so backspace, paste and screen readers all work. */
export default function PinInput({ value, onChange, onComplete, label, disabled, autoFocus = true }: PinInputProps) {
  return (
    <div className="group relative mb-6 w-full max-w-xs">
      <div aria-hidden="true" className="flex justify-between gap-2">
        {Array.from({ length: PIN_LENGTH }, (_, i) => (
          <div
            key={i}
            className={`flex h-14 flex-1 items-center justify-center rounded-xl border-2 bg-slate-800 text-3xl font-bold ${
              i === value.length ? 'border-slate-600 group-focus-within:border-emerald-400' : 'border-slate-600'
            }`}
          >
            {value[i] ? '•' : ''}
          </div>
        ))}
      </div>
      <input
        type="password"
        inputMode="numeric"
        autoComplete="off"
        autoFocus={autoFocus}
        aria-label={label}
        disabled={disabled}
        maxLength={PIN_LENGTH}
        value={value}
        onChange={(e) => {
          const pin = e.target.value.replace(/\D/g, '').slice(0, PIN_LENGTH);
          onChange(pin);
          if (pin.length === PIN_LENGTH && pin !== value) onComplete?.(pin);
        }}
        className="absolute inset-0 h-full w-full cursor-pointer text-base opacity-0"
      />
    </div>
  );
}
