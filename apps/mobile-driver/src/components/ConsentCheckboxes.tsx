'use client';
import React, { useState } from 'react';
import { setConsent } from '@/lib/otpClient';

const TERMS_URL = process.env.NEXT_PUBLIC_TERMS_URL || '/terms';
const PRIVACY_URL = process.env.NEXT_PUBLIC_PRIVACY_URL || '/privacy';

/** PDPA consent: terms + privacy (required), traffic analysis (required for drivers) and marketing (optional). */
export default function ConsentCheckboxes({ onChange, theme = 'dark' }: { onChange: (accepted: boolean) => void; theme?: 'dark' | 'light' }) {
  const [accept, setAccept] = useState(false);
  const [traffic, setTraffic] = useState(false);
  const [marketing, setMarketing] = useState(false);
  const text = theme === 'dark' ? 'text-gray-300' : 'text-slate-600';
  const link = theme === 'dark' ? 'text-[#A3FF3F] underline' : 'text-emerald-700 underline';

  const update = (a: boolean, t: boolean, m: boolean) => {
    setAccept(a);
    setTraffic(t);
    setMarketing(m);
    setConsent(a, m, t);
    onChange(a && t);
  };

  return (
    <div className={`space-y-2 text-sm ${text}`}>
      <label className="flex items-start gap-3 cursor-pointer">
        <input type="checkbox" className="mt-1 h-5 w-5 shrink-0" checked={accept} onChange={(e) => update(e.target.checked, traffic, marketing)} />
        <span>
          ฉันได้อ่านและยอมรับ{' '}
          <a href={TERMS_URL} target="_blank" rel="noopener noreferrer" className={link}>ข้อกำหนดการใช้งาน</a>{' '}และ{' '}
          <a href={PRIVACY_URL} target="_blank" rel="noopener noreferrer" className={link}>นโยบายความเป็นส่วนตัว</a>
        </span>
      </label>
      <label className="flex items-start gap-3 cursor-pointer">
        <input type="checkbox" className="mt-1 h-5 w-5 shrink-0" checked={traffic} onChange={(e) => update(accept, e.target.checked, marketing)} />
        <span>
          ฉันยินยอมให้นำข้อมูลตำแหน่งขณะให้บริการไปวิเคราะห์สภาพการจราจรแบบภาพรวม (ไม่ระบุตัวตน ไม่แสดงข้อมูลผู้ขับขี่รายบุคคล)
          <span className="block text-xs opacity-80">จำเป็นสำหรับการให้บริการ · ข้อมูลจะถูกนำไปใช้เพื่อปรับปรุงเส้นทางและเวลาเดินทางเท่านั้น</span>
        </span>
      </label>
      <label className="flex items-start gap-3 cursor-pointer">
        <input type="checkbox" className="mt-1 h-5 w-5 shrink-0" checked={marketing} onChange={(e) => update(accept, traffic, e.target.checked)} />
        <span>ยินยอมรับข่าวสารและโปรโมชัน (ไม่บังคับ)</span>
      </label>
    </div>
  );
}
