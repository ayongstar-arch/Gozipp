import { useEffect } from 'react';
import { useAuthStore } from '../stores/authStore';
import { apiFetch } from '../services/api';

/**
 * The signed-in passenger's own invite code, or null while it is not known yet.
 * Most sign-in responses leave it out, so it is loaded once. Never fall back to another value:
 * the server matches this code exactly, and a made-up one gives the inviter no reward.
 */
export function useReferralCode(): string | null {
  const id = useAuthStore((state) => state.user?.id);
  const code = useAuthStore((state) => state.user?.referralCode);

  useEffect(() => {
    if (!id || code) return;
    apiFetch('/api/v1/passenger/me')
      .then((data: any) => {
        const { user, setUser } = useAuthStore.getState();
        if (data?.user?.referralCode && user?.id === data.user.id) {
          setUser({ ...user!, referralCode: data.user.referralCode });
        }
      })
      .catch(() => undefined); // stays hidden; tried again the next time the screen opens
  }, [id, code]);

  return code || null;
}
