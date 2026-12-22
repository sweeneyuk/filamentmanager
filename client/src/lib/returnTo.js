// Single sign-on always comes back to the start page, so a scanned label would lose its spool.
const KEY = 'fm_return_to';

/** Only a page of this app, never another site. */
export const isOwnPage = (path) => typeof path === 'string' && /^\/(?![/\\])/.test(path) && !/^\/(login)?(\?|$)/.test(path);

export function rememberPage() {
  const path = window.location.pathname + window.location.search;
  try {
    if (isOwnPage(path)) sessionStorage.setItem(KEY, path);
    else sessionStorage.removeItem(KEY);
  } catch { /* storage unavailable */ }
}

export function takeRememberedPage() {
  try {
    const path = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    return isOwnPage(path) ? path : null;
  } catch {
    return null;
  }
}
