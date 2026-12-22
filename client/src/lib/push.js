// Turning alerts on and off for this browser.
export const PUSH_WORKER = '/push-sw.js';

export const ALERT_TYPES = [
  { name: 'alert_spool_short', label: 'A spool will run out before the print ends' },
  { name: 'alert_runout', label: 'A spool runs out' },
  { name: 'alert_paused', label: 'A print pauses' },
  { name: 'alert_failed', label: 'A print fails' },
  { name: 'alert_finished', label: 'A print finishes' },
  { name: 'alert_backup', label: 'The backup copy stops working' },
];

/** Alerts are on until switched off. */
export const alertOn = (settings, name) => settings?.[name] !== 'false';

/** A name the owner will recognise in the device list, such as "Chrome on Android". */
export function deviceName(userAgent = '') {
  const pick = (options) => options.find(([pattern]) => pattern.test(userAgent))?.[1];
  const browser = pick([[/Edg/, 'Edge'], [/OPR\//, 'Opera'], [/SamsungBrowser/, 'Samsung Internet'], [/Firefox|FxiOS/, 'Firefox'],
    [/Chrome|CriOS/, 'Chrome'], [/Safari/, 'Safari']]) || 'Browser';
  const system = pick([[/Android/, 'Android'], [/iPhone/, 'iPhone'], [/iPad/, 'iPad'], [/Windows/, 'Windows'],
    [/Mac OS X/, 'Mac'], [/Linux/, 'Linux']]);
  return system ? `${browser} on ${system}` : browser;
}

/** Why alerts can't be turned on here, or null when they can. */
export function pushProblem(win = window) {
  if (!win.isSecureContext) return 'Alerts need the secure address. Open the app at its https:// address on this device, then come back here.';
  if (!('serviceWorker' in win.navigator) || !('PushManager' in win) || !('Notification' in win)) {
    return /iPhone|iPad/.test(win.navigator.userAgent)
      ? 'On an iPhone or iPad, add the app to your home screen first, then open it from there.'
      : "This browser doesn't support alerts.";
  }
  if (win.Notification.permission === 'denied') return "Alerts are blocked for this site. Allow notifications in the browser's site settings, then reload.";
  return null;
}

export function keyBytes(base64url) {
  const raw = atob(base64url.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

const sameKey = (buffer, bytes) => {
  if (!buffer) return false;
  const have = new Uint8Array(buffer);
  return have.length === bytes.length && have.every((b, i) => b === bytes[i]);
};

const workerRegistration = async () => {
  const all = await navigator.serviceWorker.getRegistrations();
  return all.find((r) => [r.active, r.waiting, r.installing].some((w) => w?.scriptURL.endsWith(PUSH_WORKER)));
};

/** This browser's subscription, or null. */
export async function currentSubscription() {
  if (pushProblem()) return null;
  return (await (await workerRegistration())?.pushManager.getSubscription()) || null;
}

/** Asks for permission and subscribes. Returns null if the person said no. */
export async function subscribe(publicKey) {
  if (await Notification.requestPermission() !== 'granted') return null;
  await navigator.serviceWorker.register(PUSH_WORKER);
  const { pushManager } = await navigator.serviceWorker.ready;
  const key = keyBytes(publicKey);
  const existing = await pushManager.getSubscription();
  if (existing && sameKey(existing.options.applicationServerKey, key)) return existing;
  await existing?.unsubscribe(); // made for another server key, such as before a restore
  return pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
}
