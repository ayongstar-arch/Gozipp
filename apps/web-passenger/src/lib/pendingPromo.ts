/** Coupon chosen on the booking screen; sent with the next ride request, then cleared. */
const KEY = 'gozipp_pending_promo';
export function setPendingPromo(code: string | null): void {
  try { code ? sessionStorage.setItem(KEY, code) : sessionStorage.removeItem(KEY); } catch { /* ignore */ }
}
export function getPendingPromo(): string | undefined {
  try { return sessionStorage.getItem(KEY) || undefined; } catch { return undefined; }
}
