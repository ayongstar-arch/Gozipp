'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ChevronRight } from 'lucide-react';
import PassPricing, { passButtonClass } from '@/features/pass/PassPricing';
import { rememberPass } from '@/features/pass/offer';
import type { PassPackage } from '@/features/pass/passStore';

const SKYLINE = [40, 70, 55, 95, 60, 80, 45, 110, 65, 50, 85, 60, 100, 45, 75, 55, 90, 50, 70, 40];

/** Rendered only while the API says passes are on sale, so prices here can never differ from the app. */
export default function PricingSection() {
  const router = useRouter();
  const [catalog, setCatalog] = useState<{ trialDays: number; packages: PassPackage[] } | null>(null);

  useEffect(() => {
    let live = true;
    fetch('/api/v1/public/pass-packages')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => live && d?.enabled && setCatalog(d))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  if (!catalog) return null;

  return (
    <section id="pricing" className="scroll-mt-10 bg-[#04070B] py-12">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="relative overflow-hidden rounded-[32px] bg-gradient-to-b from-sky-50 via-white to-white p-5 sm:p-8">
          <svg aria-hidden viewBox="0 0 1000 120" preserveAspectRatio="none" className="absolute inset-x-0 top-10 h-28 w-full text-sky-100">
            {SKYLINE.map((h, i) => <rect key={i} x={i * 50 + 5} y={120 - h} width="38" height={h} fill="currentColor" />)}
          </svg>
          <div className="relative">
            <h2 className="text-center text-3xl font-black text-slate-900 sm:text-5xl">
              เลือกแพ็กเกจที่<span className="text-green-700">เหมาะกับคุณ</span>
            </h2>
            <p className="mb-6 mt-2 text-center text-base font-medium text-slate-700 sm:text-lg">
              ใช้งาน GOZIPP ได้ต่อเนื่อง ตามจำนวนวันที่ต้องการ
            </p>
            <PassPricing
              packages={catalog.packages}
              trialDays={catalog.trialDays}
              trial={{ action: <Link href="/passenger" className={passButtonClass}>เริ่มใช้ฟรี <ChevronRight className="h-4 w-4" aria-hidden /></Link> }}
              onSelect={(id) => {
                rememberPass(id);
                router.push('/passenger');
              }}
            />
          </div>
        </div>
      </div>
    </section>
  );
}
