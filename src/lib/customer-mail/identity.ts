import type { Finding, Original, Proof, ReviewBox, ReviewRow, SourceRef } from "./types";
import { compile, convert } from "html-to-text";
import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { isIP } from "node:net";
import { join } from "node:path";
import { z } from "zod";

// Old contact forms were delivered by external relays. Only accept their specific envelopes/layouts.
export const legacyFormSenders = ["relay-one@forms.example.invalid", "relay-two@forms.example.invalid"];
export const legacyMailRelay = (sender: string) => legacyFormSenders.includes(sender);

export function legacyMailBuyer(from: string, subject: string, body: string) {
  const f = from.toLowerCase(),
    email = /^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/;
  if (f === "relay-one@forms.example.invalid") {
    const name = /^(?:example|sample portal)\s*["“]([^"”]+)["”]$/i.exec(subject.trim())?.[1]?.trim();
    const header = /^发件人[：:]([^\r\n]+)/m.exec(body)?.[1]?.trim();
    const message = body
      .replace(/\r/g, "")
      .split(/^消息正文[：:]/m)[1]
      ?.split(/\n\s*--\s*\n/)[0]
      .trim();
    if (name && header && header.length <= 320 && header.toLowerCase().startsWith(name.toLowerCase()) && message) {
      // Some forms put a full name immediately before the address but only a given
      // name in the subject. Recover that boundary when the local part repeats it.
      const local = header.split("@")[0];
      const letters = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");
      const boundary = [...local].findIndex((_, i) => i >= name.length && letters(local.slice(0, i)).length >= 3 &&
        letters(local.slice(0, i)) === letters(local.slice(i)) && /^[a-z\d]/i.test(local.slice(i)));
      let start = boundary >= 0 ? boundary : name.length;
      if (boundary < 0 && /^[a-z]{3,30}$/i.test(name)) {
        const repeated = local.toLowerCase().indexOf(name.toLowerCase() + ".", name.length);
        if (repeated > name.length && /^[a-z]{2,30}$/i.test(local.slice(name.length, repeated))) start = repeated;
      }
      const peer = header.slice(start).trim().toLowerCase();
      if (email.test(peer)) return { peer, body: message + "\nName: " + name };
    }
  }
  const fields =
    f === "relay-two@forms.example.invalid" && /^para\d+\s*-.*feedback/i.test(subject)
      ? /E-mail:\s*([^\s<>:]+?)\s*Messages?:\s*([\s\S]*?)(?:Feedback Product:|IP:|Add Time:|$)/i.exec(body)
      : f === "relay-one@forms.example.invalid" && /entry|new message from/i.test(subject)
        ? (/邮箱\s*[:：]?\s*([^\s\[<>]+)[\s\S]*?内容\s*[:：]?\s*([\s\S]+)/.exec(body) ??
          /^Email:\s*([^\s<>]+)[\s\S]{0,600}?^Message:\s*([\s\S]+)/im.exec(body))
        : null;
  if (!fields || !email.test(fields[1])) return null;
  return { peer: fields[1].toLowerCase(), body: fields[2] };
}

export type EvidenceKind =
  "到账 / 信用证" | "发运 / 单据" | "存量设备售后" | "验收 / 质量" | "明确丢单" | "客户追问" | "往来记录";

export const secret =
  /password|passwd|passcode|验证码|校验码|动态码|授权码|密码|密钥|令牌|口令|verification code|one.time (?:pin|code)|(?:access|auth|refresh|id)[ _-]?token|api[ _-]?key|\b(?:token|cookie|bearer|jwt|otp|secret)\b|private key|:\/\/[^/\s]+:[^/\s]+@/i;

export function displayText(input: string, limit = 96) {
  if (secret.test(input)) return "〔敏感信息已隐藏〕";
  return input
    .replace(/<[^>]+>/g, " ")
    .replace(
      /(?:https?:\/\/|www\.)\S+|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b|\b[A-Za-z0-9_+/=-]{20,}\b|\d[\d -]{7,}\d/gi,
      "〔略〕",
    )
    .replace(/[\u0000-\u001f\u007f\s]+/g, " ")
    .trim()
    .slice(0, limit);
}

export function emailAddress(input: string) {
  const s = input.trim().toLowerCase();
  return /^[^\s<>@,;]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(s) && s.length <= 254 ? s : "";
}

// Match providers exactly: e.g. proton.com.pk belongs to a business.
const shared = new Set(
  "freemail.example.invalid gmail.com googlemail.com hotmail.com hotmail.co.uk hotmail.fr outlook.com outlook.fr outlook.de live.com live.cn msn.com yahoo.com yahoo.fr yahoo.co.uk yahoo.co.in yahoo.co.jp yahoo.com.cn yahoo.com.hk yahoo.com.tw yahoo.com.au yahoo.com.br ymail.com icloud.com me.com mac.com aol.com proton.me pm.me protonmail.com protonmail.ch gmx.com gmx.de mail.com techie.com yandex.ru yandex.com zoho.com fastmail.com mailinator.com qq.com foxmail.com 163.com 126.com yeah.net sina.com sohu.com rediffmail.com aliyun.com naver.com daum.net hanmail.net list.ru inbox.ru bk.ru mail.ru".split(
    " ",
  ),
);

export function businessDomain(email: string) {
  const domain = email.trim().toLowerCase().split("@")[1];
  return domain && !shared.has(domain) ? domain : null;
}

const internalMail = (s: string) =>
  (process.env.MAIL_REVIEW_OWN_DOMAINS ?? "").toLowerCase().split(/[,;\s]+/).some(domain =>
    domain && (s.toLowerCase().endsWith("@" + domain) || s.toLowerCase().split("@")[1]?.endsWith("." + domain))) ||
  /@(?:[\w-]+\.)*(?:staff\.example\.invalid|legacy\.example\.invalid|factory\.example\.invalid|primary\.example\.invalid|global\.example\.invalid|equipment\.example\.invalid)$/i.test(s);

const automated =
  /^(?:no[-_.]?reply|do[-_.]?not[-_.]?reply|mailer-daemon|postmaster|notifications?|bounce[s+.-]*|auto[-.]?reply)[+@.-]|@(?:[\w-]+\.)*(?:alibaba\.com|made-in-china\.com|trip\.com|qiye\.163\.com|facebookmail\.com|linkedin\.com|instagram\.com|accountprotection\.microsoft\.com)$/i;

export const automaticPeer = (s: string) => automated.test(s);

export const forwarded = /^(?:(?:re|aw|答复|回复)\s*[:：]\s*)*(?:fw|fwd|转发|轉寄)\s*[:：]/i;

export const quote =
  /(?:^|\n)\s*(?:>|[-_]{3,}\s*(?:原(?:始)?邮件|转发的原邮件|转发邮件|original|forwarded)|[-_]{8,}\s*(?:\n|$)|begin forwarded message|original(?: message)?\s*[:：]|发[件信]人\s*[:：]|寄件者\s*[:：]|From:\s|On [^\n]{2,360}wrote\s*:|.{0,200}(?:于.{2,100})?写道\s*[:：])/im;

const signoff =
  /(?:^|\n)\s*(?:--\s*(?:\n|$)|(?:best|kind|warm) (?:regards|wishes)|regards\b|yours (?:sincerely|faithfully)|thanks (?:&|and) regards|此致|顺颂)/im;

const footer =
  /(?:^|\n)\s*(?:disclaimer\s*:|confidentiality notice|this (?:message|email|e-mail) (?:and|is|may)|本邮件及其附件)/im;

export function originalParts(text: string, html = "") {
  const plain = text.trim()
    ? text
    : convert(html, {
        wordwrap: false,
        selectors: [
          { selector: "blockquote", format: "skip" },
          { selector: "a", options: { ignoreHref: true } },
          { selector: "img", format: "skip" },
        ],
      });
  const original = plain.replace(/\r\n?/g, "\n").split(quote, 1)[0].split(footer, 1)[0].trim();
  const cut = original.search(signoff);
  return {
    original,
    content: cut < 0 ? original : original.slice(0, cut),
    signature: cut < 0 ? "" : original.slice(cut),
  };
}

const legalEnd =
  /(?:\b(?:limited|ltd|inc|corp(?:oration)?|gmbh|plc|llc|berhad|sdn\.? bhd|s\.?p\.?a|kft|zrt|b\.?v|co\.?,?\s*ltd|pvt\.?\s*ltd|joint stock company)\.?|(?:有限公司|股份公司|株式会社))$/i;

export function companyValue(raw?: string | null) {
  if (!raw) return null;
  const s = raw
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[|,，\s-]+|[|,，\s-]+$/g, "");
  if (
    s.length < 2 ||
    s.length > 96 ||
    secret.test(s) ||
    /@|https?:|www\.|[<>{}=]|\d{7,}|待核实|未知|未提供|^[-./\s\d]+$|^\S+\.(?:com|net|org|cn)$|\b(?:clerk|manager|engineer|director) (?:at|of)\b|^(?:unknown|none|null|n\/a|company|personal|na|individual|test)$/i.test(
      s,
    )
  )
    return null;
  return s;
}

// Outlook localizes the envelope of the older message independently of the sender's language.
export function beforeIdentityQuote(text: string) {
  return text
    .replace(/\r\n?/g, "\n")
    .split(
      /(?:^|\n)[ \t]*(?:(?:De|Von|Van|Da|От|Expéditeur|寄件人)\s*[:：]|(?:Le|Am|Op) [^\n]{3,250}(?:a écrit|schrieb|schreef)\s*[:：]|_{6,}|-{3,}\s*(?:mensaje original|message d.origine|ursprüngliche nachricht))/im,
      1,
    )[0];
}

export function signatureCompany(original: string, signature: string, sender: string) {
  const authored = beforeIdentityQuote(original);
  if (authored !== original) {
    original = authored;
    signature = originalParts(authored).signature;
  }
  const self =
    original.match(
      /(?:^|[\n，。])\s*(?:我们是|我司(?:是|为)|我是|我来自)([\p{Script=Han}A-Za-z（）()·]{3,52}(?:有限公司|股份公司))/mu,
    ) ||
    original.match(
      /\b(?:I (?:am from|work (?:for|at))|we are from)\s+([^\n@;:]{3,68}?\b(?:Ltd|Limited|Corporation|GmbH|LLC|Inc))\b/i,
    );
  if (self) return companyValue(self[1]);
  const declared = original.match(
    /^(?:company(?: name)?|organisation|organization|公司名称|公司全称)\s*[:：][ \t]*([^\n]{3,96})$/im,
  );
  if (declared) return companyValue(declared[1]);
  const tail = original
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(-12);
  const selfAddress = sender ? tail.findIndex((s) => s.toLowerCase().includes(sender)) : -1;
  const signedLines = signature
    ? signature.split("\n").slice(1, 12)
    : selfAddress >= 0
      ? tail.slice(Math.max(0, selfAddress - 4), selfAddress + 3)
      : [];
  const names = new Set(
    signedLines
      .map((s) => s.trim())
      .filter((s) => legalEnd.test(s) && !/^(?:dear|for |from |on behalf of)|https?:|@|[:：|{}]/i.test(s))
      .map(companyValue)
      .filter((s): s is string => !!s),
  );
  return names.size === 1 ? [...names][0] : null;
}

export const companyKey = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .trim()
    .replace(/[\s.,，。]+/g, "");

function roles(value: string | undefined, defaults: string[]) {
  const addresses = value === undefined ? defaults : value.split(/[,;\s]+/).filter(Boolean);
  if (addresses.some((v) => !emailAddress(v))) throw Error("审查邮箱配置含无效地址");
  return new Set(addresses.map(emailAddress));
}

export function publicMailboxes() {
  return roles(process.env.MAIL_REVIEW_PUBLIC_BOXES, ["info@staff.example.invalid", "info@primary.example.invalid"]);
}

// Staffing is independent of the mailbox bindings and role stamp of a published archive.
// Historical channels stay readable. An active list can never override a historical entry.
export function salesChannelPolicy(candidates: Iterable<string>, held?: string) {
  const historical = roles(process.env.MAIL_REVIEW_HISTORICAL_SALES_BOXES, []);
  if (process.env.MAIL_REVIEW_HISTORICAL_SALES_BOXES === undefined) historical.add("former@staff.example.invalid");
  if (held) historical.add(emailAddress(held));
  const active = roles(process.env.MAIL_REVIEW_ACTIVE_SALES_BOXES, [...candidates]);
  for (const email of historical) active.delete(email);
  return { active, historical };
}

export type ReviewUser = { id: string; email: string; role: string };

export function canReceiveSalesHandoff(email: string) {
  const address = emailAddress(email);
  return !!address && !publicMailboxes().has(address) && salesChannelPolicy([address]).active.has(address);
}

export function canAssignCustomer(email: string) {
  return !salesChannelPolicy([]).historical.has(email.trim().toLowerCase());
}

export function reviewChannels(boxes: ReviewBox[], users: ReviewUser[]) {
  const publicBoxes = publicMailboxes();
  const lanes = roles(process.env.MAIL_REVIEW_SALES_BOXES, ["repone@staff.example.invalid", "reptwo@staff.example.invalid", "former@staff.example.invalid"]);
  const owners = new Map<string, string>();
  for (const u of users) {
    if (u.role !== "sales") continue;
    const email = emailAddress(u.email);
    if (!email || publicBoxes.has(email)) continue;
    // Only the salesperson's own binding establishes their user identity.
    if (boxes.some((b) => b.uid === u.id && b.email === email)) {
      owners.set(email, u.id);
      if (process.env.MAIL_REVIEW_SALES_BOXES === undefined) lanes.add(email);
    }
  }
  if ([...publicBoxes].some((e) => lanes.has(e))) throw Error("公共询盘箱和业务员通道重复");
  const internal = new Set([...publicBoxes, ...lanes, ...boxes.map((b) => b.email)]);
  return {
    publicBoxes,
    lanes,
    owners,
    internal: (email: string) => internal.has(email) || internalMail(email),
  };
}

export type Channels = ReturnType<typeof reviewChannels>;

function roleStamp(c: Channels) {
  return JSON.stringify([[...c.publicBoxes].sort(), [...c.lanes].sort().map((e) => [e, c.owners.get(e) ?? null])]);
}

export function bindingStamp(boxes: ReviewBox[], channels: Channels) {
  const policy = salesChannelPolicy(channels.lanes);
  return createHash("sha256")
    .update(
      JSON.stringify([
        "attribution-v3",
        boxes,
        roleStamp(channels),
        [...policy.active].sort(),
        [...policy.historical].sort(),
        process.env.MAIL_REVIEW_OWN_DOMAINS ?? "",
        process.env.MAIL_REVIEW_OWN_COMPANY_ALIASES ?? "",
      ]),
    )
    .digest("hex");
}

const decoded = (v: unknown) => (typeof v === "string" && /^[{[]/.test(v.trim()) ? JSON.parse(v) : v);

function addresses(v: unknown): string[] {
  const list = decoded(v);
  return Array.isArray(list)
    ? list.map((p) => emailAddress(typeof p === "string" ? p : String(p?.address ?? ""))).filter(Boolean)
    : [];
}

export function envelope(m: Original, source: SourceRef["source"]) {
  const r = decoded(m.to);
  return source === "archive"
    ? {
        to: addresses(r?.to),
        cc: addresses(r?.cc),
        bcc: addresses(r?.bcc),
        parent: typeof r?.inReplyTo === "string" ? r.inReplyTo.trim() : "",
      }
    : { to: addresses(r), cc: addresses(m.cc), bcc: [] as string[], parent: "" };
}

const fieldHtmlToText = compile({ wordwrap: false, preserveNewlines: true });
const mailHtmlToText = compile({
  wordwrap: false,
  selectors: [
    { selector: "blockquote", format: "block" },
    { selector: "a", options: { ignoreHref: false } },
    { selector: "img", format: "skip" },
  ],
});

export function websiteNotificationFields(html: string) {
  const table = /^<h1>New inquiry<\/h1>\s*<table>([\s\S]*?)<\/table>$/i.exec(html.trim())?.[1];
  if (!table) return null;
  const fields = new Map<string, string>();
  for (const row of table.matchAll(/<tr>\s*<th(?:\s+align="left")?>([\w ]+)<\/th>\s*<td>([\s\S]*?)<\/td>\s*<\/tr>/gi)) {
    if (fields.has(row[1]) || /<(?!br\s*\/?\s*>)/i.test(row[2])) return null;
    const value = fieldHtmlToText(row[2]).trim();
    if (row[1] !== "Message" && /[\r\n]/.test(value)) return null;
    fields.set(row[1], value);
  }
  if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(fields.get("Lead ID") ?? "") ||
    !emailAddress(fields.get("Email") ?? "") || !fields.get("Message")) return null;
  return fields;
}

export function plainMail(m: Original) {
  // The site's multipart text alternative collapses every label and value. Decode only
  // the exact notification template, before the ordinary text/HTML fallback.
  if (emailAddress(m.sender) === "inquiry@send.primary.example.invalid" && /^New EXAMPLE inquiry from \S/i.test(m.subject ?? "") && m.html) {
    const fields = websiteNotificationFields(m.html);
    if (!fields) return "";
    return ["Website inquiry", ...["Name", "Email", "Company", "Country", "Message"]
      .filter(k => fields.get(k)).map(k => k + ": " + fields.get(k))].join("\n");
  }
  if (m.text?.trim()) return m.text.replace(/\r\n?/g, "\n");
  return m.html
    ? mailHtmlToText(m.html).replace(/\r\n?/g, "\n")
    : "";
}

export const externalPeer = (s: string, c: Channels) => !!emailAddress(s) && !c.internal(s) && !automaticPeer(s);

const emailPattern = /[\w.!#$%&'*+/=?^`{|}~-]+@[a-z\d.-]+\.[a-z]{2,}/gi;

const formSubject =
  /new message from|website (?:inquiry|enquiry)|form submission|contact form|elementor|wordpress|网站|表单|留言|收到.{0,8}询盘/i;

export function formBuyer(sender: string, subject: string, body: string, c: Channels) {
  const confirmed = (peer: string, message: string) => {
    const fields = body
      .split(/\n\s*(?:---(?:-|\n)|page url:|user agent:)/i, 1)[0]
      .split("\n")
      .filter((line) =>
        /^\s*(?:company(?: name)?|organization|contact(?: name)?|name|country(?:\s*\/\s*region)?|equipment|product|公司名称|联系人|国家(?:地区)?|询价设备)\s*[:：]\s*[^\n]{2,100}$/i.test(
          line,
        ),
      );
    return { peer, body: [message, ...fields.filter((line) => !message.includes(line))].join("\n") };
  };
  const legacy = legacyMailBuyer(sender, subject, body);
  if (legacy) return externalPeer(legacy.peer, c) ? confirmed(legacy.peer, legacy.body) : null;
  if (legacyMailRelay(sender) && /^(?:example|sample portal)\s*["“]/i.test(subject) && /^发件人[：:]/.test(body.trimStart())) {
    const head = body.match(/^发件人[：:]([^\n]+)/m)?.[1] || "";
    const addresses = [...new Set((head.match(emailPattern) ?? []).map(emailAddress))];
    const message = body.match(/^消息正文[：:]\s*([\s\S]*?)(?:\n\s*--\s*\n|(?![\s\S]))/m)?.[1].trim();
    if (addresses.length === 1 && externalPeer(addresses[0], c) && message) return confirmed(addresses[0], message);
  }
  if (
    !(c.internal(sender) || automaticPeer(sender) || legacyMailRelay(sender)) ||
    !formSubject.test(subject + " " + body.slice(0, 180))
  )
    return null;
  const peers = new Set(
    Array.from(
      body.matchAll(/^\s*(?:your e-?mail|e-?mail(?: address)?|客户邮箱|邮箱)\s*[:：]\s*([^\s<>,;]+)/gim),
      (m) => emailAddress(m[1]),
    ),
  );
  const message = body.match(
    /^\s*(?:your message|message(?: content)?|询盘内容|留言内容|消息正文|内容)\s*[:：]\s*([\s\S]*?)(?=\n\s*(?:---|date:|time:|page url:|user agent:|remote ip:)|(?![\s\S]))/im,
  );
  const peer = [...peers][0];
  return peers.size === 1 && externalPeer(peer, c) && message?.[1].trim() ? confirmed(peer, message[1].trim()) : null;
}

// A From field in the forwarded header identifies the author. Other header addresses, footer
// signatures and unrelated addresses in a forwarding note cannot identify the customer.
export function forwardOrigin(body: string, subject: string, c: Channels, preserveNestedQuotes = false) {
  // For attribution keep quotes deeper than the original From header. A quoted
  // subscriber, customer or colleague may have an entirely different signature.
  const headerPrefix = preserveNestedQuotes && body.match(/^[ \t]*((?:>[ \t]*)*)(?:From|发件人|寄件者)\s*[:：]/im)?.[1];
  const depth = headerPrefix ? (headerPrefix.match(/>/g) ?? []).length : 0;
  const text = preserveNestedQuotes
    ? depth
      ? body.replace(new RegExp("^[ \\t]*(?:>[ \\t]*){1," + depth + "}", "gm"), "")
      : body
    : body.replace(/^\s*>[> ]*/gm, "");
  const plain = text.replace(/\[(?:mailto:)([^\]]+)\]/gi, "<$1>");
  // Some clients flatten From, Date, To and Subject onto one line with no colons.
  const marked = forwarded.test(subject) || quote.test(plain);
  // Webmail can concatenate "From" and the name, or drop the label entirely. Only recover
  // the first sender slot directly after a forwarded separator with Date and To following it.
  const structured = plain.replace(
    /((?:^|\n)[ \t]*[-_]{3,}\s*(?:forwarded message|original message|转发的原邮件|原始邮件)[^\n]*\n\s*)(?!To\s*[:：]|Cc\s*[:：]|收件人)([^\n<>]{0,140}<[^<>\s]+@[^<>\s]+>)(?=\s*(?:Date|Sent|发送时间|发送日期|日期)[^\n]{1,110}(?:To|收件人))/gi,
    (_, marker: string, from: string) => marker + "From: " + from.replace(/^(?:From|发件人)[:：]?\s*/i, ""),
  );
  const header =
    /(?:^|\n|[-_]{3,}\s*|Original:\s*)[ \t]*(?:From\b|发件人|寄件者|发信人)[ \t]*([:：]?)[ \t]*([^\n]{1,1600})/gim;
  const headers = [...structured.matchAll(header)];
  for (const h of headers) {
    if (!h[1] && !marked) continue;
    const field = h[2].split(
      /[>》]\s*(?=To|Cc|Sent|Date|Subject|收件人|主[题旨]|发送(?:时间|日期)|日期)|\s+(?=(?:To|Cc|Sent|Date|Subject|收件人|主[题旨]|发送时间)\s*[:：])/i,
    )[0];
    const peers = [...new Set((field.match(emailPattern) ?? []).map(emailAddress).filter(Boolean))];
    if (peers.length !== 1) return null;
    const sender = peers[0];
    const tail = structured.slice(h.index! + h[0].length).trimStart();
    const embeddedSubject =
      h[2].match(/(?:Subject\b|主题|主旨)\s*[:：]?\s*(.+)$/i)?.[1] ||
      tail.match(/^(?:Subject|主题|主旨)\s*[:：]\s*([^\n]+)/im)?.[1] ||
      subject;
    const authored = tail.replace(
      /^(?:(?:Sent|Date|To|Cc|Bcc|Subject|发送时间|日期|时间|收件人|抄送|主[题旨])\s*[:：][^\n]*\n\s*)+/i,
      "",
    );
    if (!h[1] && !/(?:Date|To|Subject)\b|日期|收件人|主[题旨]/i.test(h[2] + "\n" + tail.slice(0, 350))) continue;
    const form = formBuyer(sender, embeddedSubject, tail, c);
    if (form) return { ...form, name: null, subject: embeddedSubject, form: true };
    if (externalPeer(sender, c) && !legacyMailRelay(sender)) {
      return {
        peer: sender,
        body: authored,
        name: contactValue(field.split(/<|\[/)[0]),
        subject: embeddedSubject,
        form: false,
      };
    }
    if (!c.internal(sender)) return null;
  }
  return null;
}

export function contactValue(value?: string | null) {
  const clean = value?.trim().replace(/^["']+|["']+$/g, "");
  return clean &&
    clean.length <= 64 &&
    /^[\p{L}][\p{L}\p{M} .'-]{1,63}$/u.test(clean) &&
    !/\b(?:team|support|sales|info|customer|manager|ltd|inc)\b/i.test(clean)
    ? clean
    : null;
}

const ownAliases = [
  "Example City Example Vehicle Equipment Co., Ltd.",
  "Example City Example Intelligent Equipment Co., Ltd.",
  "示例城示例汽车装备有限公司",
  "示例城示例智能装备股份有限公司",
  "示例智能",
  "Example Equipment",
  "Example",
];

const labelKey = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");

const domainOf = (email: string) => emailAddress(email).split("@")[1] ?? "";

export function ownerIdentity(boxes: ReviewBox[]) {
  const addresses = new Set(boxes.map((b) => emailAddress(b.email)));
  const domains = new Set([...addresses].map(businessDomain).filter((d): d is string => !!d));
  for (const d of (process.env.MAIL_REVIEW_OWN_DOMAINS ?? "")
    .toLowerCase()
    .split(/[,\s]+/)
    .filter(Boolean))
    domains.add(d);
  const aliases = (process.env.MAIL_REVIEW_OWN_COMPANY_ALIASES?.split("|") ?? ownAliases)
    .filter(Boolean)
    .map(labelKey);
  return {
    address: (s: string) => addresses.has(emailAddress(s)) || internalMail(s) || domains.has(domainOf(s)),
    company: (s?: string | null) => {
      const key = labelKey(s ?? "");
      return !!key && aliases.some((a) => a === key || (a.length >= 12 && key.includes(a)));
    },
  };
}

type Owner = ReturnType<typeof ownerIdentity>;

const webEntity = z
  .object({
    domain: z.string().max(253),
    name: z.string().trim().min(2).max(140),
    type: z.enum(["企业", "协会", "平台"]),
    aliases: z.array(z.string().trim().min(2).max(100)).min(1).max(8),
    url: z.string().url().max(400),
    title: z.string().min(2).max(160),
    excerpt: z.string().min(8).max(220),
    checkedAt: z.string().datetime(),
    basis: z.string().min(4).max(200),
  })
  .strict();

export type WebEntity = z.infer<typeof webEntity>;

// Only a manually reviewed, local, exact-domain page can be linked. Nothing in this module fetches
// web content, resolves remote hosts, follows redirects or treats mail URLs as evidence.
export function reviewedEntities(raw: unknown, now = Date.now()) {
  const result = new Map<string, WebEntity>(),
    duplicates = new Set<string>();
  const list = z
    .object({ version: z.literal(1), organizations: z.array(z.unknown()).max(32) })
    .strict()
    .safeParse(raw);
  if (!list.success) return result;
  for (const candidate of list.data.organizations) {
    const parsed = webEntity.safeParse(candidate);
    if (!parsed.success) continue;
    const e = parsed.data,
      url = new URL(e.url);
    if (
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(e.domain) ||
      /\.(?:local|internal|localhost|test|invalid|home|arpa|onion)$/.test(e.domain) ||
      isIP(e.domain) ||
      businessDomain("proof@" + e.domain) !== e.domain ||
      url.protocol !== "https:" ||
      url.hostname !== e.domain ||
      url.port ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      /[%\\]/.test(url.pathname) ||
      url.href !== e.url ||
      Date.parse(e.checkedAt) > now
    )
      continue;
    if (result.has(e.domain)) duplicates.add(e.domain);
    else result.set(e.domain, e);
  }
  for (const d of duplicates) result.delete(d);
  return result;
}

const quotedHTML =
  /<(?:blockquote\b|(?:div|section|hr)\b[^>]*(?:class|id)\s*=\s*["'][^"']*(?:gmail_quote|yahoo_quoted|moz-cite-prefix|divRplyFwdMsg|appendonsend|OutlookMessageHeader))/i;

export function attributedOriginal(
  m: Original,
  source: SourceRef["source"],
  box: ReviewBox,
  channels: Channels,
  own: Owner,
) {
  const sender = emailAddress(m.sender),
    subject = m.subject ?? "",
    raw = plainMail(m);
  let body = raw,
    author = sender,
    occurrence: "直接来信" | "转发原发件人" | "表单填报人" = "直接来信";
  const rec = envelope(m, source);
  if (legacyMailRelay(sender)) {
    const delivery = [...rec.to, ...rec.cc, ...rec.bcc];
    if (m.kind === "sent" || (!delivery.includes(box.email) && !(m.kind === "inbox" && !delivery.length))) return null;
    const form = formBuyer(sender, subject, raw, channels);
    if (!form) return null;
    author = form.peer;
    body = form.body;
    occurrence = "表单填报人";
  } else if (own.address(sender) || channels.internal(sender)) {
    if (m.kind === "sent" && sender !== box.email) return null;
    // A sent reply often quotes a customer. Only a deliberate relay can vouch for the
    // original From. The sender or a recipient must also match the archived mailbox.
    const isRelay =
      forwarded.test(subject) ||
      (!/^\s*(?:re|aw|回复)\s*[:：]/i.test(subject) &&
        /-{3,}\s*(?:forwarded message|original message|转发的原邮件|原始邮件)/i.test(raw));
    const delivered =
      sender === box.email ||
      [...rec.to, ...rec.cc, ...rec.bcc].includes(box.email) ||
      (m.kind === "inbox" && !rec.to.length && !rec.cc.length && !rec.bcc.length);
    if (!delivered) return null;
    const outer = originalParts(beforeIdentityQuote(raw)).original;
    const identityChannels = { ...channels, internal: (mail: string) => channels.internal(mail) || own.address(mail) };
    const embedded = isRelay ? forwardOrigin(raw, subject, identityChannels, true) : null;
    const form = !embedded && formBuyer(sender, subject, outer, identityChannels);
    if (embedded) {
      author = embedded.peer;
      body = embedded.body;
      occurrence = embedded.form ? "表单填报人" : "转发原发件人";
    } else if (form) {
      author = form.peer;
      body = form.body;
      occurrence = "表单填报人";
    } else return null;
  } else {
    if (m.kind === "sent" || own.address(sender) || !emailAddress(sender)) return null;
    const delivery = [...rec.to, ...rec.cc, ...rec.bcc];
    // A message retained in our inbox can still show the former company alias in To.
    // The alias can identify the buyer's own words. It cannot establish a handoff.
    const toCompanyAlias = m.kind === "inbox" && rec.to.some(e => own.address(e) && !channels.lanes.has(e) && !channels.publicBoxes.has(e));
    if (!delivery.includes(box.email) && !(m.kind === "inbox" && !delivery.length) && !toCompanyAlias) return null;
    if (m.html && quotedHTML.test(m.html)) {
      const prefix = m.html.split(quotedHTML, 1)[0];
      body = convert(prefix, {
        wordwrap: false,
        selectors: [
          { selector: "a", options: { ignoreHref: true } },
          { selector: "img", format: "skip" },
        ],
      });
    }
  }
  if (!emailAddress(author) || own.address(author) || channels.internal(author)) return null;
  const parts = originalParts(beforeIdentityQuote(body));
  // A company name from another domain's footer cannot identify this author.
  const signatureEmails = (parts.signature.match(/[\w.+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) ?? []).map(emailAddress);
  const foreignSignature = signatureEmails.some(
    (e) => e !== author && (!businessDomain(author) || businessDomain(e) !== businessDomain(author)),
  );
  const declared = signatureCompany(parts.content, "", author);
  const signed = foreignSignature ? null : signatureCompany(parts.original, parts.signature, author);
  const proposed = declared ?? signed;
  return {
    author,
    occurrence,
    mid: m.mid,
    at: m.at.toISOString(),
    text: parts.content,
    signature: foreignSignature ? "" : parts.signature,
    company: own.company(proposed) ? null : companyValue(proposed),
    foreignSignature,
    supplier: /\bwe (?:supply|manufacture|offer|can supply)\b|我司(?:供应|生产)|我们(?:供应|生产)/i.test(parts.content),
    intermediary:
      /\b(?:we (?:act as|are) (?:an? |the )?(?:procurement agent|buying agent|freight forwarder|intermediary)|on behalf of our (?:client|customer))\b|我司(?:是|作为).{0,6}(?:货运代理|采购代理)/i.test(
        parts.content,
      ),
    association: /\b(?:membership|member application|general assembly|annual contribution)\b|会员资格|会费/i.test(
      parts.content,
    ),
    purchasing:
      /(?:\b(?:please quote|we (?:need|want|wish) to (?:buy|purchase)|request for quotation)\b|请(?:提供)?报价|我司(?:需要)?采购)/i.test(
        parts.content,
      ) && !/\b(?:not|unless|do[n’']t)\b|不需|无需/i.test(parts.content),
  };
}

export type AuthorProof = NonNullable<ReturnType<typeof attributedOriginal>> & { proof: Proof };

function signatureMatches(s: string, e: WebEntity) {
  const clean = s.replace(/[\w.+-]+@[\w.-]+|(?:https?:\/\/|www\.)\S+/gi, "").toLowerCase();
  const words = " " + clean.replace(/[^\p{L}\p{N}]+/gu, " ").trim() + " ";
  return e.aliases.some((a) =>
    words.includes(
      " " +
        a
          .toLowerCase()
          .replace(/[^\p{L}\p{N}]+/gu, " ")
          .trim() +
        " ",
    ),
  );
}

export function resolveOrganization(
  row: ReviewRow,
  originals: AuthorProof[],
  entities: Map<string, WebEntity>,
  own: Owner,
  stored: string[],
  curated?: Finding,
) {
  const peers = row.peers.filter((p) => !!emailAddress(p)),
    mail = originals.filter((m) => peers.includes(m.author));
  const domains = new Set(peers.map(businessDomain));
  const internal = peers.length > 0 && peers.every(own.address);
  const domain = domains.size === 1 ? [...domains][0] : null;
  const candidate = domain ? entities.get(domain) : undefined;
  const official = candidate && !own.company(candidate.name) ? candidate : undefined;
  const sourceMail = mail.filter((m) => businessDomain(m.author) === domain);
  const marked =
    official &&
    sourceMail.find(
      (m) => signatureMatches(m.signature, official) || (!!m.company && signatureMatches(m.company, official)),
    );
  const independent = new Map(
    sourceMail
      .filter((m) => m.occurrence === "直接来信" && m.mid && !/^<?generated-/i.test(m.mid))
      .map((m) => [[m.author, m.mid].join("|"), m]),
  );
  const corroborating = marked ? [marked] : independent.size >= 2 ? [...independent.values()].slice(0, 2) : [];
  const web = official && corroborating.length ? official : null;
  const names = new Map<string, { name: string; proof: Proof; basis: string }>();
  for (const m of mail)
    if (m.company)
      names.set(companyKey(m.company), { name: m.company, proof: m.proof, basis: m.occurrence + "的机构自述或署名" });
  // A file label can also be a person's name. A matching unlabelled signature line alone
  // cannot establish an organization. Keep the registered value visible for reconciliation.
  const registered = [
    ...new Set(
      stored.flatMap((s) => {
        const n = companyValue(s);
        return n && !own.company(n) ? [n] : [];
      }),
    ),
  ];
  if (curated && mail.length && !own.company(curated.value))
    names.set(companyKey(curated.value), {
      name: curated.value,
      proof: curated.proofs[0],
      basis: "已复核通讯录及原件",
    });
  const oldOwn = own.company(row.fields.company?.value),
    storedOwn = stored.some((s) => own.company(s));
  const conflicts = storedOwn ? ["现有客户档案含我方公司名，归属有冲突"] : ([] as string[]);
  if (mail.some((m) => m.foreignSignature && m.company)) conflicts.push("单位自述与落款邮箱域名有出入");
  const accepted = [...names.values()];
  const equivalent = (value: string) =>
    !!official && [official.name, ...official.aliases].some((v) => companyKey(v) === companyKey(value));
  if (
    (accepted.length > 1 && !accepted.every((n) => equivalent(n.name))) ||
    (official && accepted.some((n) => !equivalent(n.name)))
  )
    conflicts.push("原件署名与其他机构依据不一致");
  const mixed =
    peers.length > 1 && (domains.size !== 1 || !domain || peers.some((p) => !mail.some((m) => m.author === p)));
  if (mixed && (accepted.length || official)) conflicts.push("同组联系人尚未逐一核实机构归属");
  const ambiguous = mixed || conflicts.some((c) => c.startsWith("原件")) || (row.files.length > 1 && !web);
  const name = internal || ambiguous ? null : (web?.name ?? accepted[0]?.name ?? null);
  if (
    name &&
    stored.some((s) => companyValue(s) && !own.company(s) && companyKey(s) !== companyKey(name) && !equivalent(s))
  )
    conflicts.push("档案登记名称与往来机构不同，需核对");
  const platformNotice = !peers.length && row.peers.some((p) => p.startsWith("order-"));
  const type = internal
    ? "我方内部"
    : platformNotice
      ? "平台"
      : name
        ? (web?.type ?? (/\bassociation\b|协会|商会/i.test(name) ? "协会" : "企业"))
        : "机构待核实";
  const buying = mail.some((m) => m.purchasing);
  const namedBuyer =
    name &&
    !conflicts.length &&
    mail.find((m) => {
      const buyer = m.text.match(/^(?:purchasing company|采购主体|采购方)[ \t]*[:：][ \t]*([^\n]{2,110})$/im)?.[1];
      return (
        buyer &&
        companyKey(buyer) === companyKey(name) &&
        /\bwe (?:are purchasing|wish to purchase|need to buy)\b|我(?:司|方)(?:需要|现正|正在)采购/i.test(m.text) &&
        !m.supplier
      );
    });
  const role = internal
    ? "内部往来"
    : namedBuyer
      ? "采购方来信"
      : type === "协会"
        ? mail.some((m) => m.association)
          ? "会务或会员往来"
          : "协会往来"
        : type === "平台"
          ? "平台往来"
          : mail.some((m) => m.intermediary)
            ? "中介或代理来信"
            : mail.some((m) => m.supplier) && !buying
              ? "供应方来信"
              : buying
                ? "来信有采购请求"
                : "业务身份待核实";
  const proofs = web ? corroborating.map((m) => m.proof) : accepted.map((n) => n.proof);
  if (namedBuyer && !proofs.includes(namedBuyer.proof)) proofs.push(namedBuyer.proof);
  const basis = web
    ? marked
      ? "同域官网与原件署名相符"
      : "同域官网及两封独立来信"
    : name
      ? (accepted[0]?.basis ?? "")
      : "";
  const missingReason = name
    ? ""
    : conflicts.length
      ? "各项身份依据仍需人工核对。"
      : internal
        ? "这是已绑定的我方通道。"
        : platformNotice
          ? "订单通知未列出可核实的买方机构。"
          : oldOwn
            ? "原公司名属于我方，尚缺对方机构依据。"
            : registered.length
              ? "档案有登记名称，尚缺能对应到原发件人的机构证据。"
              : peers.length && peers.every((p) => !businessDomain(p))
                ? "个人邮箱域名不能证明单位，尚缺对方署名或自述。"
                : "尚缺可归给发件人的单位署名、机构自述或同域官网佐证。";
  return {
    name,
    type,
    role,
    basis,
    web,
    proofs,
    oldOwn,
    storedOwn,
    conflicts,
    registered,
    missingReason,
    rejectedProofs: oldOwn ? (row.fields.company?.proofs ?? []) : [],
    buyer: namedBuyer ? "来信明确以本机构名义采购" : "采购主体待核实",
    personal: peers.length > 0 && peers.every((p) => !businessDomain(p)),
    companyVerified: !!name && type === "企业" && !conflicts.length,
  };
}

export type Organization = ReturnType<typeof resolveOrganization>;

const identityCacheFile = "reviewed-organization-sources.json";

export async function publicEvidence(folder: string) {
  const path = join(folder, identityCacheFile);
  try {
    const st = await lstat(path);
    if (!st.isFile() || st.size > 96000 || (st.mode & 0o077) !== 0) return new Map<string, WebEntity>();
    return reviewedEntities(JSON.parse(await readFile(path, "utf8")));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT" || e instanceof SyntaxError) return new Map<string, WebEntity>();
    throw e;
  }
}

export function channelName(email: string) {
  const labels = z.record(z.string(), z.string().trim().min(1).max(80))
    .parse(JSON.parse(process.env.MAIL_REVIEW_CHANNEL_LABELS || "{}"));
  if (Object.hasOwn(labels, email)) return labels[email];
  return (
    ({ "repone@staff.example.invalid": "SalesOne", "reptwo@staff.example.invalid": "SalesTwo", "former@staff.example.invalid": "FormerSales" } as Record<string, string>)[email] ??
    email
  );
}
