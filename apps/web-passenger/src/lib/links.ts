/**
 * Driver sign-up / driver app URL. Defaults to the deployment that works today; set
 * NEXT_PUBLIC_DRIVER_APP_URL=https://driver.gozipp.app once that subdomain's DNS is live.
 */
export const DRIVER_APP_URL = (process.env.NEXT_PUBLIC_DRIVER_APP_URL || 'https://gozipp-mobile-driver.vercel.app').replace(/\/$/, '');
