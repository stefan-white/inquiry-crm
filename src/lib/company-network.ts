// Same-day window in UTC+8. An unset window permits collection at any time.
const minute = 60000;
function networkWindow() {
  const value = process.env.CRM_NETWORK_WINDOW?.trim();
  if (!value) return [0, 1440];
  const match = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (match) {
    const [, h1, m1, h2, m2] = match.map(Number);
    const start = h1 * 60 + m1, end = h2 * 60 + m2;
    if (start < end) return [start, end];
  }
  throw new Error("Invalid CRM_NETWORK_WINDOW");
}
export function companyNetwork(now = Date.now()) {
  const [start, end] = networkWindow();
  const midnight = Math.floor((now + 480 * minute) / 86400000) * 86400000 - 480 * minute;
  const opens = midnight + start * minute;
  const closing = now >= midnight + end * minute;
  const offline = now < opens;
  return { offline, closing, opens, available: !offline && !closing,
    next: closing ? opens + 86400000 : Math.max(now, opens),
    warming: end !== 1440 && now >= opens && now < opens + 15 * minute };
}
export function retryTime(now: number, paused: boolean, retryAfter = 0) {
  const policy = companyNetwork(now);
  return companyNetwork(Math.max(paused ? policy.opens + 86400000 : now, retryAfter)).next;
}
