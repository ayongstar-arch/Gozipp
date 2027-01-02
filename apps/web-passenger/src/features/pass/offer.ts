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
