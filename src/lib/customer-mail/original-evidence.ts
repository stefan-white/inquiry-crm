import { Prisma } from "@/generated/prisma/client";
import { convert } from "html-to-text";
import { mailEvents } from "./classify";
import { currentInbox } from "./store";
import { noticeGuidance } from "./notice-guidance";

type Incoming = {
  id: bigint;
  messageId: string;
  fromAddress: string;
  toAddress: Prisma.JsonValue;
  ccAddress: Prisma.JsonValue;
  subject: string | null;
  textContent: string | null;
  htmlContent: string | null;
  receivedAt: Date;
  deliveryAt: Date | null;
  dateHeader: string | null;
  attachmentCount: number | null;
  attachmentDetails: Prisma.JsonValue;
};

export function bodyText(text: string | null, html: string | null) {
  return text?.trim() ? text : convert(html || "", {
    wordwrap: false,
    selectors: [{ selector: "img", format: "skip" }],
  });
}

export async function readMailEvidence(tx: Prisma.TransactionClient, input: {
  userId: bigint;
  accountId: bigint;
  generation: number;
  source: "event" | "inbox" | "archive";
  id: bigint;
}) {
  const { userId, accountId, generation, source, id } = input;
  const binding = await tx.mailAccount.findFirst({
    where: { id: accountId, userId, archiveGeneration: generation, deletedAt: null },
    select: { id: true, userId: true, email: true, archiveGeneration: true },
  });
  if (!binding) return null;

  if (source === "archive") {
    const stored = await tx.mailFolderMessage.findFirst({
      where: { id, userId, accountId, version: generation },
      select: { id: true, sender: true, kind: true, subject: true, occurredAt: true, text: true, html: true, mailboxAt: true, dateHeader: true,
        attachmentCount: true, attachmentDetails: true },
    });
    return stored && {
      kind: "archive" as const, originalId: stored.id, sender: stored.sender, folder: stored.kind, subject: stored.subject, at: stored.occurredAt,
      body: bodyText(stored.text, stored.html), reason: null,
      mailboxAt: stored.mailboxAt, dateHeader: stored.dateHeader, attachmentCount: stored.attachmentCount,
      attachmentDetails: stored.attachmentDetails,
    };
  }

  const inbox = (where: Prisma.Sql) => tx.$queryRaw<Incoming[]>`
    SELECT m.id,m.message_id messageId,m.from_address fromAddress,m.to_address toAddress,m.cc_address ccAddress,
      m.subject,m.text_content textContent,m.html_content htmlContent,m.received_at receivedAt,
      m.delivery_at deliveryAt,m.date_header dateHeader,m.attachment_count attachmentCount,m.attachment_details attachmentDetails
    FROM mail_messages m JOIN mail_accounts b ON b.id=m.account_id AND b.user_id=m.user_id
    WHERE m.account_id=${accountId} AND m.user_id=${userId} AND b.archive_generation=${generation}
      AND b.deleted_at IS NULL AND ${Prisma.raw(currentInbox)} AND ${where}
    ORDER BY m.id LIMIT 51`;

  if (source === "inbox") {
    const [message] = await inbox(Prisma.sql`m.id=${id}`);
    return message && {
      kind: "inbox" as const, originalId: message.id, sender: message.fromAddress, folder: "inbox", subject: message.subject, at: message.receivedAt,
      body: bodyText(message.textContent, message.htmlContent), reason: null,
      notice: noticeGuidance(message),
      mailboxAt: message.deliveryAt, dateHeader: message.dateHeader, attachmentCount: message.attachmentCount,
      attachmentDetails: message.attachmentDetails,
    };
  }

  const event = await tx.inquiryMailEvent.findFirst({
    where: { id, userId, accountId, generation },
    select: { subject: true, reason: true, occurredAt: true, fingerprint: true, archiveId: true },
  });
  if (!event) return null;
  if (event.archiveId !== null) {
    const archived = await tx.mailFolderMessage.findFirst({
      where: { id: event.archiveId, userId, accountId, version: generation, occurredAt: event.occurredAt },
      select: { id: true, sender: true, kind: true, subject: true, occurredAt: true, text: true, html: true, mailboxAt: true, dateHeader: true,
        attachmentCount: true, attachmentDetails: true },
    });
    if (archived) return {
      kind: "archive" as const, originalId: archived.id, sender: archived.sender, folder: archived.kind, subject: archived.subject, at: archived.occurredAt,
      body: bodyText(archived.text, archived.html), reason: event.reason,
      mailboxAt: archived.mailboxAt, dateHeader: archived.dateHeader, attachmentCount: archived.attachmentCount,
      attachmentDetails: archived.attachmentDetails,
    };
  }
  const archiveCandidates = await tx.mailFolderMessage.findMany({
    where: { userId, accountId, version: generation, occurredAt: event.occurredAt,
      kind: { in: ["inbox", "sent", "archive", "custom"] } },
    orderBy: { id: "asc" },
    take: 51,
    select: { id: true, kind: true, subject: true, occurredAt: true, text: true, html: true, messageId: true,
      sender: true, recipients: true, mailboxAt: true, dateHeader: true, attachmentCount: true, attachmentDetails: true },
  });
  const archiveMatches = archiveCandidates.length <= 50 ? archiveCandidates.filter((message) =>
    mailEvents(binding, message).some(({ fingerprint }) => fingerprint === event.fingerprint)) : [];
  if (archiveMatches.length === 1) {
    const [message] = archiveMatches;
    return {
      kind: "archive" as const, originalId: message.id, sender: message.sender, folder: message.kind, subject: message.subject, at: message.occurredAt,
      body: bodyText(message.text, message.html), reason: event.reason,
      mailboxAt: message.mailboxAt, dateHeader: message.dateHeader, attachmentCount: message.attachmentCount,
      attachmentDetails: message.attachmentDetails,
    };
  }
  const candidates = await inbox(Prisma.sql`m.received_at=${event.occurredAt}`);
  const matches = candidates.length <= 50 ? candidates.filter((message) => mailEvents(binding, {
    kind: "inbox", messageId: message.messageId, sender: message.fromAddress,
    recipients: { to: message.toAddress, cc: message.ccAddress },
    subject: message.subject || "", occurredAt: message.receivedAt,
    text: message.textContent ?? undefined, html: message.htmlContent ?? undefined,
  }).some(({ fingerprint }) => fingerprint === event.fingerprint)) : [];
  if (matches.length === 1) {
    const [message] = matches;
    return {
      kind: "inbox" as const, originalId: message.id, sender: message.fromAddress, folder: "inbox", subject: message.subject, at: message.receivedAt,
      body: bodyText(message.textContent, message.htmlContent), reason: event.reason,
      mailboxAt: message.deliveryAt, dateHeader: message.dateHeader, attachmentCount: message.attachmentCount,
      attachmentDetails: message.attachmentDetails,
    };
  }
  return {
    kind: "index" as const, subject: event.subject, at: event.occurredAt,
    body: null, reason: event.reason,
  };
}
