import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../../services/api';
import { enableTopupPush } from '../../lib/pushToken';

export interface TopupPackage {
  id: string;
  amountBaht: number;
  points: number;
  bonusPoints: number;
}

/** Loads the packages on sale while `open` is true. Prices are never hard-coded in the app. */
export function useTopupPackages(open: boolean) {
  const [packages, setPackages] = useState<TopupPackage[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const res = await apiFetch<{ packages: TopupPackage[] }>('/api/v1/credit/packages');
      setPackages(res.packages);
      setSelectedId((id) => (res.packages.some((p) => p.id === id) ? id : res.packages[0]?.id ?? null));
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  const selected = packages.find((p) => p.id === selectedId) ?? null;
  return { packages, selected, select: setSelectedId, failed, reload: load };
}

export interface TopupPayment {
  paymentRef: string;
  amount: number;
  /** Points to be credited, including any bonus. */
  points: number;
  /** Always issued by the API. The app must never build a payment QR or guess the payee itself. */
  qrImageUrl: string;
  /** Set when the payment buys GOZIPP Pass days instead of points. */
  passDays?: number;
  /** Receiver the banking app will show, when it is not GOZIPP itself. */
  payeeName?: string | null;
  expiresAt?: string | null;
  /** 'BANK' = paid into GOZIPP's own account: the passenger attaches a slip and staff check it. */
  providerName?: string;
  bank?: { bankName: string; accountName: string; accountNo: string | null } | null;
}

export const createTopup = (packageId: string) =>
  createPayment('/api/v1/credit/topup', { packageId, paymentMethod: 'PROMPTPAY' });

/** Sends the displayed price too, so the server refuses instead of charging a price that has just changed. */
export const createPassPayment = (p: { id: string; amountBaht: number; days: number }) =>
  createPayment('/api/v1/passenger/pass/purchase', {
    packageId: p.id,
    shownAmountBaht: p.amountBaht,
    shownDays: p.days,
  });

async function createPayment(path: string, body: Record<string, string | number>): Promise<TopupPayment> {
  void enableTopupPush(); // started first, while the browser still counts this as the user's tap
  const data = await apiFetch(path, {
    method: 'POST',
    body: JSON.stringify(body),
  });
  if (!data?.paymentRef || !data?.qrImageUrl) {
    throw new Error('ไม่สามารถสร้าง QR สำหรับชำระเงินได้ กรุณาลองใหม่ภายหลัง');
  }
  const amount = Number(data.amount);
  return {
    paymentRef: data.paymentRef,
    amount,
    points: amount + (Number(data.bonusPoints) || 0),
    qrImageUrl: data.qrImageUrl,
    passDays: data.passDays,
    payeeName: data.payeeName,
    expiresAt: data.expiresAt,
    providerName: data.providerName,
    bank: data.bank,
  };
}

/** Downloads the QR. Returns false when the image could only be opened in a new tab. */
export async function saveTopupQr(payment: Pick<TopupPayment, 'qrImageUrl' | 'amount'>): Promise<boolean> {
  try {
    const res = await fetch(payment.qrImageUrl);
    if (!res.ok) throw new Error(`QR download failed: ${res.status}`);
    const blobUrl = URL.createObjectURL(await res.blob());
    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = `gozipp-promptpay-${payment.amount}thb.png`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(blobUrl);
    return true;
  } catch {
    window.open(payment.qrImageUrl, '_blank');
    return false;
  }
}
