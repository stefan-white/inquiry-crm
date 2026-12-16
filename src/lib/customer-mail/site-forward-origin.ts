import { emailAddress, externalPeer, legacyMailBuyer, reviewChannels, websiteNotificationFields } from "./identity";

export const websiteSubject = /^(?:fw|fwd|转发)\s*[:：]\s*(New EXAMPLE (?:inquiry from \S.*|CN website inquiry)|New EXAMPLE website inquiry|example "[^"\r\n]{1,120}"|New message from &quot;汽车专业生产线设备供应商-示例智能&quot;)$/i;
export const oldFormSubject = "New message from &quot;汽车专业生产线设备供应商-示例智能&quot;";
const compact = (value: string) => value.replace(/\s+/g, "");
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
type Copy = { subject: string; text: string; html: string };

// Older Elementor submissions are self-addressed. The address in the form,
// never the relay address, is the potential buyer. Require both stored formats.
type Original = Copy & { sender?: string; recipient?: string; submittedAt?: Date };
// The two plain-text forms can share a subject. Match the entire submission
// and its envelope, including the original minute shown by NetEase in China.
function plainFormPeer(copy: Copy, original: Original, mailbox: string) {
  if (mailbox !== "info@staff.example.invalid" || original.recipient !== mailbox || !original.submittedAt ||
      original.html || !original.text || original.text.length > 20000 || copy.text.length > 22000) return null;
  const isWebsiteForm = original.subject === "New EXAMPLE website inquiry";
  const sender = isWebsiteForm ? "inquiry@send.primary.example.invalid" : "relay-one@forms.example.invalid";
  if (original.sender !== sender) return null;
  const header = copy.text.trim().match(/^(?:Example_info\s+info@staff\.example\.invalid\s+)?---- Forwarded Message ----\r?\nFrom EXAMPLE<([^<>]+)> Date (\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{1,2}):(\d\d) To <([^<>]+)> Subject ([^\r\n]+)\r?\n([\s\S]+)$/i);
  if (!header || header[1] !== sender || header[7] !== mailbox || header[8].trim() !== original.subject) return null;
  const local = new Date(+original.submittedAt + 8*3600000);
  if ([local.getUTCMonth()+1,local.getUTCDate(),local.getUTCFullYear(),local.getUTCHours(),local.getUTCMinutes()]
    .some((value,i)=>value!==Number(header[i+2]))) return null;
  const text = original.text.replace(/\r\n/g,"\n").trim();
  if (header[9].replace(/\r\n/g,"\n").trim() !== text || (text.match(/@/g) ?? []).length !== 1) return null;
  let address: string;
  if (isWebsiteForm) {
    const id = text.match(/^Lead: ([\da-f-]+)\nSite: https:\/\/www\.factory\.example\.invalid\nPage: \/contact\n/i)?.[1];
    const contact = text.match(/^email:[ \t]*([^\s<>]+)[ \t]*$/mi);
    if (!id || !uuid.test(id) || !contact || (text.match(/^(?:Lead|Site|Page|email|message):/gim) ?? []).length !== 5 ||
        text.search(/^message:[ \t]*\S/mi) < contact.index!) return null;
    address = contact[1];
  } else {
    if (!/^发件人：/.test(text) || !/\n--\s*\n这封邮件来自 \(https:\/\/equipment\.example\.invalid\/contact\/\)$/.test(text)) return null;
    // In the old template the name and address may have no separating space.
    const buyer = legacyMailBuyer(sender,original.subject,text);
    const name = original.subject.match(/^example "([^"]+)"$/i)?.[1];
    if (!buyer || !name || text.split("\n")[0].slice(4).trim().toLowerCase() !== (name+buyer.peer).toLowerCase()) return null;
    address = buyer.peer;
  }
  const peer = emailAddress(address);
  return peer !== sender && externalPeer(peer,reviewChannels([],[])) ? peer : null;
}

function elementorPeer(copy: Copy, original: Original, mailbox: string) {
  if (mailbox !== "info@primary.example.invalid" || original.sender !== mailbox || original.recipient !== mailbox ||
      !(original.submittedAt instanceof Date) || !Number.isFinite(+original.submittedAt) ||
      original.text.length > 20000 || original.html.length > 40000 || copy.text.length > 40000) return null;
  const header = copy.text.trim().match(/^---- 转发的原邮件 ----\r?\n发件人汽车专业生产线设备供应商-示例智能<info@primary\.example\.invalid>日期(\d{4})年(\d{1,2})月(\d{1,2})日 (\d{1,2}):(\d\d)收件人<info@primary\.example\.invalid>主题([^\r\n]+)\r?\n([\s\S]+)$/);
  if (!header || header[6] !== original.subject) return null;
  const local = new Date(+original.submittedAt + 8*3600000);
  if ([local.getUTCFullYear(),local.getUTCMonth()+1,local.getUTCDate(),local.getUTCHours(),local.getUTCMinutes()]
      .some((value,i)=>value!==Number(header[i+1]))) return null;
  const normalize = (s:string) => s.replace(/\s+/g," ").trim();
  const html = original.html.replace(/<br\s*\/?>/gi,"\n");
  const data = original.text.replace(/\r\n/g,"\n").trim();
  if (/[<>]/.test(html) || normalize(html)!==normalize(data) || normalize(header[7])!==normalize(data)) return null;
  const form = data.match(/^Name: [^\n]+\nEmail: ([^\s<>]+)\nPhone number: [^\n]*\nMessage: ([\s\S]+?)\n+---\n+Date: \d{2}\/\d{2}\/\d{4}\nTime: \d\d:\d\d\nPage URL: https:\/\/global\.example\.invalid\/contact\/\nUser Agent: [\s\S]+\nRemote IP: [\da-f.:]+\nPowered by: Elementor$/i);
  if (!form || !form[2].trim() || (data.match(/@/g) ?? []).length !== 1 ||
      (data.match(/^(?:Date|Time|User Agent|Remote IP|Powered by):/gim) ?? []).length !== 5 ||
      (data.match(/^(?:Name|Email|Message|Phone number|Page URL):/gim) ?? []).length !== 5) return null;
  const peer = emailAddress(form[1]);
  return externalPeer(peer,reviewChannels([],[])) && peer !== mailbox ? peer : null;
}

// The mail client may flatten all labels into one line. Never split the email
// address out of that line. Compare the structured copy to the operator's source.
export function verifiedSitePeer(copy: Copy, original: Original, mailbox: string) {
  if (copy.subject.match(websiteSubject)?.[1] !== original.subject) return null;
  if (original.subject === oldFormSubject) return elementorPeer(copy, original, mailbox);
  if (original.subject === "New EXAMPLE website inquiry" || /^example "/i.test(original.subject))
    return plainFormPeer(copy,original,mailbox);
  const header = copy.text.trim().match(/^---- Forwarded Message ----\r?\nFrom\s*EXAMPLE<inquiry@send\.primary\.example\.invalid>\s*Date\s*\d{1,2}\/\d{1,2}\/\d{4} \d{1,2}:\d{2}\s*To\s*<([^<>]+)>\s*Subject\s*([^\r\n]+)\r?\n([\s\S]+)$/i);
  if (!header || emailAddress(header[1]) !== mailbox || header[2].trim() !== original.subject ||
    compact(header[3]).replace(/^Newinquiry/, "NEWINQUIRY") !== compact(original.text)) return null;
  let address: string | undefined;
  if (original.subject === "New EXAMPLE CN website inquiry") {
    const data = original.text.trim();
    const id = data.match(/^Lead: ([\da-f-]+)\r?\nSite: https:\/\/global\.example\.invalid\/?\r?\n/i)?.[1];
    const emails = [...data.matchAll(/^email:\s*([^\s<>]+)[ \t]*\r?$/gim)];
    if (!id || !uuid.test(id) || emails.length !== 1 || !/^message:[ \t]*\S/im.test(data) ||
        (data.match(/^Lead:/gim) ?? []).length !== 1 || data.search(/^message:/im) < emails[0].index!) return null;
    address = emails[0][1];
  } else {
    const source = websiteNotificationFields(original.html);
    const tables = [...copy.html.matchAll(/<h1>New inquiry<\/h1>\s*<table[^>]*><tbody>([\s\S]*?)<\/tbody><\/table>/gi)];
    if (!source || tables.length !== 1 || (copy.html.match(/<h1>New inquiry<\/h1>/gi) ?? []).length !== 1) return null;
    const rows = tables[0][1];
    const mirror = websiteNotificationFields("<h1>New inquiry</h1><table>" + rows + "</table>");
    if (!mirror || mirror.size !== source.size || (rows.match(/<tr\b/gi) ?? []).length !== mirror.size ||
        [...source].some(([key, value]) => !mirror.has(key) || compact(mirror.get(key)!) !== compact(value))) return null;
    const leadId = source.get("Lead ID")!;
    address = source.get("Email")!;
    if (!compact(original.text).startsWith("NEWINQUIRYLeadID" + leadId) ||
        !compact(original.text).includes("Email" + address) || mirror.get("Email") !== address ||
        mirror.get("Lead ID") !== leadId) return null;
  }
  const peer = emailAddress(address);
  return externalPeer(peer, reviewChannels([], [])) && peer !== "inquiry@send.primary.example.invalid" ? peer : null;
}
