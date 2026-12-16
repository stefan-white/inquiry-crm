import { reviewedWhatsApp, mergeWhatsApp } from "./whatsapp";
import { combineRepeatedRequests, repeatedRequests } from "./repeated-requests";
import { prisma } from "@/lib/prisma";
import { getOwnedLeadWhere, type TeamUserContext } from "@/lib/team-permissions";
import { WEBSITE_SITES, buildWebsiteLeadNo } from "@/lib/website-lead-ingest";
import { legacyWebsiteSource } from "@/lib/website-leads";
import { beforeIdentityQuote, forwarded, emailAddress, displayText, legacyFormSenders, legacyMailRelay, originalParts,
  secret, websiteNotificationFields } from "./identity";
import { ownedMailScope, proofLink } from "./query";
import { currentInbox, inquiryReceiptDate, openReviewDatabase, operationsStore, select, setting, visibleEvidence } from "./store";
import { digest, groupBucket, intakeVersion } from "./classify";
import { sameRequestSubject, suppliesPurchaseDetails } from "./purchase-continuation";
import { leadReviewSeal, mailReviewSeal, readInquiryReviews, type InquiryReviews } from "./reviewed-inquiries";
import type { MailSource, Piece } from "./types";
import { aiCustomer, collapseAiRepeats, repeatWindow, requestFingerprint } from "./inquiry-repeats";
import { buyerQuoteForForward, isReplySubject, retainForwardOriginal, type ForwardOriginal } from "./operator-forwards";

import { dailyWindow, shanghaiDay } from "./inquiry-calendar";
import { channelOf, inquiryChannel, platformSources, type InquiryChannel } from "./inquiry-channel";
import { isPlatformPeer, senderPlatform, verifiedPlatformDecisions } from "./platform-mail";
import { platformEventsForDay } from "./platform-review";
import { readSalesInquiryCopies } from "./sales-inquiry-copies";
import { readCalendarInquiryAnchors, readFirstContactMailSupplements } from "./first-contact";
import { forwardCalendar, type ContactProgress } from "./forward-calendar";
export { dailyWindow, shanghaiDay } from "./inquiry-calendar";

export type Inquiry = {
  key: string;
  kind: "WhatsApp" | "网站表单" | "邮件询盘" | "转发线索";
  at: string;
  businessReceivedAt?: string;
  title: string;
  peer: string;
  need: string;
  source: string;
  mailbox?: string;
  campaignSource?: string;
  stage: string;
  href: string;
  mailHref?: string;
  whatsappHref?: string;
  // Server-side evidence for the manager's handoff board, including mail superseded by an earlier chat.
  whatsappHandoff?: { customerKey: string; customerHref: string; evidenceHref: string; historical: boolean; mail: Inquiry[] };
  originalSubject?: string;
  originalMessageId?: string;
  originalSender?: string;
  platformCopies?: {id:string;href:string}[];
  repeatOriginal?: {id:string;href:string};
  firstContactHref?: string;
  contactProgress?: ContactProgress;
  // Populated only for the operator's server-side handoff audit.
  forwardOriginals?: ForwardOriginal[];
  // Who decided this mail is an inquiry; website leads and WhatsApp leave it unset.
  decidedBy?: "rule" | "ai" | "manual";
  // Present for mail items so operations can confirm or reject the verdict.
  review?: { mkey: string; seal: string };
  nextStep?: string;
  aiCustomer?: string;
};

type MailCandidate = {
  src: MailSource;
  id: string;
  box: string;
  mkey: string;
  at: string;
  peer: string;
  data: string;
};
type MailItem = Inquiry & { siteKey?: string; externalId?: string; requestFingerprint?: string };
type Physical = {
  mid: string;
  id: string;
  box: string;
  sender: string;
  subject: string | null;
  kind: string;
  html: string | null;
  formMetadata: string | null;
  forwardText: string | null;
};
type MailScope = Awaited<ReturnType<typeof ownedMailScope>>;

function knownSite(page?: string) {
  if (!page || !URL.canParse(page)) return undefined;
  const url = new URL(page);
  if (!["http:", "https:"].includes(url.protocol)) return undefined;
  return WEBSITE_SITES.find(s => s === url.hostname.toLowerCase().replace(/^www\./, ""));
}

function formSource(site?: string) {
  return site ? "网站表单 · " + site : "网站表单（站点待核实）";
}

function legacyFormSite(footer: string | null) {
  if (!footer) return undefined;
  const text = footer.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  const page = text.match(/--\s*这封邮件来自\s*[（(](https?:\/\/[^\s)）]+)[)）]$/i)
    ?? text.match(/The source of the page\s*[:：]\s*(https?:\/\/[^\s]+)$/i);
  return knownSite(page?.[1]);
}

function notificationSite(original: Physical, ownedSenders: Set<string>) {
  const metadata = original.formMetadata;
  if (!metadata) return undefined;
  const sender = emailAddress(original.sender);
  const subject = original.subject || "";
  if (sender === "inquiry@send.primary.example.invalid" && /^New .+ website inquiry$/i.test(subject)) {
    // The relay writes these three lines before any visitor-supplied fields.
    const header = /^Lead: [0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\r?\nSite: (https?:\/\/[^\s]+)\r?\nPage: (\S+)/i.exec(metadata.trimStart());
    if (!header || !URL.canParse(header[2], header[1])) return undefined;
    const site = knownSite(header[1]);
    return knownSite(new URL(header[2], header[1]).href) === site ? site : undefined;
  }
  if (/^New message from /i.test(subject) && (ownedSenders.has(sender) || legacyMailRelay(sender))) {
    const footer = metadata.replace(/<br\s*\/?\s*>/gi, "\n").replace(/\r/g, "").trimEnd();
    const blocks = footer.split(/(?:^|\n)---[ \t]*\n+/);
    const page = /^Date:[^\n]+\nTime:[^\n]+\nPage URL:[ \t]*(https?:\/\/\S+)[ \t]*\nUser Agent:[\s\S]*?\nRemote IP:[^\n]+\nPowered by: Elementor$/i.exec(blocks.length > 1 ? blocks[blocks.length - 1] : "");
    if (page) return knownSite(page[1]);
  }
  return legacyMailRelay(sender) ? legacyFormSite(metadata) : undefined;
}

// Both domestic sites use the same subject. Require the sender's bound mailbox,
// the per-site Message-ID domain and the complete submission UUID.
function domesticReceipt(subject: string | null, mid: string, sender: string, owned: Set<string>) {
  const id = /^示例官网咨询｜([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.exec(subject || "")?.[1];
  const address = emailAddress(sender);
  return id && owned.has(address) && address.endsWith("@primary.example.invalid") && mid === `<${id}@primary.example.invalid>` ? id : undefined;
}

async function domesticOriginals(ids: string[], context: TeamUserContext, boxes: MailScope["own"]) {
  const result = new Map<string, { href: string; mid: string; subject: string; mailbox: string; sender: string }>();
  if (!ids.length || !boxes.length) return result;
  const owned = new Set(boxes.map(b => b.email.toLowerCase()));
  const sql = await openReviewDatabase();
  try {
    await sql.query("SET SESSION TRANSACTION READ ONLY");
    for (const src of ["inbox", "archive"] as const) {
      const archive = src === "archive";
      const missing = archive ? ids.filter(id => !result.has(id)) : ids;
      for (let i = 0; i < missing.length; i += 200) {
        const batch = missing.slice(i, i + 200).map(id => `<${id}@primary.example.invalid>`);
        const rows = await select<{ id: string; box: string; mid: string; subject: string; sender: string }>(sql,
          `SELECT CAST(m.id AS CHAR) id, CAST(b.id AS CHAR) box, m.message_id mid, m.subject,
             ${archive ? "m.sender" : "m.from_address"} sender
           FROM ${archive ? "mail_folder_messages" : "mail_messages"} m
           JOIN mail_accounts b ON b.id=m.account_id AND b.user_id=m.user_id AND b.deleted_at IS NULL
           WHERE m.user_id=? AND ${archive ? "m.connection_version=b.archive_generation AND m.kind IN ('inbox','archive')" : currentInbox}
           AND m.account_id IN (${boxes.map(() => "?").join(",")})
           AND m.message_id IN (${batch.map(() => "?").join(",")}) ORDER BY m.id`, [String(context.userId), ...boxes.map(b => b.id), ...batch]);
        for (const row of rows) {
          const id = domesticReceipt(row.subject, row.mid, row.sender, owned);
          const box = boxes.find(b => b.id === row.box);
          const href = proofLink({at: "", refs: [{source:src, id:row.id, box:row.box}]}, boxes);
          if (id && !result.has(id) && box && href) result.set(id, { href, mid:row.mid, subject:row.subject, mailbox:box.email, sender:row.sender });
        }
      }
    }
  } finally { await sql.end(); }
  return result;
}

function indexedRequests(
  scope: MailScope,
  window: ReturnType<typeof dailyWindow>,
  websitePeers: Set<string>,
  reviews: InquiryReviews,
  aiRequests: { mkey: string; peer: string; occurredAt: string }[],
  useReceiptDate: boolean,
) {
  const db = operationsStore(true);
  try {
    db?.exec("BEGIN");
    if (!db || setting(db, "ready") !== scope.stamp || setting(db, "projection") !== intakeVersion)
      return null;
    const boxes = scope.own.map((b) => b.id);
    const bindings = [...boxes];
    const rule = "json_extract(e.data,'$.buyerRequest') IS NOT NULL";
    const reviewed = "e.mkey IN (SELECT value FROM json_each(?))";
    const requests = reviews.includedKeys.length ? `(${rule} OR ${reviewed})` : rule;
    // Read sparse rule matches and reviewed originals by their respective indexes
    // for the date range. Earlier-copy lookups already have a message or peer index.
    const hasRuleIndex = reviews.includedKeys.length && db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type='index' AND name='inquiry_rule_candidates'",
    ).get();
    const calendarRequests = hasRuleIndex ? `e.rowid IN (
      SELECT rowid FROM evidence WHERE json_extract(data,'$.buyerRequest') IS NOT NULL
      UNION ALL SELECT rowid FROM evidence WHERE mkey IN (SELECT value FROM json_each(?)))` : requests;
    if (reviews.includedKeys.length) bindings.push(JSON.stringify(reviews.includedKeys));
    const from = `FROM evidence e JOIN sources s ON s.src=e.src AND s.id=e.id
      WHERE s.box IN (${boxes.map(() => "?").join(",")})
        AND e.kind IN ('public','in','context','forward') AND ${visibleEvidence} AND `;
    const time = useReceiptDate ? inquiryReceiptDate : "e.at";
    const columns = `SELECT e.src,CAST(e.id AS TEXT) id,s.box,e.mkey,${time} at,e.peer,e.data `;
    const base = columns + from + requests;
    const earliest = db.prepare(`SELECT MIN(${time}) firstAt ` + from + calendarRequests).get(...bindings)?.firstAt;
    const inRange = db
      .prepare(columns + from + calendarRequests + ` AND ${time}>=? AND ${time}<? ORDER BY at,e.mkey,e.src,e.id`)
      .all(...bindings, window.start.toISOString(), window.end.toISOString()) as unknown as MailCandidate[];
    const historyEnd = Math.min(+window.end, +window.start + repeatWindow);
    const aiKeys = new Set(aiRequests.map(request => request.mkey));
    const nearStart = useReceiptDate
      ? inRange.some(row => Date.parse(row.at) < historyEnd && aiKeys.has(row.mkey))
      : aiRequests.some(request => Date.parse(request.occurredAt) >= +window.start && Date.parse(request.occurredAt) < historyEnd);
    const historyPeers = new Set(nearStart ? aiRequests.map(request => request.peer) : []);
    // A delayed mailbox copy or form retry belongs to its first visible original, even outside this period.
    const formPeers = new Set(websitePeers);
    for (const row of inRange) {
      if ((JSON.parse(row.data) as Piece).author?.occurrence === "表单填报人") formPeers.add(row.peer);
    }
    const otherCopies = inRange.length
      ? (db
          .prepare(base + (useReceiptDate ? ` AND (${time}<? OR ${time}>=?)` : ` AND ${time}<?`) +
            " AND e.mkey IN (SELECT value FROM json_each(?))")
          .all(
            ...bindings,
            window.start.toISOString(),
            ...(useReceiptDate ? [window.end.toISOString()] : []),
            JSON.stringify([...new Set(inRange.map((r) => r.mkey))]),
          ) as unknown as MailCandidate[])
      : [];
    const earlierPeers = new Set([...formPeers, ...historyPeers]);
    const earlierRequests = earlierPeers.size
      ? (db
          .prepare(
            base +
              ` AND ${time}<? AND (json_extract(e.data,'$.author.occurrence')='表单填报人' OR e.peer IN (SELECT value FROM json_each(?)))
        AND (e.bucket,e.peer) IN (SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]') FROM json_each(?))`,
          )
          .all(
            ...bindings,
            window.start.toISOString(),
            JSON.stringify([...historyPeers]),
            JSON.stringify([...earlierPeers].map((peer) => [groupBucket(peer), peer])),
          ) as unknown as MailCandidate[])
      : [];
    return {
      rows: [...inRange, ...otherCopies, ...earlierRequests],
      historyPeers,
      firstAt: typeof earliest === "string" ? earliest : null,
    };
  } finally {
    db?.close();
  }
}

// Recheck ownership and binding against the original before showing any mail or using its form ID.
async function physicalSources(rows: (MailCandidate & { piece: Piece })[], userId: bigint, forHandoff: boolean) {
  const lookup = new Map<string, Physical>();
  if (!rows.length) return lookup;
  const sql = await openReviewDatabase();
  try {
    await sql.query("SET SESSION TRANSACTION READ ONLY");
    for (const src of ["inbox", "archive"] as const) {
      const sourceRows = rows.filter(r => r.src === src);
      const allIds = new Set(sourceRows.map(r => r.id));
      // A source can carry more than one evidence row. One form is enough to require its body.
      const formIds = new Set(sourceRows.filter(r =>
        r.piece.author?.occurrence === "表单填报人" && r.piece.signal?.kind !== "forward").map(r => r.id));
      const directIds = new Set((forHandoff ? sourceRows : []).filter(r =>
        r.piece.author?.occurrence === "直接来信" && !buyerQuoteForForward(r.piece.author.text)).map(r => r.id));
      const archived = src === "archive";
      const from = archived ? "m.sender" : "m.from_address";
      const body = archived ? "m.text" : "m.text_content", html = archived ? "m.html" : "m.html_content";
      for (const form of [false, true]) {
        const ids = form ? [...formIds] : [...allIds].filter(id => !formIds.has(id));
        const fragments = form ? `CASE WHEN ${from}='inquiry@send.primary.example.invalid' THEN LEFT(${html},28000) END html,
          CASE WHEN ${from}='inquiry@send.primary.example.invalid' AND m.subject LIKE 'New % website inquiry'
            THEN LEFT(${body},1024)
            WHEN ${from} IN (${legacyFormSenders.map(() => "?").join(",")}) OR m.subject LIKE 'New message from %'
            THEN RIGHT(COALESCE(NULLIF(${body},''),${html}),3000) END formMetadata` : "NULL html, NULL formMetadata";
        for (let i = 0; i < ids.length; i += 200) {
          const batch = ids.slice(i, i + 200);
          const quotes = form ? [] : batch.filter(id => directIds.has(id));
          const forwardText = quotes.length
            ? `CASE WHEN ${archived ? "m.kind='inbox' AND " : ""}m.id IN (${quotes.map(() => "?").join(",")})
                AND CHAR_LENGTH(${body}) BETWEEN 1 AND 12000 THEN ${body} END forwardText`
            : "NULL forwardText";
          const records = await select<Physical>(sql,
            `SELECT CAST(m.id AS CHAR) id, CAST(m.account_id AS CHAR) box, ${from} sender, m.subject, m.message_id mid,
              ${archived ? "m.kind" : "'inbox'"} kind, ${fragments}, ${forwardText}
             FROM ${archived ? "mail_folder_messages" : "mail_messages"} m JOIN mail_accounts b
               ON b.id=m.account_id AND b.user_id=m.user_id AND b.deleted_at IS NULL
             WHERE m.user_id=? AND ${archived ? "m.connection_version=b.archive_generation AND m.kind IN ('inbox','sent','archive','custom')" : currentInbox}
               AND m.id IN (${batch.map(() => "?").join(",")})`,
            [...(form ? legacyFormSenders : []), ...quotes, String(userId), ...batch],
          );
          for (const record of records) lookup.set(src + "/" + record.id, record);
        }
      }
    }
    return lookup;
  } finally {
    await sql.end();
  }
}

async function mailboxRequests(
  context: TeamUserContext,
  window: ReturnType<typeof dailyWindow>,
  websitePeers: Set<string>,
  reviews: InquiryReviews,
  forHandoff: boolean,
  useReceiptDate: boolean,
) {
  const scope = await ownedMailScope(context);
  if (!scope.own.length) return { state: "unbound" as const, items: [], firstAt: null };
  const [assignedCopies, supplements] = await Promise.all([
    readSalesInquiryCopies(context),
    readFirstContactMailSupplements({ viewerId: context.userId }),
  ]);
  const followups = new Set(supplements.map(mail => originalIdentity(mail.messageId, mail.peer)).filter(identity => identity !== null));
  const copies = assignedCopies.filter(copy => !reviews.mail.has(copy.seal));
  const byOriginal = new Map(copies.map(copy => [copy.src + "/" + copy.sourceId + "/" + copy.seal, copy]));
  const copiedPlatforms = (await verifiedPlatformDecisions(context.userId, copies)).filter(row=>!row.pairedWith && !row.event);
  // An AI copy just inside a calendar boundary must use the same first original as the all-time board.
  const aiRequests = [...[...reviews.ai.values()].filter(d => d.verdict === "inquiry"), ...copies].filter(d => !isPlatformPeer(d.peer));
  const index = indexedRequests(scope, window, websitePeers, copies.length
    ? { ...reviews, includedKeys: [...new Set([...reviews.includedKeys, ...copies.map(c => c.mkey)])] } : reviews, aiRequests, useReceiptDate);
  const records = (index?.rows ?? []).map(r => ({ ...r, piece: JSON.parse(r.data) as Piece }));
  const originals = await physicalSources(records, context.userId, forHandoff && context.isCompanyManager);
  const boxes = new Map(scope.own.map(b => [b.id, b.email]));
  const ownedSenders = new Set(boxes.values());
  const items = new Map<string, MailItem>();
  for (const r of records) {
    const original = originals.get(r.src + "/" + r.id);
    if (!original || original.box !== r.box) continue;
    const piece = r.piece;
    if (!piece.author || piece.author.author !== r.peer) continue;
    const seal = mailReviewSeal(r.mkey, r.peer, piece.author.text);
    const review = reviews.mail.get(seal);
    // Manual review > AI verdict > keyword rule.
    const ai = review ? undefined : reviews.ai.get(seal);
    const copy = byOriginal.get(r.src + "/" + r.id + "/" + seal);
    const aiNeed = ai?.verdict === "inquiry" ? ai.need || ai.title : copy ? displayText(piece.author.text, 240) : null;
    const need = review?.action === "include" ? review.note : piece.buyerRequest || aiNeed;
    if (!need || review?.action === "exclude") continue;
    const decidedBy = review ? ("manual" as const) : piece.buyerRequest ? ("rule" as const) : ("ai" as const);
    const href = proofLink({ at: r.at, refs: [{ source: r.src, id: r.id, box: r.box }] }, scope.own);
    if (!href) continue;
    const platform = senderPlatform(original.sender);
    const form = !platform && piece.author.occurrence === "表单填报人";
    const relay =
      piece.author.occurrence === "转发原发件人" ||
      piece.signal?.kind === "forward" ||
      (form && forwarded.test(original.subject || ""));
    const messageIdentity = originalIdentity(original.mid, original.sender);
    if (!relay && !form && messageIdentity && followups.has(messageIdentity)) continue;
    // A sent Re: Fw: may quote the whole handoff. Only its outer action counts here.
    if (original.kind === "sent" && (!relay || isReplySubject(original.subject ?? ""))) continue;
    const fields =
      form &&
      !relay &&
      original.sender.toLowerCase() === "inquiry@send.primary.example.invalid" &&
      /^New EXAMPLE inquiry from /i.test(original.subject || "") &&
      original.html
        ? websiteNotificationFields(original.html)
        : null;
    const page = fields?.get("Page");
    const domestic = !relay && original.kind !== "sent" ? domesticReceipt(original.subject, original.mid, original.sender, ownedSenders) : undefined;
    const siteKey = domestic ? "primary.example.invalid" : knownSite(page);
    const externalId = domestic || (
      fields && siteKey && emailAddress(fields.get("Email") || "") === r.peer
        ? fields.get("Lead ID")?.toLowerCase()
        : undefined);
    const key = domestic ? "cn-form/" + domestic : externalId
      ? "form/" + siteKey + "/" + externalId + "/" + r.peer
      : "mail/" + r.mkey + "/" + r.peer;
    const first = items.get(key);
    const projectedReceipt = useReceiptDate ? piece.businessReceivedAt : undefined;
    if (first) {
      const alreadyVerified = Boolean(first.businessReceivedAt);
      const nowVerified = Boolean(projectedReceipt);
      if (useReceiptDate && alreadyVerified !== nowVerified ? alreadyVerified : first.at <= r.at) continue;
    }
    if (!first && r.at < window.start.toISOString() && !index?.historyPeers.has(r.peer) && !(externalId && websitePeers.has(r.peer))) continue;
    const facts = piece.signal?.facts;
    const identity: Omit<ForwardOriginal, "quote"> = {
      at: r.at, peer: r.peer, kind: relay ? "转发线索" : form ? "网站表单" : "邮件询盘",
      originalSubject: original.subject || undefined, originalMessageId: original.mid,
    };
    let forwardQuote = forHandoff && !relay ? buyerQuoteForForward(piece.author.text) : "";
    if (forHandoff && !relay && !form && !platform && !forwardQuote && original.forwardText &&
        emailAddress(original.sender) === r.peer) {
      const authored = originalParts(beforeIdentityQuote(original.forwardText)).content;
      const fullQuote = authored.toLowerCase().replace(/\s+/g, "");
      if (fullQuote.length >= 64 && !secret.test(authored)) forwardQuote = fullQuote;
    }
    items.set(key, {
      ...identity,
      key,
      originalSender: original.sender,
      businessReceivedAt: projectedReceipt,
      requestFingerprint: relay ? undefined : requestFingerprint(piece.author.text),
      title: piece.author.company || (decidedBy === "ai" && ai?.title) || facts?.contact || r.peer,
      need,
      source: platform ? platformSources[platform] : relay ? "邮件转发"
        : form ? formSource(siteKey || notificationSite(original, ownedSenders)) : "客户直接来信",
      mailbox: boxes.get(r.box),
      ...(forHandoff && !relay && { forwardOriginals: [{ ...identity, quote: forwardQuote }] }),
      stage: relay ? (piece.humanHandoff ? "人工转交" : "转发留存") : "",
      href,
      siteKey,
      externalId,
      decidedBy,
      review: { mkey: r.mkey, seal },
      nextStep: decidedBy === "ai" ? ai?.nextStep || undefined : undefined,
      aiCustomer: decidedBy === "ai" ? aiCustomer(ai?.title) || undefined : undefined,
    });
  }
  const counted = new Set([...items.values()].map(item => item.review?.mkey));
  const candidates = combineRepeatedRequests([...items.values()],
    context.isCompanyManager && items.size>1 ? await repeatedRequests(prisma,context.userId) : []);
  const selected = (["direct", "platform"] as const).flatMap(channel =>
    collapseAiRepeats(candidates.filter(item => channelOf(item) === channel), forHandoff ? retainForwardOriginal : undefined));
  let firstAt = index?.firstAt ?? null;
  const platform = [...reviews.platform, ...copiedPlatforms.map(p => ({ ...p, related: undefined, decision: { ...p.decision, verdict: "inquiry" as const,
    need: p.subject || "请查看买家留言原件", title: null, company: null, nextStep: null } }))];
  const datedPlatform = platform.map(row => ({
    ...row, at: (useReceiptDate && row.businessReceivedAt) || row.decision.occurredAt,
  }));
  if (useReceiptDate) datedPlatform.sort((left, right) =>
    Number(Boolean(right.businessReceivedAt)) - Number(Boolean(left.businessReceivedAt)) || left.at.localeCompare(right.at));
  for (const { decision: d, subject, mid, source, sender, at, businessReceivedAt, related } of datedPlatform) {
    const review = reviews.mail.get(d.seal);
    const need = review?.action === "include" ? review.note : d.verdict === "inquiry" ? d.need || d.title : null;
    if (!need || review?.action === "exclude" || !boxes.has(d.accountId) || counted.has(d.mkey)) continue;
    if (!firstAt || firstAt > at) firstAt = at;
    if (!useReceiptDate && (at < window.start.toISOString() || at >= window.end.toISOString())) continue;
    const href = proofLink({ at, refs: [{ source: d.src, id: d.sourceId, box: d.accountId }] }, scope.own);
    if (!href) continue;
    counted.add(d.mkey);
    if (at < window.start.toISOString() || at >= window.end.toISOString()) continue;
    selected.push({
      key: "platform/" + d.mkey, at, businessReceivedAt, kind: "邮件询盘",
      title: d.title || d.company || source + "买家询盘", peer: "", source, need, stage: "",
      mailbox: boxes.get(d.accountId), href, originalMessageId: mid, originalSubject: subject, originalSender: sender,
      platformCopies: related?.flatMap(other=>{
        const link=proofLink({at:other.occurredAt,refs:[{source:other.src,id:other.sourceId,box:other.accountId}]},scope.own);
        return link && boxes.has(other.accountId) ? [{href:link,id:other.sourceId}] : [];
      }),
      decidedBy: review ? "manual" : "ai", review: { mkey: d.mkey, seal: d.seal }, nextStep: d.nextStep || undefined,
    });
  }
  return { state: index ? "ready" as const : "pending" as const, items: selected, firstAt };
}

const leadFields = {
  id: true,
  userId: true,
  receiverId: true,
  leadNo: true,
  createdAt: true,
  companyName: true,
  contactName: true,
  email: true,
  title: true,
  interestedProduct: true,
  customerId: true,
  remark: true,
} as const;

function websiteLeadsInWindow(context: TeamUserContext, window: ReturnType<typeof dailyWindow>) {
  return prisma.lead.findMany({
    where: {
      AND: [
        getOwnedLeadWhere(context),
        { sourceType: "website", createdAt: { gte: window.start, lt: window.end } },
      ],
    },
    select: leadFields,
  });
}

async function websiteRequests(
  context: TeamUserContext,
  window: ReturnType<typeof dailyWindow>,
  mail: MailItem[],
  inRange: Awaited<ReturnType<typeof websiteLeadsInWindow>>,
  reviews: InquiryReviews,
) {
  const ids = [...new Set(mail.flatMap((m) => (m.externalId ? [m.externalId] : [])))];
  const mirrors = ids.length
    ? await prisma.websiteLeadSource.findMany({
        where: { externalLeadId: { in: ids } },
        select: { leadId: true },
      })
    : [];
  // The CRM may receive a retry either before or after the matching notification.
  const otherLeads = ids.length
    ? await prisma.lead.findMany({
        where: {
          AND: [
            getOwnedLeadWhere(context),
            {
              sourceType: "website",
              NOT: { createdAt: { gte: window.start, lt: window.end } },
              OR: [
                { id: { in: mirrors.map((m) => m.leadId) } },
                { leadNo: { in: ids.map((id) => buildWebsiteLeadNo(id)) } },
              ],
            },
          ],
        },
        select: leadFields,
      })
    : [];
  const leads = [...inRange, ...otherLeads];
  const sources = leads.length
    ? await prisma.websiteLeadSource.findMany({
        where: { leadId: { in: leads.map((l) => l.id) } },
        select: {
          id: true,
          leadId: true,
          ownerId: true,
          siteKey: true,
          externalLeadId: true,
          qualificationVersion: true,
          utm: true,
          source: true,
        },
      })
    : [];
  const versions = sources
    .filter((s) => s.qualificationVersion > 0)
    .map((s) => ({ sourceId: s.id, version: s.qualificationVersion }));
  const qualifications = versions.length
    ? await prisma.websiteLeadQualification.findMany({
        where: { OR: versions },
        select: { sourceId: true, outcome: true },
      })
    : [];
  const sourceByLead = new Map(sources.map((s) => [s.leadId, s]));
  const domesticIds = sources.filter(s => s.ownerId === context.userId && s.siteKey === "primary.example.invalid").map(s => s.externalLeadId);
  const originals = domesticIds.length ? await domesticOriginals(domesticIds, context, (await ownedMailScope(context)).own) : null;
  const outcome = new Map(qualifications.map((r) => [r.sourceId, r.outcome]));
  const items: Inquiry[] = [],
    siteMails = new Map(mail.map((m) => [m.key, m]));
  for (const lead of leads) {
    const saved = sourceByLead.get(lead.id);
    const legacy = !saved && legacyWebsiteSource(lead.remark);
    const source = saved
      ? saved.ownerId === lead.userId
        ? saved
        : null
      : legacy && buildWebsiteLeadNo(legacy.externalLeadId) === lead.leadNo
        ? legacy
        : null;
    const peer = emailAddress(lead.email || "");
    const mirrorKey = source
      ? "form/" + source.siteKey + "/" + source.externalLeadId.toLowerCase() + "/" + peer
      : "";
    const domesticKey = saved?.siteKey === "primary.example.invalid" && saved.ownerId === context.userId && source ? "cn-form/" + saved.externalLeadId : "";
    const original = domesticKey && saved ? originals?.get(saved.externalLeadId) : undefined;
    const mirror = (domesticKey ? siteMails.get(domesticKey) : undefined) ?? siteMails.get(mirrorKey);
    siteMails.delete(domesticKey);
    siteMails.delete(mirrorKey);
    const decision = saved?.ownerId === lead.userId ? outcome.get(saved.id) : undefined;
    const registered = lead.createdAt.toISOString();
    const at = mirror && mirror.at < registered ? mirror.at : registered;
    if (reviews.excludedLeads.has(leadReviewSeal(lead))) continue;
    if (decision === "disqualified" || at < window.start.toISOString() || at >= window.end.toISOString())
      continue;
    const own = lead.userId === context.userId || lead.receiverId === context.userId;
    const message = own ? lead.remark?.match(/^询价内容：([\s\S]+)/m)?.[1] : "";
    const utm = source?.utm;
    items.push({
      key: "site/" + lead.id,
      kind: "网站表单",
      at,
      peer,
      title: lead.companyName || lead.contactName || peer || lead.title,
      source: source && ["voice-agent-web-contact", "voice-agent-web-zh-contact"].includes(source.source)
        ? "网站语音询盘 · " + source.siteKey : formSource(source?.siteKey),
      mailbox: original?.mailbox ?? mirror?.mailbox,
      originalSubject: original?.subject ?? mirror?.originalSubject,
      originalMessageId: original?.mid ?? mirror?.originalMessageId,
      originalSender: original?.sender ?? mirror?.originalSender,
      ...(mirror?.forwardOriginals && { forwardOriginals: mirror.forwardOriginals }),
      campaignSource: own && utm && typeof utm === "object" && !Array.isArray(utm) && typeof utm.source === "string"
        ? utm.source : undefined,
      need: displayText(message || lead.interestedProduct || lead.title, 240),
      stage: lead.customerId ? "已关联客户" : decision === "qualified" ? "已审核" : "待审核",
      href: "/dashboard/leads?websiteLeadId=" + lead.id,
      mailHref: original?.href ?? mirror?.href,
    });
  }
  return [...items, ...siteMails.values()];
}

async function withoutForwardSupplements(
  context: TeamUserContext, items: MailItem[], windowEnd: Date,
  available: Awaited<ReturnType<typeof readCalendarInquiryAnchors>> | undefined,
) {
  const candidates = new Map<string, MailItem>();
  for (const mail of items) {
    if (mail.kind !== "邮件询盘" || mail.decidedBy === "manual" || !isReplySubject(mail.originalSubject ?? "") ||
        channelOf(mail) !== "direct") continue;
    const key = originalIdentity(mail.originalMessageId, mail.originalSender);
    if (key) candidates.set(digest(key), mail);
  }
  if (!candidates.size) return items;
  const anchors = available ?? await readCalendarInquiryAnchors(context, windowEnd);
  const peers = new Set([...candidates.values()].map(row => emailAddress(row.originalSender ?? "")));
  const byId = new Map(anchors.map(row => [row.id, row]));
  const tasks = anchors.flatMap(row => {
    const key = originalIdentity(row.messageId, row.sender);
    if (key) candidates.delete(digest(key)); // A separate first-contact task always keeps its own date.
    return row.assigneeId && peers.has(emailAddress(row.peer)) && sameRequestSubject(row.subject)
      ? [{ taskId: row.id, owner: row.assigneeId, peer: row.peer, received: row.at }] : [];
  });
  if (!tasks.length || !candidates.size) return items;
  const { salesMailBindings } = await import("../customers/sales-mail");
  const { readTaskForwardMail } = await import("./forward-correspondence");
  const chain = await readTaskForwardMail(context.userId, await salesMailBindings(prisma), tasks);
  const matches = new Map<bigint, MailItem>();
  for (const entry of chain) {
    const mail = candidates.get(entry.evidenceKey);
    const task = byId.get(entry.taskId);
    if (mail && task && entry.kind === "buyer" && entry.visibleId && entry.href &&
        sameRequestSubject(mail.originalSubject ?? "") === sameRequestSubject(task.subject))
      matches.set(entry.visibleId, mail);
  }
  if (!matches.size) return items;
  const originals = await prisma.mailFolderMessage.findMany({
    where: { userId: context.userId, kind: "inbox", id: { in: [...matches.keys()] } },
    select: { id: true, sender: true, messageId: true, text: true },
  });
  const supplements = new Set(originals.flatMap(row => {
    const item = matches.get(row.id);
    return item && originalIdentity(row.messageId, row.sender) === originalIdentity(item.originalMessageId, item.originalSender)
      && suppliesPurchaseDetails(row.text) ? [item] : [];
  }));
  return items.filter(item => !supplements.has(item));
}

async function readWindowItems(
  context: TeamUserContext,
  window: ReturnType<typeof dailyWindow>,
  { includeWhatsApp = false, forHandoff = false, includeUncertain = false, inquiryTasks, useReceiptDate = false }: {
    includeWhatsApp?: boolean; forHandoff?: boolean; includeUncertain?: boolean | InquiryChannel;
    inquiryTasks?: ReturnType<typeof readCalendarInquiryAnchors>; useReceiptDate?: boolean;
  },
) {
  // Count confirmed inquiries across channels, but verify uncertain originals only for the selected board.
  const uncertainChannel = typeof includeUncertain === "string" ? includeUncertain : undefined;
  const [leads, reviews, whatsapp, tasks] = await Promise.all([
    websiteLeadsInWindow(context, window),
    readInquiryReviews(context.userId, includeUncertain ? "followups" : "inquiries", uncertainChannel),
    includeWhatsApp ? reviewedWhatsApp(context) : [],
    inquiryTasks ?? [],
  ]);
  const websitePeers = new Set(leads.map((l) => emailAddress(l.email || "")).filter(Boolean));
  const mail = await mailboxRequests(context, window, websitePeers, reviews, forHandoff, useReceiptDate);
  const counted = await withoutForwardSupplements(context, mail.items, window.end, inquiryTasks ? tasks : undefined);
  const items = await websiteRequests(context, window, counted, leads, reviews);
  if (tasks.length) linkInquiryTasks(items, tasks, window, context.isCompanyManager);
  return { mail, uncertain: reviews.uncertain, items: mergeWhatsApp(items, whatsapp, window.start, window.end, forHandoff), firstWhatsApp: whatsapp.flatMap(row => [row.at, row.firstOther?.at ?? row.at, ...row.matches.map(m => m.at)]).sort()[0] ?? null,
    platformConflicts: reviews.conflicts,
    firstAssignmentAt: context.isCompanyManager ? null : tasks[0]?.at ?? null };
}

export async function readMorningInquiries(
  context: TeamUserContext,
  start: Date,
  end: Date,
  options: { forHandoff?: boolean; includeWhatsApp?: boolean; includeUncertain?: boolean | InquiryChannel; channel?: InquiryChannel } = {},
) {
  // Use the dashboard's historical deduplication before cutting the exact report window.
  const window = dailyWindow(undefined, end);
  if (start < window.start) window.start = start;
  window.end = end;
  const { items, mail, uncertain } = await readWindowItems(context, window, options);
  const from = start.toISOString(), until = end.toISOString();
  return {
    state: mail.state,
    ...(options.includeUncertain && { uncertain: options.channel
      ? uncertain.filter(d => isPlatformPeer(d.peer) === (options.channel === "platform"))
      : uncertain }),
    items: items.filter(i => i.at >= from && i.at < until && (!options.channel || channelOf(i) === options.channel))
      .sort((a,b) => b.at.localeCompare(a.at) || a.key.localeCompare(b.key)),
  };
}

function originalIdentity(messageId?: string, sender?: string) {
  const address = emailAddress(sender ?? "");
  const mid = messageId?.trim() ?? "";
  return address && /^<[^<>\s@]+@[^<>\s@]+>$/.test(mid) ? JSON.stringify([address, mid]) : null;
}

function linkInquiryTasks(
  items: Inquiry[],
  tasks: Awaited<ReturnType<typeof readCalendarInquiryAnchors>>,
  { start, end }: Pick<ReturnType<typeof dailyWindow>, "start" | "end">,
  manager: boolean,
) {
  const byOriginal = new Map<string, Inquiry>();
  for (const item of items) {
    const identity = originalIdentity(item.originalMessageId, item.originalSender);
    if (identity && item.kind !== "转发线索") byOriginal.set(identity, item);
  }
  const byTaskOriginal = Map.groupBy(tasks, task => originalIdentity(task.messageId, task.sender) ?? "anchor/" + task.anchorId);
  for (const [identity, group] of byTaskOriginal) {
    const task = group.find(task => task.businessReceivedAt !== null) ?? group[0];
    const at = task.at.toISOString();
    const href = "/dashboard/followups/first-contact?task=" + task.id;
    const existing = byOriginal.get(identity);
    const stage = task.doneAt ? "已登记首联" : task.acceptedAt ? "待首联" : task.assigneeId ? "待接手" : "待指派";
    if (manager) {
      if (existing && group.length === 1) {
        existing.firstContactHref = href;
        existing.stage = stage;
      }
      continue;
    }
    if (existing) {
      const verified = existing.kind === "邮件询盘" ? task.businessReceivedAt?.toISOString() : undefined;
      const receipt = existing.businessReceivedAt;
      const earliest = receipt && verified ? (receipt < verified ? receipt : verified) : receipt ?? verified;
      existing.at = earliest ?? (existing.at < at ? existing.at : at);
      existing.firstContactHref = href;
      continue;
    }
    if (task.at < start || task.at >= end) continue;
    const platform = senderPlatform(task.sender);
    items.push({
      key: "assigned/" + task.id,
      kind: "邮件询盘",
      at,
      title: task.peer,
      peer: task.peer,
      source: platform ? platformSources[platform] : "运营指派",
      need: "",
      stage,
      href,
      firstContactHref: href,
    });
  }
}

export async function readDailyInquiries(
  context: TeamUserContext,
  date?: string,
  pageValue?: string,
  options: Date | { now?: Date; year?: string; channel?: InquiryChannel } = {},
) {
  const settings = options instanceof Date ? { now: options } : options;
  const channel = inquiryChannel(settings.channel);
  const now = settings.now ?? new Date();
  const window = dailyWindow(date, now, settings.year);
  const [{mail,items,firstWhatsApp,firstAssignmentAt,platformConflicts}, mailbox, firstWebsite] = await Promise.all([
    readWindowItems(context, window, { includeWhatsApp: true, useReceiptDate: true,
      inquiryTasks: readCalendarInquiryAnchors(context, window.end) }),
    prisma.mailAccount.aggregate({
      where: { userId: context.userId, deletedAt: null, status: 1 },
      _max: { lastSyncAt: true },
    }),
    prisma.lead.aggregate({
      where: { AND: [getOwnedLeadWhere(context), { sourceType: "website" }] },
      _min: { createdAt: true },
    }),
  ]);
  const days = window.days.map((day) => ({ day, count: 0 }));
  const byDay = new Map(days.map((d) => [d.day, d]));
  for (const item of items) {
    if (item.kind === "转发线索" || channelOf(item) !== channel) continue;
    const entry = byDay.get(shanghaiDay(new Date(item.at)));
    if (entry) entry.count++;
  }
  const selectedDay = (window.pickLatest && days.findLast((d) => d.count > 0)?.day) || window.selected;
  const byTime = (a: Inquiry, b: Inquiry) => b.at.localeCompare(a.at) || a.key.localeCompare(b.key);
  const onDay = items.filter((item) => shanghaiDay(new Date(item.at)) === selectedDay).sort(byTime);
  const dayInquiries = onDay.filter(item => item.kind !== "转发线索");
  const selected = dayInquiries.filter(item => channelOf(item) === channel);
  const platformCount = dayInquiries.filter(item => channelOf(item) === "platform").length;
  const forwards = onDay.filter(item => item.kind === "转发线索" && channelOf(item) === channel);
  const currentYear = Number(window.today.slice(0, 4));
  const yearOf = (at: Date | string | null) =>
    at ? Number(shanghaiDay(new Date(at)).slice(0, 4)) : currentYear;
  const firstYear = Math.max(
    2000,
    Math.min(yearOf(firstWebsite._min.createdAt), yearOf(mail.firstAt), yearOf(firstWhatsApp),
      yearOf(firstAssignmentAt), Number(selectedDay.slice(0, 4))),
  );
  const years = Array.from({ length: currentYear - firstYear + 1 }, (_, i) => String(currentYear - i));
  const pages = Math.max(1, Math.ceil(selected.length / 20));
  const page = Math.min(pages, Math.max(1, Number.parseInt(pageValue || "1", 10) || 1));
  const webCount = selected.filter((x) => x.kind === "网站表单").length;
  const rows = selected.slice((page - 1) * 20, page * 20);
  const linked = [...new Set([...rows, ...selected.slice(0, 3)])].flatMap(item => {
    const id = item.firstContactHref?.match(/^\/dashboard\/followups\/first-contact\?task=(\d+)$/)?.[1];
    return id ? [{ id: BigInt(id), item }] : [];
  });
  if (linked.length) {
    const progress = await forwardCalendar(context, linked.map(row => row.id));
    for (const { id, item } of linked) {
      const current = progress.get(id);
      if (!current) continue;
      item.contactProgress = current;
      if (!item.need && current.subject) item.need = current.subject;
    }
  }
  const channels = new Map<string, number>();
  for (const item of selected) {
    const label = item.source === "客户直接来信" && item.mailbox ? item.source + " · " + item.mailbox : item.source;
    channels.set(label, (channels.get(label) ?? 0) + 1);
  }
  return {
    channel,
    channelCounts: { direct: dayInquiries.length - platformCount, platform: platformCount },
    platformEvents: channel==="platform" ? await platformEventsForDay(context,selectedDay) : [],
    platformConflicts: channel==="platform" && context.isCompanyManager
      ? platformConflicts.filter(row=>shanghaiDay(new Date(row.at))===selectedDay) : [],
    today: window.today,
    date: selectedDay,
    year: window.year,
    years,
    days,
    checkedAt: now.toISOString(),
    lastSyncAt: mailbox._max.lastSyncAt?.toISOString() || null,
    mailState: mail.state,
    total: selected.length,
    channels: [...channels].sort(([a, n], [b, m]) => m - n || a.localeCompare(b, "zh-CN")),
    webCount,
    mailCount: selected.filter(x => x.kind === "邮件询盘").length,
    whatsappCount: selected.filter(x => x.kind === "WhatsApp").length,
    pendingReview: selected.filter(item => item.stage === "待审核").length,
    highlights: selected.slice(0, 3),
    forwards,
    page,
    pages,
    rows,
  };
}
