/** Marketing copy only; the API (PASS_RULES.trialDays) decides the real trial length. Keep them equal. */
export const TRIAL_DAYS = 14;
export const TRIAL_BADGE = `ใช้ฟรี ${TRIAL_DAYS} วัน`;

const KEY = 'gozipp_selected_pass';

/** Remembers the package picked on the landing page until the passenger has signed in. */
export const rememberPass = (id: string) => {
  try { sessionStorage.setItem(KEY, id); } catch { /* storage blocked: they pick again in the app */ }
};

export const takeRememberedPass = (): string | null => {
  try {
    const id = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    return id;
  } catch {
    return null;
  }
};
