import * as QRCode from 'qrcode';

/** Thai QR (EMVCo) for direct PromptPay transfers, generated locally so no third party can alter the payee. */
const tlv = (id: string, value: string) => id + String(value.length).padStart(2, '0') + value;

export function crc16(input: string): string {
  let crc = 0xffff;
  for (const ch of input) {
    crc ^= ch.charCodeAt(0) << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

/** Sample number from the old source code; it is not a GOZIPP account and must never receive money. */
const SAMPLE_IDS = new Set(['0812345678']);

/** Returns the digits of a usable PromptPay ID (mobile, 13-digit tax/citizen ID, 15-digit e-wallet) or null. */
export function normalizePromptPayId(raw?: string | null): string | null {
  const id = (raw || '').replace(/[\s-]/g, '');
  if (SAMPLE_IDS.has(id)) return null;
  return /^(0[689]\d{8}|\d{13}|\d{15})$/.test(id) ? id : null;
}

export function promptPayPayload(rawId: string, amountBaht: number): string {
  const id = normalizePromptPayId(rawId);
  if (!id) throw new Error('Invalid PromptPay ID');
  if (!Number.isFinite(amountBaht) || amountBaht <= 0) throw new Error('Invalid PromptPay amount');
  const target =
    id.length === 15 ? tlv('03', id) : id.length === 13 ? tlv('02', id) : tlv('01', `0066${id.slice(1)}`);
  const body =
    tlv('00', '01') +
    tlv('01', '12') + // one-time QR with a fixed amount
    tlv('29', tlv('00', 'A000000677010111') + target) +
    tlv('58', 'TH') +
    tlv('53', '764') +
    tlv('54', amountBaht.toFixed(2)) +
    '6304';
  return body + crc16(body);
}

export const qrDataUrl = (text: string): Promise<string> =>
  QRCode.toDataURL(text, { width: 512, margin: 2, errorCorrectionLevel: 'M' });

export const promptPayQrDataUrl = (id: string, amountBaht: number): Promise<string> => qrDataUrl(promptPayPayload(id, amountBaht));
