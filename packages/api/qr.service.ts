import QRCode from 'qrcode';
import { getApps, initializeApp, cert } from 'firebase-admin/app';
import * as fs from 'fs';
import * as path from 'path';
import { getMessaging } from 'firebase-admin/messaging';

export type QrCodeType = 'TRIP_SHARE' | 'DRIVER_RECRUIT' | 'ADMIN_DASHBOARD';

export type QrCodeData = {
  type: QrCodeType;
  tripId?: string;
  driverId?: string;
  adminId?: string;
  url?: string;
};

export async function generateQrCode(data: QrCodeData): Promise<string> {
  // Build URL based on type
  const baseUrl = process.env.NEXT_PUBLIC_BASE_URL || 'https://gozipp.app';

  let finalUrl: string;
  switch (data.type) {
    case 'TRIP_SHARE':
      finalUrl = `${baseUrl}/share/trip/${data.tripId}`;
      break;
    case 'DRIVER_RECRUIT':
      finalUrl = `${baseUrl}/recruit/driver?ref=${data.driverId}`;
      break;
    case 'ADMIN_DASHBOARD':
      finalUrl = `${baseUrl}/admin/disaster`;
      break;
    default:
      finalUrl = data.url || baseUrl;
  }

  // Generate QR code with options
  const qrCodeData = await QRCode.toDataURL(finalUrl, {
    margin: 2,
    width: 256,
    color: {
      dark: '#1a1a2e',
      light: '#e0e7ff',
    },
    // Add logo in center if needed
    // quietZone: 4,
  });

  return qrCodeData;
}

/**
 * ฟังก์ชันช่วยสำหรับสร้าง QR code สำหรับแชร์ทริป
 * ใช้โดยทั้งแอปเว็บและแอปมือได้
 */
export async function generateTripShareQr(tripId: string): Promise<string> {
  return await generateQrCode({
    type: 'TRIP_SHARE',
    tripId,
  });
}

/**
 * สร้าง QR Code สำหรับรับตัวคนขับใหม่
 * ใช้สำหรับโปรแกรมรับจ้าง
 */
export async function generateDriverRecruitQr(driverId: string): Promise<string> {
  return await generateQrCode({
    type: 'DRIVER_RECRUIT',
    driverId,
  });
}

/**
 * ดาวน์โหลด QR Code เป็นภาพไฟล์
 */
export async function downloadQrCode(
  qrDataUrl: string,
  fileName: string = 'qr-code.png'
): Promise<boolean> {
  try {
    // Extract the base64 data
    const base64Data = qrDataUrl.replace(/^data:image\/png;base64,/, '');
    const buffer = Buffer.from(base64Data, 'base64');
    
    const downloadsDir = path.dirname(fileName);
    if (downloadsDir) {
      fs.mkdirSync(downloadsDir, { recursive: true });
    }
    
    fs.writeFileSync(fileName, buffer);
    return true;
  } catch (err) {
    console.error('ดาวน์โหลด QR Code ล้มเหลว:', err);
    return false;
  }
}