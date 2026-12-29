import React from 'react';

/** Side views for the vehicle cards; they take the card's text colour. */
export function MotoArt({ className }: { className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 56 36" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <circle cx="11" cy="26" r="7.5" /><circle cx="45" cy="26" r="7.5" />
      <circle cx="11" cy="26" r="2" fill="currentColor" /><circle cx="45" cy="26" r="2" fill="currentColor" />
      <path d="M45 26 38 9h-5" /><path d="M39 11.5h4.5" />
      <path d="M22 13.5c3-4.5 11-5 14.5-1l2 5-6 3.5H22Z" fill="currentColor" fillOpacity=".55" />
      <path d="M4 14.5c5 1.5 12 1.5 18-1l1 7.5-12 5" fill="currentColor" fillOpacity=".25" />
      <path d="M22 21h10.5l-2 7H21l-3-4" fill="currentColor" fillOpacity=".35" /><path d="M21 28H11" />
    </svg>
  );
}

export function CarArt({ className }: { className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 56 36" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M3 24v-5c0-2 1-3 3-3.5l8-1.5 6-6.5c1-1 2-1.5 3.5-1.5H33c1.5 0 2.5.5 3.5 1.5L43 14l7 1.5c2 .5 3 2 3 4V24c0 1-.5 2-2 2h-3" fill="currentColor" fillOpacity=".25" />
      <path d="M8 26H5c-1.5 0-2-1-2-2M38 26H18" /><path d="M16 14h26M28 6v8" />
      <path d="M24.5 6V3h7v3" fill="currentColor" />
      <circle cx="13" cy="26" r="4.5" /><circle cx="43" cy="26" r="4.5" />
    </svg>
  );
}
