// Bridge to the module backend (window.vice is injected by Vice's module preload).

export const inVice = typeof window !== 'undefined' && !!window.vice;

let toastFn = () => {};
export function setToast(fn) {
  toastFn = fn;
}
export function toast(text, bad = false) {
  toastFn(text, bad);
}

/** Calls the backend; errors become a toast (pass quiet: true to handle them yourself). */
export async function api(method, ...args) {
  try {
    return await window.vice.invoke('api', method, ...args);
  } catch (err) {
    const msg = String((err && err.message) || err).replace(/^Error invoking remote method 'api': (Error: )?/, '');
    toast(msg, true);
    throw new Error(msg);
  }
}

export function on(channel, cb) {
  if (!inVice) return () => {};
  return window.vice.on(channel, cb) || (() => {});
}

export function ago(ms) {
  if (!ms) return '';
  const s = (Date.now() - ms) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)} d ago`;
  return new Date(ms).toLocaleDateString();
}

export function fullDate(ms) {
  return ms ? new Date(ms).toLocaleString([], { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
}
