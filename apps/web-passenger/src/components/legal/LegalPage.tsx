import React from 'react';
import Link from 'next/link';

/** Date of the published wording. The API records the same value with each consent (CONSENT_*_VERSION). */
export const LEGAL_VERSION = '2026-12-30';
/** Change to true only once a lawyer has approved the text and every [ระบุ…] is filled in. */
export const LEGAL_APPROVED: boolean = false;

export const Fill = ({ children }: { children: React.ReactNode }) => (
  <mark className="rounded bg-amber-200 px-1 text-slate-900">[ระบุ{children}]</mark>
);

export const Section = ({ id, title, children }: { id?: string; title: string; children: React.ReactNode }) => (
  <section id={id} className="scroll-mt-4 space-y-3">
    <h2 className="text-xl font-bold leading-snug text-slate-900">{title}</h2>
    {children}
  </section>
);

export const List = ({ items }: { items: React.ReactNode[] }) => (
  <ul className="list-disc space-y-2 pl-6">{items.map((item, i) => <li key={i}>{item}</li>)}</ul>
);

export default function LegalPage({ title, other, children }: {
  title: string;
  other: { href: string; label: string };
  children: React.ReactNode;
}) {
  return (
    <main className="min-h-[100dvh] bg-white text-slate-700">
      <article className="mx-auto max-w-2xl space-y-8 px-5 py-8 text-base leading-relaxed">
        <header className="space-y-3">
          <Link href="/" className="inline-flex min-h-11 items-center font-bold text-emerald-700 underline">GOZIPP</Link>
          {!LEGAL_APPROVED && (
            <p role="note" className="rounded-xl border border-amber-400 bg-amber-50 p-4 font-bold text-amber-900">
              ฉบับร่าง รอที่ปรึกษากฎหมายตรวจสอบ
            </p>
          )}
          <h1 className="text-3xl font-bold leading-tight text-slate-900">{title}</h1>
          <p>ฉบับวันที่ 30 ธันวาคม 2569 (เวอร์ชัน {LEGAL_VERSION})</p>
        </header>
        {children}
        <footer className="border-t border-slate-200 pt-6">
          <Link href={other.href} className="inline-flex min-h-11 items-center font-bold text-emerald-700 underline">{other.label}</Link>
        </footer>
      </article>
    </main>
  );
}
