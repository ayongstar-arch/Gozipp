import { NextRequest, NextResponse } from 'next/server';
import { logLegacyAuthHit } from '@/lib/legacyAuthLog';

export async function POST(req: NextRequest) {
  logLegacyAuthHit('driver-register-retired', req);
  return NextResponse.json(
    {
      success: false,
      error: 'ช่องทางการสมัครแบบเดิมถูกปิดใช้งานแล้ว กรุณาสมัครผ่านระบบ Auth OTP และ Onboarding อย่างเป็นทางการ (/api/v1/auth/driver-register)',
    },
    { status: 410 },
  );
}
