import { readFileSync } from 'fs';
import { normalizeBankRef } from './bank-account';

// Both packages publish these entries through "exports", which this project's TypeScript setting cannot resolve.
/* eslint-disable @typescript-eslint/no-var-requires */
const { slipVerify, trueMoneySlipVerify } = require('promptparse/validate') as {
  slipVerify(text: string, crcAutoFix?: boolean): { sendingBank: string; transRef: string } | null;
  trueMoneySlipVerify(text: string): { transactionId: string } | null;
};
const zxing = require('zxing-wasm/reader') as {
  prepareZXingModule(o: object): unknown;
  readBarcodes(data: Uint8Array, o: object): Promise<{ isValid: boolean; text: string }[]>;
};

export interface SlipQr {
  /** SLIP: a slip's own QR. PAYMENT: a QR for paying, not a slip. OTHER: some other code. NONE: nothing readable. */
  kind: 'SLIP' | 'PAYMENT' | 'OTHER' | 'NONE';
  sendingBank?: string;
  transRef?: string;
}

const MAX_PIXELS = 20_000_000; // a 5 MB file can claim a picture that would take gigabytes to open
let ready = false;

/** Width × height written in a PNG or JPEG header; 0 when it cannot be told (WebP included, which the reader cannot open). */
export function pixelCount(b: Buffer): number {
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return b.readUInt32BE(16) * b.readUInt32BE(20);
  if (b.length < 4 || b.readUInt16BE(0) !== 0xffd8) return 0;
  for (let i = 2; i + 9 < b.length; ) {
    if (b[i] !== 0xff) return 0;
    const marker = b[i + 1];
    if (marker === 0xff) { i += 1; continue; }
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return b.readUInt16BE(i + 5) * b.readUInt16BE(i + 7);
    i += 2 + b.readUInt16BE(i + 2);
  }
  return 0;
}

export function parseSlipQr(text: string): SlipQr {
  const bank = slipVerify(text, false);
  const tm = bank ? null : trueMoneySlipVerify(text);
  const transRef = bank?.transRef ?? tm?.transactionId;
  if (transRef && normalizeBankRef(transRef)) return { kind: 'SLIP', sendingBank: (bank?.sendingBank ?? 'TMN').slice(0, 10), transRef };
  return { kind: text.startsWith('000201') ? 'PAYMENT' : 'OTHER' };
}

/**
 * What the QR on a slip picture says. It is a hint and a way to spot a transfer used twice, never proof of payment:
 * the format is public and anybody can draw one. Read on this server; the picture is sent nowhere.
 */
export async function readSlipQr(image: Buffer): Promise<SlipQr> {
  const pixels = pixelCount(image);
  if (!pixels || pixels > MAX_PIXELS) return { kind: 'NONE' };
  try {
    if (!ready) {
      // The package would otherwise download its reader from a public CDN.
      const wasm = readFileSync(require.resolve('zxing-wasm/reader/zxing_reader.wasm'));
      zxing.prepareZXingModule({ overrides: { wasmBinary: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) } });
      ready = true;
    }
    const codes = await zxing.readBarcodes(new Uint8Array(image), { formats: ['QRCode'], tryHarder: true, maxNumberOfSymbols: 4 });
    const found = codes.filter((c) => c.isValid && c.text).map((c) => parseSlipQr(c.text));
    const slips = new Map(found.filter((f) => f.kind === 'SLIP').map((f) => [`${f.sendingBank}:${f.transRef}`, f]));
    if (slips.size > 1) return { kind: 'OTHER' }; // two transfers in one picture: a person has to look
    return [...slips.values()][0] ?? found.find((f) => f.kind === 'PAYMENT') ?? found[0] ?? { kind: 'NONE' };
  } catch {
    return { kind: 'NONE' }; // an unreadable picture still goes to staff
  }
}
