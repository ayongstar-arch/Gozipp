import { apiFetch } from '../../services/api';

/** A pass paid into GOZIPP's own bank account, as the server sees it. */
export interface BankPayment {
  paymentRef: string;
  status: string;
  amount: number;
  passDays: number;
  providerName: 'BANK';
  qrImageUrl: string | null;
  bank: { bankName: string; accountName: string; accountNo: string | null } | null;
  slip: { status: 'SUBMITTED' | 'APPROVED' | 'REJECTED'; reason: string | null; at: string } | null;
  rejectReason: string | null;
}

const PATH = '/api/v1/passenger/pass/bank-payment';
const only = (res: { payment: BankPayment | null }) => res.payment;

/** The unfinished payment to come back to, if any. */
export const currentBankPayment = () => apiFetch<{ payment: BankPayment | null }>(PATH).then(only);

export const readBankPayment = (ref: string) =>
  apiFetch<{ payment: BankPayment }>(`${PATH}/${encodeURIComponent(ref)}`).then((r) => r.payment);

export async function uploadSlip(ref: string, file: File): Promise<BankPayment> {
  const body = new FormData();
  body.append('file', await shrink(file), 'slip');
  const res = await apiFetch<{ payment: BankPayment }>(`${PATH}/${encodeURIComponent(ref)}/slip`, { method: 'POST', body });
  return res.payment;
}

const MAX_SIDE = 2000;

/** Phone photos can be larger than the 5 MB limit or HEIC; screenshots are sent untouched. */
async function shrink(file: File): Promise<Blob> {
  if (file.size < 2 * 1024 * 1024 && /^image\/(jpeg|png|webp)$/.test(file.type)) return file;
  try {
    const image = await createImageBitmap(file);
    const scale = Math.min(1, MAX_SIDE / Math.max(image.width, image.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(image.width * scale);
    canvas.height = Math.round(image.height * scale);
    canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((done) => canvas.toBlob((b) => done(b ?? file), 'image/jpeg', 0.88));
  } catch {
    return file; // the server says what is wrong with it
  }
}
