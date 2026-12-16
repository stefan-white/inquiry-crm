import { emailAddress, externalPeer, publicMailboxes, reviewChannels } from "./identity";

export type HandoffMail = {
  id: bigint; kind: string; sender: string; subject: string; text: string;
  at: Date; recipients: unknown; mid: string;
};
type Address = { address?: unknown };
type Envelope = { to?: Address[]; cc?: Address[]; bcc?: Address[]; bccCount?: number; inReplyTo?: string };

function envelope(mail: HandoffMail) {
  const h = mail.recipients as Envelope | null;
  if (!h || !Array.isArray(h.to) || h.to.length !== 1 || !Array.isArray(h.cc) || h.cc.length > 1 ||
      (h.bcc !== undefined && (!Array.isArray(h.bcc) || h.bcc.length)) ||
      (h.bccCount !== undefined && h.bccCount !== 0)) return null;
  const addresses = [...h.to,...h.cc].map(a=>typeof a?.address==="string" ? emailAddress(a.address) : "");
  if (addresses.some(a=>!a)) return null;
  return {to:addresses[0],cc:addresses[1] || "",parent:h.inReplyTo};
}

// NetEase sometimes renders an address and its identical mailto link twice.
// Do not strip distinct links, prices, punctuation, signatures or nested text.
const full = (text:string) => text.replace(/([^\s<>@]{1,80}@[^\s<>@]{1,120})[ \t]*<mailto:\1>/gi,"$1")
  .replace(/\s+/g," ").trim();
const subject = (s:string) => s.trim().replace(/\s+/g," ");
const reply = /^(?:re|回复)\s*[:：]\s*/i;
const forward = /^(?:fw|fwd|转发)\s*[:：]\s*/i;
const reminder = /^(?:(?:friendly|gentle)\s+)?reminder\s*[-:：]\s*/i;
const questionnaire = /\bself[- ]assessment questionnaire\b/i;
const minute = (date:Date) => Math.floor(+date/60000);

function quotes(child:HandoffMail, parent:HandoffMail, kind:"Forwarded"|"Replied") {
  const marker = `---- ${kind} Message ----`;
  const [before,tail,...extra] = child.text.split(marker);
  if (!tail || extra.length || (kind==="Replied" ? !before.trim() : !!before.trim())) return false;
  const match = tail.trim().match(/^From [^@<>\r\n]{0,120}<([^<>@\s]+@[^<>\s]+)> Date (\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{1,2}):(\d{2}) To [^@<>\r\n]{0,120}<([^<>@\s]+@[^<>\s]+)>(?: Cc [^@<>\r\n]{0,120}<([^<>@\s]+@[^<>\s]+)>)? Subject ([^\r\n]+)\r?\n([\s\S]+)$/i);
  const headers = envelope(parent);
  const childHeaders = envelope(child);
  if (!match || !headers || !childHeaders || (childHeaders.parent && childHeaders.parent!==parent.mid) ||
      emailAddress(match[1])!==emailAddress(parent.sender) || emailAddress(match[7])!==headers.to ||
      emailAddress(match[8] || "")!==headers.cc || subject(match[9])!==subject(parent.subject)) return false;
  const local = new Date(+parent.at + 8*3600000);
  if ([local.getUTCMonth()+1,local.getUTCDate(),local.getUTCFullYear(),local.getUTCHours(),local.getUTCMinutes()]
    .some((v,i)=>v!==Number(match[i+2]))) return false;
  return full(parent.text)===full(match[10]);
}

export function internalHandoff(original:HandoffMail, mailbox:string, peer:string, messages:HandoffMail[]) {
  const channels=reviewChannels([],[]);
  const sender=emailAddress(original.sender);
  const box=emailAddress(mailbox);
  const title=subject(original.subject);
  if (!publicMailboxes().has(box) || !externalPeer(sender,channels) || sender!==emailAddress(peer) ||
      original.kind!=="inbox" || envelope(original)?.to!==box || !original.mid || !title ||
      full(original.text).length<100 || reply.test(title) || forward.test(title)) return null;
  const other=messages.filter(x=>x.id!==original.id);
  if (other.some(x=>x.kind==="inbox" && emailAddress(x.sender)===sender &&
      minute(x.at)===minute(original.at) && subject(x.subject)===title)) return null;
  const forwards=other.filter(x=>x.kind==="sent" && x.at>=original.at && emailAddress(x.sender)===box &&
    subject(x.subject.replace(forward,""))===title && forward.test(x.subject) && quotes(x,original,"Forwarded"));
  if (forwards.length!==1) return null;
  const sent=forwards[0];
  const to=envelope(sent);
  if (!to || to.cc || !channels.internal(to.to) || to.to===box || !sent.mid || sent.mid===original.mid) return null;
  const responses=other.filter(x=>x.kind==="inbox" && x.at>=sent.at && x.mid && x.mid!==sent.mid && x.mid!==original.mid &&
    emailAddress(x.sender)===to.to && envelope(x)?.to===box && !envelope(x)?.cc && reply.test(x.subject) &&
    subject(x.subject.replace(reply,""))===title && quotes(x,sent,"Replied"));
  if (responses.length!==1) return null;
  const response=responses[0];
  const request=title.replace(reminder,"");
  const earlier=reminder.test(title) && request && questionnaire.test(original.text.split(/---- (?:Forwarded|Replied) Message ----/)[0])
    ? other.filter(x=>x.kind==="inbox" && x.at<original.at && x.mid && x.mid!==original.mid && emailAddress(x.sender)===sender &&
      envelope(x)?.to===box && subject(x.subject)===request && questionnaire.test(x.text)) : [];
  const authored=response.text.split("---- Replied Message ----")[0];
  return { sent, response, to:to.to, prior:earlier.length===1 ? earlier[0] : null,
    twoDays:/\b(?:we|and) will (?:revert to you|reply|respond) within (?:the next )?(?:two|2) days\b/i.test(full(authored)) };
}
