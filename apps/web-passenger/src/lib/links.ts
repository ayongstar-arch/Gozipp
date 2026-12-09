/**
 * Driver sign-up / driver app URL. Defaults to the deployment that works today; set
 * NEXT_PUBLIC_DRIVER_APP_URL=https://driver.gozipp.app once that subdomain's DNS is live.
 */
export const DRIVER_APP_URL = (process.env.NEXT_PUBLIC_DRIVER_APP_URL || 'https://gozipp-mobile-driver.vercel.app').replace(/\/$/, '');

/** Store and social links render only when set, so the page never links to "/" as a stand-in. */
const env = (v?: string) => (v || '').trim();
export const PLAY_STORE_URL = env(process.env.NEXT_PUBLIC_PLAY_STORE_URL);
export const APP_STORE_URL = env(process.env.NEXT_PUBLIC_APP_STORE_URL);
export const SOCIAL_LINKS = [
  { key: 'facebook', label: 'GOZIPP บน Facebook', url: env(process.env.NEXT_PUBLIC_FACEBOOK_URL) },
  { key: 'x', label: 'GOZIPP บน X', url: env(process.env.NEXT_PUBLIC_X_URL) },
  { key: 'instagram', label: 'GOZIPP บน Instagram', url: env(process.env.NEXT_PUBLIC_INSTAGRAM_URL) },
].filter((l) => l.url);
