import { create } from 'zustand';

/** Where the app is running, which decides how it can be put on the home screen. */
export type InstallWay = 'PROMPT' | 'IOS_SAFARI' | 'IOS_CHROME' | 'ANDROID_MENU' | 'OPEN_BROWSER' | 'NONE';

interface InstallState {
  ready: boolean;
  installed: boolean;
  prompt: any | null;
  way: InstallWay;
}

export const useInstallStore = create<InstallState>(() => ({ ready: false, installed: false, prompt: null, way: 'NONE' }));

export function detectInstallWay(ua: string, touchPoints = 0): InstallWay {
  const ios = /iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && touchPoints > 1);
  const android = /android/i.test(ua);
  if (!ios && !android) return 'NONE';
  // Browsers inside other apps cannot add to the home screen.
  if (/\bLine\/|FBAN|FBAV|FB_IAB|Instagram|GSA\/|TikTok|musical_ly|BytedanceWebview|; wv\)/i.test(ua)) return 'OPEN_BROWSER';
  if (android) return 'ANDROID_MENU';
  return /CriOS|EdgiOS|FxiOS/i.test(ua) ? 'IOS_CHROME' : 'IOS_SAFARI';
}

let started = false;

/** Call once on load: the browser fires its install event early, before most screens exist. */
export function startInstall() {
  if (started || typeof window === 'undefined') return;
  started = true;
  const native = Boolean((window as any).Capacitor?.isNativePlatform?.());
  const installed =
    native || window.matchMedia('(display-mode: standalone)').matches || Boolean((navigator as any).standalone);
  useInstallStore.setState({ ready: true, installed, way: detectInstallWay(navigator.userAgent, navigator.maxTouchPoints) });
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    useInstallStore.setState({ prompt: e, way: 'PROMPT' });
  });
  window.addEventListener('appinstalled', () => useInstallStore.setState({ installed: true, prompt: null }));

  if (!native && process.env.NODE_ENV === 'production' && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => {});
  }
}

/** Shows the browser's own install dialog. Each event can be used only once. */
export async function runInstallPrompt() {
  const { prompt } = useInstallStore.getState();
  if (!prompt) return;
  await prompt.prompt();
  const choice = await prompt.userChoice;
  useInstallStore.setState({
    prompt: null,
    installed: choice.outcome === 'accepted',
    way: detectInstallWay(navigator.userAgent, navigator.maxTouchPoints),
  });
}
