/** Shapes of /api/v1/admin/bank-transfer and the rules the review page shows. The server checks every rule again. */
export interface SlipSummary { waiting: number; oldestAt: string | null; approvedToday: number; bahtToday: number; salesOpen: boolean }

export interface SlipPayment {
  paymentRef: string;
  status: string;
  amountBaht: number;
  passDays: number;
  packageId: string | null;
  passengerName: string;
  passengerPhone: string;
  bank: { bankName: string; accountName: string; accountNo?: string | null } | null;
  bankRef: string | null;
  refundRef: string | null;
  slipStatus: 'SUBMITTED' | 'APPROVED' | 'REJECTED' | null;
  slipAt: string | null;
  rejectReason: string | null;
  seenBefore: boolean;
  slipQr: {
    kind: 'SLIP' | 'PAYMENT' | 'OTHER' | 'NONE'; bank: string | null; transRef: string | null;
    transferredAt: string | null; dateOnly: boolean; timeWarning: 'FORMAT' | 'BEFORE_PURCHASE' | 'FUTURE' | null;
  } | null;
  rejectedSlips: number;
  createdAt: string;
  confirmedAt: string | null;
}

const BANKS: Record<string, string> = {
  '002': 'กรุงเทพ', '004': 'กสิกรไทย', '006': 'กรุงไทย', '011': 'ทีทีบี', '014': 'ไทยพาณิชย์', '022': 'ซีไอเอ็มบี', '024': 'ยูโอบี',
  '025': 'กรุงศรีฯ', '030': 'ออมสิน', '033': 'ธอส.', '034': 'ธ.ก.ส.', '067': 'ทิสโก้', '069': 'เกียรตินาคินภัทร', '073': 'แลนด์ แอนด์ เฮ้าส์', TMN: 'ทรูมันนี่',
};
export const bankName = (code: string | null) => (code ? BANKS[code] ?? `รหัส ${code}` : '-');

export const baht = (n: number, digits = 2) => `฿${n.toLocaleString('th-TH', { minimumFractionDigits: digits, maximumFractionDigits: 2 })}`;
export const when = (iso: string, dateOnly = false) => new Date(iso).toLocaleString('th-TH', {
  day: 'numeric', month: 'short', timeZone: 'Asia/Bangkok', ...(dateOnly ? {} : { hour: '2-digit', minute: '2-digit' }),
});
export const waited = (iso: string, now = Date.now()) => {
  const min = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60000));
  return min < 1 ? 'ไม่ถึง 1 นาที' : min < 60 ? `${min} นาที` : min < 1440 ? `${Math.floor(min / 60)} ชม. ${min % 60} นาที` : `${Math.floor(min / 1440)} วัน`;
};
export const plainRef = (ref: string) => ref.replace(/[\s-]/g, '').toUpperCase();
export const isWaiting = (p: SlipPayment) => p.status === 'PENDING' && p.slipStatus === 'SUBMITTED';

export interface Check { state: 'ok' | 'warn' | 'unknown'; label: string; detail: string }

/** What the system could compare by itself. None of it proves that money arrived. */
export function checksOf(p: SlipPayment): Check[] {
  const qr = p.slipQr;
  if (!qr) return [];
  const checks: Check[] = [
    qr.kind === 'SLIP' ? { state: 'ok', label: 'QR บนสลิป', detail: `อ่านได้ · ธนาคาร${bankName(qr.bank)}` }
      : { state: 'warn', label: 'QR บนสลิป', detail: qr.kind === 'NONE' ? 'อ่านไม่ได้ หรือไม่มี QR' : 'ไม่ใช่ QR ของสลิปใบเดียว' },
    p.seenBefore ? { state: 'warn', label: 'การใช้ซ้ำ', detail: 'สลิปหรือการโอนนี้เคยแนบกับรายการอื่น' }
      : qr.kind === 'SLIP' ? { state: 'ok', label: 'การใช้ซ้ำ', detail: 'ไม่เคยใช้กับรายการอื่น' }
      : { state: 'unknown', label: 'การใช้ซ้ำ', detail: 'รูปนี้ไม่เคยใช้ แต่ตรวจเลขโอนไม่ได้' },
  ];
  if (qr.kind === 'SLIP') {
    const time = qr.transferredAt ? `โอน ${when(qr.transferredAt, qr.dateOnly)}` : '';
    checks.push(
      qr.timeWarning === 'FORMAT' ? { state: 'warn', label: 'เวลาโอน', detail: 'เลขอ้างอิงไม่ตรงกับรูปแบบที่เคยเห็นของธนาคารนี้' }
      : qr.timeWarning === 'BEFORE_PURCHASE' ? { state: 'warn', label: 'เวลาโอน', detail: `${time} ก่อนสั่งซื้อ อาจเป็นสลิปเก่า` }
      : qr.timeWarning === 'FUTURE' ? { state: 'warn', label: 'เวลาโอน', detail: `${time} หลังเวลาที่แนบสลิป` }
      : qr.transferredAt ? { state: 'ok', label: 'เวลาโอน', detail: `${time} ตรงกับช่วงที่สั่งซื้อ` }
      : { state: 'unknown', label: 'เวลาโอน', detail: 'ธนาคารนี้ยังอ่านเวลาจากเลขอ้างอิงไม่ได้' });
  }
  if (p.rejectedSlips >= 3) checks.push({ state: 'warn', label: 'ประวัติผู้ซื้อ', detail: `สลิปไม่ผ่าน ${p.rejectedSlips} ครั้งใน 30 วัน` });
  return checks;
}
export const warningsOf = (p: SlipPayment) => checksOf(p).filter((c) => c.state === 'warn').length;
