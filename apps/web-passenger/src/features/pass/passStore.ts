import { create } from 'zustand';
import { apiFetch } from '../../services/api';

export interface PassPackage {
  id: string;
  name: string;
  amountBaht: number;
  days: number;
  tagline?: string;
  recommended?: boolean;
}

export type PassStatus =
  | { enabled: false }
  | {
      enabled: true;
      active: boolean;
      onTrial: boolean;
      expiresAt: string | null;
      daysLeft: number;
      freeRidesLeft: number;
      freeRidesPerMonth: number;
      /** Whole points in the wallet. */
      points: number;
      /** The rate right now: every `points` points give `days` days. promoName is null for the normal rate. */
      pointRate: { points: number; days: number; promoName: string | null; endsOn: string | null; maxDaysPerRedeem: number };
      trialDays: number;
      packages: PassPackage[];
    };

interface PassState {
  /** null until the server has answered; the server alone decides whether passes are on. */
  pass: PassStatus | null;
  load: () => Promise<PassStatus | null>;
}

export const usePassStore = create<PassState>((set, get) => ({
  pass: null,
  load: async () => {
    try {
      const pass = await apiFetch<PassStatus>('/api/v1/passenger/pass');
      set({ pass });
      return pass;
    } catch {
      return get().pass;
    }
  },
}));

/** The pass details when the feature is on, otherwise null. */
export const useActivePass = () => usePassStore((s) => (s.pass?.enabled ? s.pass : null));
