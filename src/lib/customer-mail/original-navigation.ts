const base = "https://crm.invalid";

export function mailReturnPath(value: unknown) {
  if (typeof value !== "string" || !value.startsWith("/dashboard") || value.length > 2048 ||
    value.includes("\\") || Array.from(value).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) return null;
  const url = new URL(value, base);
  if (url.origin !== base || (url.pathname !== "/dashboard" && !url.pathname.startsWith("/dashboard/"))) return null;
  return url.pathname + url.search + url.hash;
}

function withReturn(href: string, returnTo: string) {
  const destination = mailReturnPath(returnTo);
  if (!destination) return href;
  const url = new URL(href, base);
  url.searchParams.set("returnTo", destination);
  return url.pathname + url.search + url.hash;
}

export function withMailReturn(href: string, returnTo: string) {
  return href.startsWith("/dashboard/mail/") ? withReturn(href, returnTo) : href;
}

export function withInquiryReturn(href: string, returnTo: string) {
  return href.startsWith("/dashboard/followups/first-contact?") ? withReturn(href, returnTo) : withMailReturn(href, returnTo);
}

const businessTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

export function formatMailTime(value: Date | string) {
  return businessTime.format(typeof value === "string" ? new Date(value) : value);
}
