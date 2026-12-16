import { emailAddress } from "./identity";

type Origin = { text: string; subject: string; mailbox: string; sellerBox: string; recipients: unknown };
type Address = { address?: string };

function addresses(input: unknown) {
  if (!Array.isArray(input)) return [];
  const values = input.map((item: Address) => typeof item?.address === "string" ? emailAddress(item.address) : "");
  return values.some(v=>!v) || new Set(values).size !== values.length ? [] : values.sort();
}

export function siteIdentifier(text: string) {
  const ids = [...text.matchAll(/(?:\b|New inquiry)Lead\s*ID\s*([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})/ig)];
  return ids.length === 1 ? ids[0][1] : null;
}

// The caller verified the exact structured form against the operator's original.
// Match a second, outer envelope and the entire inner quote. The mail client
// can change spacing and timezone. Never infer a date from this display string.
export function quotedSiteBody(root: Origin, text: string, buyer: string, recipients: unknown) {
  const outgoing = recipients as {to?: Address[]; cc?: Address[]; bccCount?: number; bcc?: unknown[]};
  const incoming = root.recipients as {to?: Address[]; cc?: Address[]};
  const to = addresses(incoming?.to);
  if (!to.includes(root.sellerBox) || !Array.isArray(incoming.cc) || incoming.cc.length ||
      !buyer || addresses(outgoing?.to).join() !== buyer || !Array.isArray(outgoing.cc) || outgoing.cc.length ||
      outgoing.bccCount !== 0 || (outgoing.bcc !== undefined && (!Array.isArray(outgoing.bcc) || outgoing.bcc.length))) return null;
  const lead = siteIdentifier(root.text);
  const marker = "---- Forwarded Message ----";
  const at = text.indexOf(marker);
  if (!lead || siteIdentifier(text) !== lead || at < 30 || text.lastIndexOf(marker) !== at ||
      text.slice(at).replace(/\s+/g,"") !== root.text.replace(/\s+/g,"")) return null;
  const before = text.slice(0,at).trimEnd();
  const header = before.match(/\nFrom:[^\r\n<>]*<([^<>\r\n]+)>\r?\nDate: \d{4}-\d\d-\d\d \d\d:\d\d:\d\d\r?\nTo: ([^\r\n]+)\r?\nSubject: ([^\r\n]+)$/i) ??
    before.match(/\n---- 转发的邮件 ----\r?\n发件人[^\r\n<>]*<([^<>\r\n]+)>[ \t]+日期[ \t]+\d{4}年\d{1,2}月\d{1,2}日 \d\d?:\d\d[ \t]+收件人[ \t]+([^\r\n]+?)[ \t]+抄送至[ \t]+主题[ \t]+([^\r\n]+)$/);
  if (!header || emailAddress(header[1]) !== root.mailbox || header[3].trim() !== root.subject) return null;
  const quotedTo = header[2].split(",").map(part =>
    emailAddress(part.match(/^[^<>@\r\n]*<([^<>\r\n]+)>\s*$/)?.[1] ?? "")).sort();
  if (JSON.stringify(to) !== JSON.stringify(quotedTo)) return null;
  const authored = before.slice(0,header.index).trim();
  if (authored.length < 30 || /^(?:From:|---- 转发的邮件 ----|>|自动回复|auto(?:matic)?[ -]reply)/im.test(authored)) return null;
  return authored;
}
