import type { CapacitorConfig } from '@capacitor/cli';

/**
 * GOZIPP Driver — Capacitor shell.
 *
 * The app ships its own web bundle (`next build` with output: 'export' -> `out/`),
 * so `server.url` is intentionally NOT set: no remote code loading.
 * Required env for native builds: NEXT_PUBLIC_API_URL (points to the Nest API).
 */
const config: CapacitorConfig = {
  appId: 'com.gozipp.driver',
  appName: 'GOZIPP',
  webDir: 'out',
  server: {
    // Capacitor origin becomes https://localhost (Android) — allowlisted in
    // packages/api/common/cors.util.ts. Never allow cleartext traffic.
    androidScheme: 'https',
  },
  android: {
    allowMixedContent: false,
  },
  plugins: {
    SplashScreen: {
      launchAutoHide: true,
      launchShowDuration: 1200,
      showSpinner: false,
    },
    PushNotifications: {
      presentationOptions: ['badge', 'sound', 'alert'],
    },
  },
};

export default config;
