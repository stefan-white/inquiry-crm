import { emailAddress, externalPeer, reviewChannels } from "./identity";

function addresses(value: unknown) {
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { return null; }
  }
  if (!Array.isArray(value)) return null;
  const result = value.map(item => typeof item?.address === "string" ? emailAddress(item.address) : "");
  if (result.some(address => !address) || result.length !== new Set(result).size) return null;
  return result.sort();
}

export function participation(input: unknown, mailbox: string) {
  const data = input as { to?: unknown; cc?: unknown };
  const to = addresses(data?.to);
  const cc = addresses(data?.cc ?? []);
  if (!to?.length || !cc || to.some(address => cc.includes(address))) return null;
  const role = to.includes(mailbox) ? to.length === 1 ? "primary" : "multiple" :
    cc.includes(mailbox) ? "copy" : null;
  return role ? { role, to, cc, key: JSON.stringify([to, cc]) } : null;
}

// Only a read-only correspondence view may accept an additional copy to
// a public company address. Task completion still requires a single recipient.
export function directBuyerEnvelope(input: unknown, buyer: string, company: Set<string>) {
  const data = input as { to?: unknown; bcc?: unknown; bccCount?: unknown };
  const to = addresses(data?.to);
  if (!to?.includes(buyer) || company.has(buyer) || (data.bcc !== undefined && addresses(data.bcc)?.length !== 0)) return false;
  if ((data.bccCount ?? 0) !== 0) return false;
  return to.every(address => address === buyer || company.has(address));
}

// Caller has already matched Message-ID, sender, binding, time and recipients.
export function matchesUnprefixedReply(forwardSubject: string, quote: string, subject: string, text: string) {
  const original = forwardSubject.replace(/^(?:fw|fwd|转发|轉寄)\s*[:：]\s*/i,"").trim();
  if (original === forwardSubject.trim() || original.length < 12 || original !== subject.trim()) return false;
  const compact = (s: string) => s.replace(/[\s>]+/g,"");
  const body = compact(text);
  const excerpt = compact(quote).slice(0,120);
  return excerpt.length === 120 && body.indexOf(excerpt) >= 30;
}

// Some forwards have a single From and an explicit Cc but no To line. The
// copied address cannot be substituted for the author of the original mail.
export function ccOnlyHeader(subject: string, body: string) {
  const original = subject.match(/^fw:\s*([^\r\n]+)$/i)?.[1];
  if (!original) return null;
  const header = body.trim().match(/^---- Forwarded Message ----\r?\nFrom[^<>\r\n]{1,120}<([^<>\s]+)>Date\d{1,2}\/\d{1,2}\/\d{4} \d{1,2}:\d{2}Cc[^<>\r\n]{1,120}<([^<>\s]+)>Subject([^\r\n]+)\r?\n([\s\S]+)$/);
  if (!header || header[3].trim() !== original || !emailAddress(header[2])) return null;
  const peer = emailAddress(header[1]);
  if (!externalPeer(peer,reviewChannels([], [])) || peer === emailAddress(header[2])) return null;
  const quote = header[4].replace(/\s+/g,"").slice(0,90);
  return quote.length === 90 ? { peer, subject: original, quote, cc: emailAddress(header[2]) } : null;
}
