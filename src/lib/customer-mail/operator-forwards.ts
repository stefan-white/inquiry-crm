import { shanghaiDay } from "./inquiry-calendar";
import { compile } from "html-to-text";
import { openStreamingReviewDatabase } from "./store";
import { normalizeMailSubject } from "./classify";
import { completeBuyerText } from "./inquiry-repeats";
import {
  channelName,
  forwarded,
  publicMailboxes,
  salesChannelPolicy,
} from "./identity";
import type { Inquiry } from "./daily";
import type { ReviewBox } from "./types";

type Address = { address?: string; name?: string };
type Headers = {
  to?: Address[];
  cc?: Address[];
  bcc?: Address[];
  bccCount?: number;
  inReplyTo?: string;
};
export type SentOriginal = {
  id: bigint | string;
  sender: string;
  subject: string;
  text: string;
  html: string;
  recipients: unknown;
  occurredAt: Date;
};
export type TransferProof = {
  id: string;
  from: string;
  at: string;
  people: string[];
  primary: string | null;
  notified: string[];
};
const forwardBody = compile({ wordwrap: false });
const compact = (s: string) => s.toLowerCase().replace(/[\s>]+/g, "");
const subjectKey = (value: string) => normalizeMailSubject(value.replaceAll("：", ":"));
const operationsAddress = process.env.MAIL_REVIEW_OPERATOR_ADDRESS?.trim().toLowerCase() || "operations-one@staff.example.invalid";

function recipientAddress(value: Address | null | undefined) {
  const address = value?.address?.trim().toLowerCase() || "";
  return /^[^\s@]+@[^\s@]+$/.test(address) ? address : "";
}

export function forwardRecipientRoles(recipients: unknown) {
  const headers = (recipients ?? {}) as Headers;
  const to = Array.isArray(headers.to) ? headers.to : [];
  const distinct = new Set(to.map(recipientAddress));
  const primary = distinct.size === 1 ? [...distinct][0] || null : null;
  const cc = Array.isArray(headers.cc) ? headers.cc : [];
  return { primary, notified: [...new Set(cc.map(recipientAddress))].filter(address => address && !distinct.has(address)) };
}

function forwardText(mail: Pick<SentOriginal, "subject" | "text" | "html">) {
  const body = mail.text || forwardBody(mail.html);
  return forwarded.test(mail.subject) || /(?:begin forwarded message|original message|转发邮件|原始邮件)/i.test(body) ? body : null;
}

export function isReplySubject(subject: string) {
  return /^(?:re|aw|sv|ynt|回复|答复)\s*[:：]/i.test(subject.trimStart());
}

export function isForwardOriginal(mail: Pick<SentOriginal, "subject" | "text" | "html">) {
  if (isReplySubject(mail.subject)) return false;
  return forwarded.test(mail.subject) ||
    /(?:begin forwarded message|转发邮件|轉寄郵件)/i.test(mail.text || forwardBody(mail.html));
}

export type ForwardOriginal = Pick<Inquiry, "peer" | "at" | "kind" | "originalMessageId" | "originalSubject"> & {
  quote: string;
};

// An indexed excerpt at any truncation boundary can omit a different specification.
export function buyerQuoteForForward(text: string) {
  return completeBuyerText(text).toLowerCase().replace(/\s+/g, "");
}

// Keep the duplicate envelope as a second way to locate the outgoing handoff.
export function retainForwardOriginal(kept: Inquiry, repeat: Inquiry) {
  const primary = kept.forwardOriginals?.[0];
  const copy = repeat.forwardOriginals?.[0];
  if (primary && copy && primary.quote.length >= 64 && primary.quote === copy.quote) {
    kept.forwardOriginals?.push(copy);
  }
}

function forwardMatcher(inquiries: Inquiry[], active: Set<string>) {
  const matches = new Map<string, TransferProof[]>();
  const uncertain = new Set<string>();
  const sources = inquiries.flatMap(i => {
    const [original, ...copies] = i.forwardOriginals || [];
    // The AI need is a paraphrase. Keep the established matching of reviewed and rule-based inquiries.
    const useBuyerQuote = (i.decidedBy === "ai" || (i.decidedBy === "manual" && i.source==="客户直接来信")) && !!original?.quote;
    const primary = useBuyerQuote ? original : { ...i, quote: compact(i.need).slice(0, 64) };
    return [primary, ...copies].map((s, index) => ({
      key: i.key, at: Date.parse(s.at), peer: s.peer.toLowerCase(), form: s.kind === "网站表单",
      mid: s.originalMessageId, subject: s.originalSubject && subjectKey(s.originalSubject), quote: s.quote,
      buyerQuote: useBuyerQuote || index > 0,
    }));
  });
  type Source = typeof sources[number];
  const byPeer = new Map<string, Source[]>();
  const byMessage = new Map<string, Source[]>();
  const formPeerLengths = new Set<number>();
  function index(map: Map<string, Source[]>, key: string, source: Source) {
    const bucket = map.get(key);
    if (bucket) bucket.push(source);
    else map.set(key, [source]);
  }
  for (const source of sources) {
    if (source.peer) index(byPeer, source.peer, source);
    if (source.mid) index(byMessage, source.mid, source);
    if (source.form && source.peer) formPeerLengths.add(source.peer.length);
  }
  function add(mail: SentOriginal) {
    const headers = (mail.recipients ?? {}) as Headers;
    const to = Array.isArray(headers.to) ? headers.to : [];
    const body = forwardText(mail);
    if (body === null) return;
    const text = compact(body);
    // Strip forwarded line prefixes, keeping meaningful comparisons such as "load > 20" inside the text.
    const quotedBody = body.toLowerCase().replace(/^[ \t]*(?:>[ \t]*)+/gm, "").replace(/\s+/g, "");
    const subject = subjectKey(mail.subject);
    const peers = new Set(body.toLowerCase().match(/[\w.!#$%&'*+/=?^`{|}~-]+@[a-z\d.-]+\.[a-z]{2,}/g) || []);
    const possible = new Set<Source>(headers.inReplyTo ? byMessage.get(headers.inReplyTo) : []);
    for (const peer of peers) for (const source of byPeer.get(peer) || []) possible.add(source);
    // Flattened form fields only count for a form source. An address in ordinary
    // text, or a shared Message-ID, still goes through the quote and date checks.
    if (formPeerLengths.size && text.includes("company")) {
      for (const field of text.matchAll(/email/g)) {
        const start = field.index + 5;
        for (const length of formPeerLengths) {
          if (!text.startsWith("company", start + length)) continue;
          const peer = text.slice(start, start + length);
          for (const source of byPeer.get(peer) || []) if (source.form) possible.add(source);
        }
      }
    }
    const eligible = [...possible].filter(s => +mail.occurredAt >= s.at);
    const candidates = eligible.filter(s => (s.mid && headers.inReplyTo === s.mid) ||
      (s.quote.length >= 18 && (s.buyerQuote ? quotedBody : text).includes(s.quote)));
    if (!candidates.length) {
      for (const s of eligible) if (s.subject && s.subject === subject) uncertain.add(s.key);
      return;
    }
    // Same buyer can submit two nearly identical specifications. Use the original subject
    // or Message-ID to separate them; one outgoing original cannot prove two assignments.
    const byId = candidates.filter(s => s.mid && s.mid === headers.inReplyTo);
    const bySubject = candidates.filter(s => s.subject && s.subject === subject);
    const found = byId.length
      ? byId
      : bySubject.length
        ? bySubject
        : candidates.filter(s => !s.subject);
    if (!found.length) {
      candidates.forEach((i) => uncertain.add(i.key));
      return;
    }
    const keys = new Set(found.map(s => s.key));
    if (keys.size !== 1) {
      keys.forEach(key => uncertain.add(key));
      return;
    }
    const inquiryKey = found[0].key;
    const solo = to.length === 1 && !headers.cc?.length && !headers.bcc?.length && !headers.bccCount;
    // A saved display name on the operator's own sent envelope also covers 运营甲's alternative mailbox.
    const people = new Set<string>();
    for (const recipient of to) {
      const address = recipient?.address?.trim().toLowerCase();
      if (!address) continue;
      if (address === operationsAddress || recipient.name?.trim() === (process.env.MAIL_REVIEW_OPERATOR_NAME || "运营甲")) {
        if (solo) people.add(operationsAddress);
      } else if (active.has(address)) people.add(address);
    }
    const proofs = matches.get(inquiryKey) || [];
    proofs.push({
      id: String(mail.id),
      from: mail.sender,
      at: mail.occurredAt.toISOString(),
      people: [...people],
      ...forwardRecipientRoles(headers),
    });
    matches.set(inquiryKey, proofs);
  }
  return { matches, uncertain, add };
}

export function matchOperatorForwards(inquiries: Inquiry[], letters: SentOriginal[], active: Set<string>) {
  const { matches, uncertain, add } = forwardMatcher(inquiries, active);
  letters.forEach(add);
  return { matches, uncertain };
}

export const recipientName = (email: string) =>
  email === operationsAddress ? (process.env.MAIL_REVIEW_OPERATOR_NAME || "运营甲") : channelName(email);

export async function readOperatorForwards(
  userId: bigint,
  own: ReviewBox[],
  lanes: Map<string, string>,
  inquiries: Inquiry[],
  start: Date,
  end: Date,
  { requireOriginalForward = false } = {},
) {
  const publicBoxes = publicMailboxes();
  const boxes = own.filter((b) => publicBoxes.has(b.email));
  const active = salesChannelPolicy([
    ...lanes.keys(),
    "repone@staff.example.invalid",
    "reptwo@staff.example.invalid",
  ]).active;
  const { matches, uncertain, add } = forwardMatcher(inquiries, active);
  const months = new Map<string, Set<string>>();
  if (boxes.length) {
    const db = openStreamingReviewDatabase();
    try {
      for (const box of boxes) {
        const covered = months.get(box.email) ?? new Set<string>();
        months.set(box.email, covered);
        // Read in the same per-mailbox chronological order as the archive. The driver
        // applies backpressure; a full history and redundant HTML never enter memory together.
        const letters = db.query(`SELECT m.id, m.sender, m.subject, m.text,
            CASE WHEN OCTET_LENGTH(m.text)=0 THEN m.html ELSE '' END html,
            CAST(m.recipients AS CHAR) recipients, m.occurred_at occurredAt
          FROM mail_folder_messages m JOIN mail_accounts b
            ON b.id=m.account_id AND b.user_id=m.user_id AND b.archive_generation=m.connection_version
          WHERE m.user_id=? AND m.account_id=? AND m.connection_version=? AND b.deleted_at IS NULL
            AND m.kind='sent' AND m.sender=? AND m.occurred_at BETWEEN ? AND ?
          ORDER BY m.occurred_at,m.id`, [String(userId), box.id, box.generation, box.email, start, end]).stream();
        for await (const row of letters) {
          covered.add(shanghaiDay(row.occurredAt).slice(0, 7));
          if (!requireOriginalForward || isForwardOriginal(row))
            add({ ...row, recipients: JSON.parse(row.recipients) });
        }
      }
      await db.promise().end();
    } catch (error) {
      db.destroy();
      throw error;
    }
  }
  // Assess gaps against both operators' sent archives in the inquiry's own Beijing calendar month.
  const coveredMonths = new Set([...months.values()].flatMap(set => [...set])
    .filter(month => [...publicBoxes].every(address => months.get(address)?.has(month))));
  return { matches, uncertain, coveredMonths, active, publicBoxes };
}
