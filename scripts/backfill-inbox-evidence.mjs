import { describeArchiveAttachments } from "../src/lib/imap/attachment-details.ts";
import { mailServerDate } from "../src/lib/imap/client.ts";
import { remainingAttachments } from "./backfill-archive-attachment-previews.mjs";
import { canonical } from "./operation-policy.mjs";

export const maxInboxEvidenceTargets = 24;
export const validInboxEvidenceUid = uid => Number.isInteger(uid) && uid > 0 && uid <= 0xffffffff;
export const validInboxEvidenceValidity = validity => validity > 0n && validity <= 0xffffffffn;

export function hasThreadReply(envelope, headers) {
  return Boolean(envelope.inReplyTo?.trim()) || /^References:(?:[ \t]+|\r?\n[ \t]+)*\S/im.test(headers?.toString("latin1") ?? "");
}

async function fillInboxRow(tx, box, uid, message) {
  const envelope = message?.envelope;
  const messageId = envelope?.messageId;
  const sender = envelope?.from?.length === 1 ? envelope.from[0].address?.trim().toLowerCase() : null;
  const receivedAt = mailServerDate(envelope?.date) ?? mailServerDate(message?.internalDate);
  if (!messageId || !sender || !receivedAt || !message.bodyStructure ||
      (!envelope.inReplyTo?.trim() && !Buffer.isBuffer(message.headers))) return "source_pending";

  const [locked] = await tx.$queryRaw`SELECT id FROM mail_messages
    WHERE account_id=${box.id} AND user_id=${box.userId} AND uid=${uid}
      AND message_id=${messageId} AND deleted_at IS NULL FOR UPDATE`;
  if (!locked) return "source_pending";
  const row = await tx.mailMessage.findUniqueOrThrow({ where: { id: locked.id }, select: {
    id: true, messageId: true, fromAddress: true, receivedAt: true, sourceArchiveGeneration: true,
    attachmentCount: true, attachmentDetails: true, isThreadReply: true, updatedAt: true,
  } });
  if (row.messageId !== messageId || row.fromAddress.trim().toLowerCase() !== sender ||
      +row.receivedAt !== +receivedAt ||
      (row.sourceArchiveGeneration !== null && row.sourceArchiveGeneration !== box.archiveGeneration)) return "source_pending";

  const attachments = remainingAttachments(row, describeArchiveAttachments(message.bodyStructure));
  const isThreadReply = hasThreadReply(envelope, message.headers);
  if (!attachments || (row.isThreadReply !== null && row.isThreadReply !== isThreadReply)) return "metadata_conflict";
  if (row.attachmentCount === attachments.count && canonical(row.attachmentDetails) === canonical(attachments.details) &&
      row.isThreadReply === isThreadReply) return "unchanged";
  await tx.mailMessage.update({ where: { id: row.id }, data: {
    attachmentCount: attachments.count, attachmentDetails: attachments.details, isThreadReply, updatedAt: row.updatedAt,
  } });
  return "updated";
}

export async function backfillInboxEvidence(db, client, box, validity, uids) {
  if (!validInboxEvidenceValidity(validity) || !uids.length || uids.length > maxInboxEvidenceTargets ||
      new Set(uids).size !== uids.length || !uids.every(validInboxEvidenceUid)) throw Error("scope");
  if (box.uidValidity !== validity) throw Error("folder_changed");

  const lock = await client.getMailboxLock("INBOX", { readOnly: true });
  try {
    if (client.mailbox?.uidValidity !== validity) throw Error("folder_changed");
    const remote = await client.fetchAll(uids,
      { uid: true, envelope: true, internalDate: true, bodyStructure: true, headers: ["references"] }, { uid: true });
    if (client.mailbox?.uidValidity !== validity) throw Error("folder_changed");
    const byUid = Map.groupBy(remote, message => message.uid);
    return await db.$transaction(async tx => {
      const held = await tx.$queryRaw`SELECT id FROM mail_accounts WHERE id=${box.id} AND user_id=${box.userId}
        AND connection_version=${box.connectionVersion} AND archive_generation=${box.archiveGeneration}
        AND uid_validity=${validity} AND status=1 AND deleted_at IS NULL FOR UPDATE`;
      if (!held.length) throw Error("account_changed");
      const results = [];
      for (const uid of uids) {
        const copies = byUid.get(uid);
        const status = copies?.length === 1 ? await fillInboxRow(tx, box, uid, copies[0]) : "source_pending";
        results.push({ uid, status });
      }
      return results;
    });
  } finally {
    lock.release();
  }
}
