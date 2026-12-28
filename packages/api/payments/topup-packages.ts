/** The only top-ups on sale. The app sends a package id; price and points always come from here. */
export const TOPUP_PACKAGES = [
  { id: 'P100', amountBaht: 100, points: 100 },
  { id: 'P300', amountBaht: 300, points: 300 },
  { id: 'P500', amountBaht: 500, points: 500 },
] as const;

export const TOPUP_PACKAGE_IDS: string[] = TOPUP_PACKAGES.map((p) => p.id);
export const findTopupPackage = (id: string) => TOPUP_PACKAGES.find((p) => p.id === id);
