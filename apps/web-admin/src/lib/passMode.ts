import { useEffect, useState } from 'react';
import { adminFetch } from './adminApi';

export interface PassPackage {
  id: string;
  name: string;
  amountBaht: number;
  days: number;
}

/** As the admin overview returns it, closed packages included. */
export interface PassPackageRow extends PassPackage {
  tagline: string;
  recommended: boolean;
  active: boolean;
  sortOrder: number;
  sold30Days: number;
  baht30Days: number;
}

export interface PassRules {
  trialDays: number;
  freeRidesPerMonth: number;
  maxScheduledRides: number;
  pointsPerDay: number;
  referralDays: number;
}

export interface PassCatalog {
  enabled: boolean;
  trialDays?: number;
  packages?: PassPackage[];
}

export interface PassOverview {
  enabled: true;
  members: { withPass: number; onTrial: number; expired: number };
  salesBaht: { today: number; last30Days: number; total: number };
  packages: PassPackageRow[];
  days30Days: { purchased: number; converted: number; staff: number; rewards: number };
  rules?: PassRules;
}

let cached: PassCatalog | null = null;
const listeners = new Set<(c: PassCatalog) => void>();

export function invalidatePassCatalog() {
  cached = null;
  adminFetch<PassCatalog>('/api/v1/public/pass-packages')
    .then((res) => {
      cached = res;
      listeners.forEach((fn) => fn(res));
    })
    .catch(() => {});
}

/** Which payment model the API runs. GOZIPP Pass is the default, so it is assumed until the API has answered. */
export function usePassCatalog(): PassCatalog {
  const [catalog, setCatalog] = useState<PassCatalog>(cached ?? { enabled: true });
  useEffect(() => {
    let active = true;
    const onUpdate = (next: PassCatalog) => {
      if (active) setCatalog(next);
    };
    listeners.add(onUpdate);
    adminFetch<PassCatalog>('/api/v1/public/pass-packages')
      .then((res) => {
        cached = res;
        if (active) setCatalog(res);
      })
      .catch(() => {});
    return () => {
      active = false;
      listeners.delete(onUpdate);
    };
  }, []);
  return catalog;
}

/** Adds (or, negative, takes back) days of use. With a tripId the API allows it once per trip. */
export const adjustPassDays = (body: { passengerId: string; days: number; reason: string; tripId?: string }) =>
  adminFetch<{ applied: boolean }>('/api/v1/admin/pass/adjust', {
    method: 'POST',
    body: JSON.stringify({ ...body, requestId: crypto.randomUUID() }),
  });
