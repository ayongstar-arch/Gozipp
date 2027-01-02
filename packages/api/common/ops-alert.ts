import { Logger } from '@nestjs/common';

const logger = new Logger('OpsAlert');
const COOLDOWN_MS = 10 * 60_000;
const lastSent = new Map<string, number>();

/**
 * ALERT_WEBHOOK_URL decides the chat: Slack and Google Chat take `text`, Discord takes `content`, and Telegram is
 * https://api.telegram.org/bot<TOKEN>/sendMessage?chat_id=<ID>. Same rules as scripts/aws/verify-deploy.sh.
 */
export function alertRequest(webhook: string, text: string): { url: string; body: string } {
  const url = new URL(webhook);
  if (url.hostname === 'api.telegram.org') {
    const chatId = url.searchParams.get('chat_id');
    url.search = '';
    return { url: url.toString(), body: JSON.stringify({ chat_id: chatId, text }) };
  }
  if (/(^|\.)discord(app)?\.com$/.test(url.hostname)) return { url: webhook, body: JSON.stringify({ content: text }) };
  return { url: webhook, body: JSON.stringify({ text }) };
}

/**
 * Tells staff that something needs a look. Never throws and never logs the address, which holds the chat's secret.
 * `key` is sent at most once per cooldown. The text leaves our systems: no names, phones, account numbers or tokens.
 */
export async function sendOpsAlert(key: string, text: string, now = Date.now()): Promise<boolean> {
  const webhook = process.env.ALERT_WEBHOOK_URL?.trim();
  if (!webhook || now - (lastSent.get(key) ?? -Infinity) < COOLDOWN_MS) return false;
  lastSent.set(key, now);
  try {
    const { url, body } = alertRequest(webhook, `GOZIPP: ${text}`);
    const res = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) logger.warn(`Alert "${key}" was refused with status ${res.status}`);
    return res.ok;
  } catch {
    logger.warn(`Alert "${key}" could not be sent`);
    return false;
  }
}

/** Events staff should hear about at once. Routine money approvals stay in the audit log only. */
const SECURITY_EVENTS: Record<string, string> = {
  ADMIN_LOGIN_LOCKED: 'บัญชีเจ้าหน้าที่ถูกล็อก เพราะใส่รหัสผ่านผิดหลายครั้ง',
  TOKEN_REUSE_DETECTED: 'พบการใช้ session เก่าซ้ำ บัญชีผู้ใช้อาจถูกขโมย',
  ROLE_CHANGED: 'มีการเปลี่ยนสิทธิ์เจ้าหน้าที่',
  SECURITY_ALERT: 'ระบบพบเหตุด้านความปลอดภัย',
  'CONFIG_CHANGED:BANK_RECEIVING_ACCOUNT': 'มีการเปลี่ยนบัญชีรับเงิน ถ้าไม่ใช่คุณ ให้ปิดการขายทันที',
};

export function alertSecurityEvent(event: { action: string; resourceType?: string }) {
  const key = SECURITY_EVENTS[event.action] ? event.action : `${event.action}:${event.resourceType}`;
  const text = SECURITY_EVENTS[key];
  if (text) void sendOpsAlert(key, `${text}\nดูรายละเอียดในบันทึกการใช้งาน (Audit) ของหน้า admin`);
}

const ERROR_WINDOW_MS = 5 * 60_000;
const ERROR_LIMIT = 10;
let errorTimes: number[] = [];

/** Counts unexpected server errors; 503 is how the API says "closed for now", so it does not count. */
export function noteServerError(status: number, now = Date.now()) {
  if (status < 500 || status === 503) return;
  errorTimes = errorTimes.filter((t) => now - t < ERROR_WINDOW_MS).slice(-ERROR_LIMIT);
  errorTimes.push(now);
  if (errorTimes.length >= ERROR_LIMIT) {
    void sendOpsAlert('SERVER_ERRORS', `API มีข้อผิดพลาดตั้งแต่ ${ERROR_LIMIT} ครั้งใน 5 นาที`, now);
  }
}
