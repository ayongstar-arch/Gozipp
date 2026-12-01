'use client';
import { create } from 'zustand';

/**
 * Lightweight TH/EN switch for the passenger app.
 * Thai is the source language: t('ข้อความไทย') returns the English entry when the user picked
 * English, and falls back to the Thai text when no translation exists yet, so screens can be
 * converted one at a time without breaking. Add new strings to EN below.
 */
export type Lang = 'th' | 'en';
const STORAGE_KEY = 'gozipp_lang';

function initialLang(): Lang {
  if (typeof window === 'undefined') return 'th';
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'th' || saved === 'en') {
      document.documentElement.lang = saved;
      return saved;
    }
  } catch { /* storage blocked */ }
  return 'th';
}

interface LangState { lang: Lang; setLang: (lang: Lang) => void }

export const useLangStore = create<LangState>((set) => ({
  lang: initialLang(),
  setLang: (lang) => {
    try { localStorage.setItem(STORAGE_KEY, lang); } catch { /* ignore */ }
    if (typeof document !== 'undefined') document.documentElement.lang = lang;
    set({ lang });
  },
}));

export function translate(lang: Lang, th: string): string {
  return lang === 'en' ? EN[th] ?? th : th;
}

export function useT() {
  const lang = useLangStore((s) => s.lang);
  return (th: string) => translate(lang, th);
}

export const EN: Record<string, string> = {
  // Navigation
  'หน้าแรก': 'Home',
  'ประวัติ': 'History',
  'กระเป๋าเงิน': 'Wallet',
  'โปรไฟล์': 'Profile',
  'ยังไม่มีกิจกรรมที่รอดำเนินการ': 'No activity in progress',
  'ประวัติการเดินทางจะปรากฏที่นี่หลังคุณใช้บริการ': 'Your trips will appear here after you ride',
  // Language
  'ภาษา': 'Language',
  // Profile
  '🔗 คัดลอกลิงก์แนะนำเพื่อนเรียบร้อยแล้ว': '🔗 Referral link copied',
  'ชวนเพื่อนใช้ GoZipp': 'Invite friends to GoZipp',
  '📥 บันทึกภาพ QR Code ลงเครื่องแล้ว!': '📥 QR code saved to your device!',
  '📥 เปิดภาพ QR Code แล้ว กดค้างที่ภาพเพื่อบันทึก': '📥 QR code opened. Press and hold the image to save it',
  'กรุณากรอกรหัส PIN 6 หลักให้ครบถ้วนและตรงกัน': 'Please enter matching 6-digit PINs',
  '✅ เปลี่ยนรหัส PIN สำเร็จเรียบร้อย': '✅ PIN changed',
  'เปลี่ยนรหัส PIN ไม่สำเร็จ': 'Could not change PIN',
  'ชวนเพื่อนรับแต้มสะสม (รับสิทธิ์นั่งฟรี & โบนัส)': 'Invite friends, earn points (free rides & bonus)',
  'แชร์รหัสแนะนำ รับแต้มสะสมและสิทธิ์นั่งฟรี 3 เที่ยว': 'Share your code to earn points and 3 free rides',
  'อุปกรณ์ที่เข้าสู่ระบบ (อุปกรณ์ของฉัน)': 'Signed-in devices',
  'ตรวจสอบและจัดการประวัติการเข้าสู่ระบบในแต่ละอุปกรณ์': 'Review and manage sign-ins on each device',
  'สถานที่ที่บันทึกไว้ (บ้าน / ที่ทำงาน / จุดประจำ)': 'Saved places (home / work / favorites)',
  'บันทึกสถานที่โปรดเพื่อความสะดวกรวดเร็วในการเรียกรถ': 'Save favorite places to book faster',
  'วิธีการชำระเงินและกระเป๋าเงิน (GoZipp Wallet)': 'Payment & wallet (GoZipp Wallet)',
  'เติมแต้มด้วย PromptPay QR หรือตรวจสอบประวัติการเงิน': 'Top up points with PromptPay QR or view transactions',
  'ศูนย์ช่วยเหลือและติดต่อเจ้าหน้าที่ (บริการ 24 ชม.)': 'Help center & support (24 hours)',
  'แจ้งปัญหาการใช้งาน ร้องเรียน หรือโทรสายด่วนบริการลูกค้า': 'Report a problem, file a complaint or call support',
  'ความเป็นส่วนตัวและความปลอดภัย (คุ้มครองข้อมูล PDPA)': 'Privacy & security (PDPA)',
  'นโยบายคุ้มครองข้อมูลส่วนบุคคลและมาตรฐานความปลอดภัยบัญชี': 'Personal data policy and account security',
  'เปลี่ยนรหัส PIN เข้าใช้งาน (6 หลัก)': 'Change sign-in PIN (6 digits)',
  'ตั้งรหัสผ่าน PIN ใหม่เพื่อความปลอดภัยในการเข้าสู่ระบบ': 'Set a new PIN to keep your account secure',
  'กำลังบันทึกรหัสผ่าน...': 'Saving PIN...',
  'บันทึกรหัส PIN ใหม่': 'Save new PIN',
  'ผู้โดยสาร GoZipp': 'GoZipp passenger',
  'ยังไม่ได้ระบุเบอร์โทร': 'No phone number',
  'คัดลอกแล้ว': 'Copied',
  'คัดลอก': 'Copy',
  'กำลังบันทึก...': 'Saving...',
  'บันทึกภาพ QR': 'Save QR image',
  'กำลังออกจากระบบ...': 'Signing out...',
  'ออกจากระบบ': 'Sign out',
  '📍 สามารถตั้งค่าบ้านได้โดยตรงบนหน้าแผนที่': '📍 Set your home address on the map screen',
  '📍 สามารถตั้งค่าที่ทำงานได้โดยตรงบนหน้าแผนที่': '📍 Set your work address on the map screen',
  '📍 สามารถกดบันทึกดาวที่อยู่จากหน้าแผนที่หลัก': '📍 Star an address on the main map to save it',
  'เปลี่ยนรหัส PIN เข้าใช้งาน': 'Change sign-in PIN',
  'กรุณายืนยันรหัส PIN เดิมก่อนทำการตั้งรหัสผ่านใหม่ 6 หลัก': 'Confirm your current PIN before setting a new 6-digit PIN',
  'รหัส PIN เดิม (6 หลัก)': 'Current PIN (6 digits)',
  'รหัส PIN ใหม่ (6 หลัก)': 'New PIN (6 digits)',
  'ยืนยันรหัส PIN ใหม่ อีกครั้ง': 'Confirm new PIN',
  'ผู้โดยสารทั่วไป (ใช้งานปกติ)': 'Standard passenger',
  'QR Code แนะนำเพื่อนของฉัน': 'My referral QR code',
  'สแกนเพื่อสมัครสมาชิก & รับสิทธิ์นั่งฟรี': 'Scan to sign up & get free rides',
  'ขยาย': 'Enlarge',
  'แตะเพื่อดูภาพขยาย': 'Tap to enlarge',
  'เปิดกล้องมือถือ, LINE หรือแอปธนาคาร เพื่อสแกนได้ทันที': 'Scan with your camera, LINE or a banking app',
  'รหัสแนะนำของคุณ': 'Your referral code',
  'แชร์ลิงก์ให้เพื่อน': 'Share link with friends',
  'ตั้งค่าและบริการทั้งหมด': 'Settings & services',
  'GoZipp เวอร์ชัน 2.0.0 (เวอร์ชันล่าสุดสำหรับผู้โดยสาร)': 'GoZipp version 2.0.0 (passenger)',
  '© 2026 GoZipp Technologies — แพลตฟอร์มเรียกรถจักรยานยนต์รับจ้างอัจฉริยะ': '© 2026 GoZipp Technologies — smart motorcycle-taxi platform',
  'QR Code แนะนำเพื่อน': 'Referral QR code',
  'ยื่นให้เพื่อนสแกนด้วยกล้องมือถือได้โดยตรง': 'Let a friend scan it with their phone camera',
  'บันทึกภาพ': 'Save image',
  'แชร์ลิงก์': 'Share link',
  'สถานที่ที่บันทึกไว้': 'Saved places',
  'จุดหมายปลายทางยอดนิยมสำหรับเรียกรถด่วน': 'Favorite destinations for quick booking',
  'บ้าน (Home)': 'Home',
  'ยังไม่ได้ระบุที่อยู่': 'No address set',
  '+ ตั้งค่า': '+ Set',
  'ที่ทำงาน (Work)': 'Work',
  'สถานที่โปรดอื่นๆ': 'Other favorites',
  'บันทึกจุดหมายปลายทางประจำ': 'Save places you go often',
  '+ เพิ่ม': '+ Add',
  'ปิดหน้าต่าง': 'Close',
  'ศูนย์ช่วยเหลือและบริการลูกค้า': 'Help center & customer service',
  'ติดต่อเจ้าหน้าที่ GoZipp ตลอด 24 ชั่วโมง': 'Contact GoZipp support 24 hours a day',
  'สายด่วนบริการลูกค้า': 'Customer hotline',
  'โทร: 02-123-4567 (โทรฟรี 24 ชม.)': 'Call: 02-123-4567 (free, 24 hours)',
  'แอดไลน์: @gozipp': 'LINE: @gozipp',
  'อีเมลสนับสนุน': 'Support email',
  'ความเป็นส่วนตัวและความปลอดภัย': 'Privacy & security',
  'การคุ้มครองข้อมูลส่วนบุคคล (PDPA)': 'Personal data protection (PDPA)',
  'การเข้ารหัสข้อมูล:': 'Encryption:',
  'ข้อมูลรหัสผ่าน PIN และประวัติการทำธุรกรรมของคุณได้รับการเข้ารหัสด้วยมาตรฐานระดับสากล (Argon2id และ AES-256)': 'Your PIN and transaction history are protected with international standards (Argon2id and AES-256)',
  'การคุ้มครองพิกัด GPS:': 'GPS location protection:',
  'พิกัดการเดินทางของคุณจะถูกส่งต่อเฉพาะผู้ขับขี่ที่รับงานเท่านั้น และจะถูกลบออกจากสถานะเรียลไทม์หลังการเดินทางสิ้นสุด': 'Your location is shared only with the driver on your trip and is removed from live tracking when the trip ends',
  'นโยบายไม่เปิดเผยข้อมูล:': 'Non-disclosure:',
  'GoZipp จะไม่เปิดเผยข้อมูลส่วนบุคคลหรือหมายเลขโทรศัพท์แก่บุคคลภายนอกโดยไม่ได้รับความยินยอม': 'GoZipp never shares your personal data or phone number with third parties without your consent',
  'รับทราบ': 'Got it',
  // Tracking
  'แท็กซี่': 'Taxi',
  'วินมอเตอร์ไซค์': 'Motorcycle taxi',
  '✅ เปิดการแชร์การเดินทางแล้ว': '✅ Trip sharing is on',
  '📋 คัดลอกลิงก์การเดินทางแล้ว ส่งเข้า LINE หรือ SMS ได้ทันที': '📋 Trip link copied. Send it by LINE or SMS',
  '⭐ ขอบคุณสำหรับคะแนนรีวิวของคุณครับ!': '⭐ Thanks for your rating!',
  'ขอบคุณสำหรับการใช้บริการ GOZIPP': 'Thank you for riding with GOZIPP',
  'รถแท็กซี่กำลังเดินทางมารับคุณ': 'Your taxi is on the way',
  'คนขับกำลังเดินทางมารับคุณ': 'Your driver is on the way',
  'รถแท็กซี่ถึงจุดรับแล้ว กรุณาตรวจสอบป้ายทะเบียนก่อนขึ้นรถ': 'Your taxi has arrived. Check the plate before getting in',
  'คนขับถึงจุดรับแล้ว': 'Your driver has arrived',
  'กำลังเดินทางไปจุดหมาย': 'On the way to your destination',
  'การเดินทางเสร็จสมบูรณ์': 'Trip completed',
  'พาร์ทเนอร์แท็กซี่': 'Taxi partner',
  'พี่วินของคุณ': 'Your driver',
  'ยอดเยี่ยมมาก ⭐⭐⭐⭐⭐': 'Excellent ⭐⭐⭐⭐⭐',
  'ดีมาก ⭐⭐⭐⭐': 'Very good ⭐⭐⭐⭐',
  'พอใช้ ⭐⭐⭐': 'OK ⭐⭐⭐',
  'ต้องปรับปรุง': 'Needs improvement',
  'กำลังส่งคะแนน...': 'Sending rating...',
  'ส่งคะแนนรีวิว (Submit)': 'Submit rating',
  'ไม่มีการเดินทางที่กำลังดำเนินการ': 'No trip in progress',
  'รถออกนอกเส้นทางที่แนะนำ': 'Vehicle is off the suggested route',
  'โทร': 'Call',
  'DLT ยืนยันแล้ว': 'DLT verified',
  'ทะเบียนรถ': 'Plate',
  'โทรหาคนขับ': 'Call driver',
  'ไม่มีเบอร์โทร': 'No phone number',
  'แชทกับคนขับ': 'Chat with driver',
  'คัดลอกลิงก์ติดตามสดแล้ว (ส่งเข้า LINE ได้ทันที)': 'Live tracking link copied (ready for LINE)',
  'แชร์การเดินทางให้เพื่อน / ครอบครัว (Live Tracking Link)': 'Share trip with friends / family (live link)',
  'ถึงจุดหมายเรียบร้อยแล้ว!': 'You have arrived!',
  'ขอบคุณที่เดินทางกับ GOZIPP กรุณาให้คะแนนพี่วินของคุณ': 'Thanks for riding with GOZIPP. Please rate your driver',
  'สำเร็จแล้ว': 'Done',
  'ข้ามขั้นตอนนี้': 'Skip',
};
