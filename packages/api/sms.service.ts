import { Injectable, Logger } from '@nestjs/common';
import axios from 'axios';
import { Buffer } from 'buffer';
import { normalizeThaiMobileNumber } from './common/phone.util';

/**
 * Short OTP SMS that fits one Thai (UCS-2, 70-character) segment.
 * OTP_WEBOTP_DOMAIN (e.g. gozipp.app) adds the WebOTP last line "@domain #code" so
 * Chrome on Android fills the code automatically. OTP_ANDROID_APP_HASH adds the
 * 11-character SMS Retriever hash for the native driver app.
 */
export function buildOtpMessage(otp: string): string {
  const lines = [`รหัส GOZIPP ${otp} ใช้ได้ 5 นาที ห้ามบอกผู้อื่น`];
  const hash = (process.env.OTP_ANDROID_APP_HASH || '').trim();
  if (hash) lines.push(hash);
  const domain = (process.env.OTP_WEBOTP_DOMAIN || '').trim();
  if (domain) lines.push(`@${domain} #${otp}`);
  return lines.join('\n');
}

@Injectable()
export class SmsService {
  private readonly logger = new Logger(SmsService.name);
  private readonly apiKey =
    process.env.THAIBULKSMS_APP_KEY ||
    process.env.SMS_API_KEY;
  private readonly apiSecret =
    process.env.THAIBULKSMS_APP_SECRET ||
    process.env.SMS_API_SECRET;
  private readonly senderName =
    process.env.THAIBULKSMS_SENDER_NAME ||
    process.env.SMS_SENDER_NAME ||
    'OTP';
  private readonly apiUrl = process.env.SMS_API_URL || 'https://api-v2.thaibulksms.com/sms';

  async sendOtp(phoneNumber: string, otp: string): Promise<boolean> {
    const normalized = normalizeThaiMobileNumber(phoneNumber);
    const recipient = normalized ? `66${normalized.slice(1)}` : phoneNumber;
    const message = buildOtpMessage(otp);

    const hasKeys = !!(this.apiKey?.trim() && this.apiSecret?.trim());
    const isMock = process.env.MOCK_SMS === 'true' || !hasKeys;

    // Production must never "send" by logging the code: fail instead.
    if (isMock && process.env.NODE_ENV === 'production') {
      this.logger.error('SMS provider keys missing or MOCK_SMS=true in production; OTP not sent');
      return false;
    }

    if (isMock) {
      this.logger.log(`[MOCK/DEV-MODE] SMS to ${recipient}: ${message}`);
      return true;
    }

    try {
      const params = new URLSearchParams();
      params.append('msisdn', recipient);
      params.append('message', message);
      if (this.senderName) {
        params.append('sender', this.senderName);
      }

      const auth = Buffer.from(`${this.apiKey}:${this.apiSecret}`).toString('base64');

      const response = await axios.post(this.apiUrl, params.toString(), {
        headers: {
          Authorization: `Basic ${auth}`,
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        timeout: 10000,
      });

      this.logger.log(`[ThaiBulkSMS] Sent successfully to ${recipient}. Response: ${JSON.stringify(response.data)}`);
      return true;
    } catch (error: any) {
      const errorDetail = error?.response?.data
        ? JSON.stringify(error.response.data)
        : (error?.message || error);
      this.logger.error(`[ThaiBulkSMS] Failed to send SMS to ${recipient}: ${errorDetail}`);
      return false;
    }
  }
}
