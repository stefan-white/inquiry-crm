import { createHash } from "node:crypto";
import { describeArchiveAttachments, fetchArchiveAttachmentPreviews, isPdfAttachment, storedAttachmentDetails } from "../src/lib/imap/attachment-details.ts";
import { mailServerDate } from "../src/lib/imap/client.ts";
import { readAttachmentPdf } from "./attachment-pdf-preview.mjs";
import { canonical } from "./operation-policy.mjs";

const unattended = new Set(["not_fetched", "fetch_failed"]);
export const maxArchivePreviewTargets = 24;

export function remainingAttachments(previous, current) {
  if (previous.attachmentCount !== null && previous.attachmentCount !== current.count) return null;
  const details = storedAttachmentDetails(previous.attachmentDetails);
  if (previous.attachmentDetails === null) return current;
  if (!Array.isArray(previous.attachmentDetails) || previous.attachmentDetails.length !== details.length ||
      details.length !== current.details.length || details.some((item, index) =>
    item.name !== current.details[index].name || item.mime !== current.details[index].mime)) return null;
  return { ...current, details: current.details.map((item, index) => {
    const recorded = details[index];
    if (recorded.status === "unsupported" && isPdfAttachment(recorded) && item.status !== "unsupported") return item;
    if (!unattended.has(recorded.status) || item.status === "not_fetched") return recorded;
    return item;
  }) };
}

function matchesPhysicalMessage(archived, message) {
  const mailboxAt = mailServerDate(message?.internalDate);
  const date = mailServerDate(message?.envelope?.date) ?? mailboxAt;
  const envelope = message?.envelope;
  return message?.uid === archived.uid && envelope?.messageId === archived.messageId &&
    envelope?.from?.length === 1 && envelope.from[0].address?.trim().toLowerCase() === archived.sender.trim().toLowerCase() &&
    !!date && +date === +archived.occurredAt && (!archived.mailboxAt || (mailboxAt && +mailboxAt === +archived.mailboxAt));
}

export async function copyArchivePreviewsToInbox(tx, box, row, archive) {
  if (row.kind !== "inbox" || !row.mailboxAt) return false;
  const inbox = await tx.mailMessage.findFirst({
    where: {
      userId: box.userId, accountId: box.id, sourceArchiveGeneration: box.archiveGeneration,
      uid: row.uid, messageId: row.messageId, fromAddress: row.sender, receivedAt: row.occurredAt, deliveryAt: row.mailboxAt,
      deletedAt: null,
    },
    select: { id: true, attachmentCount: true, attachmentDetails: true, updatedAt: true },
  });
  const update = inbox ? remainingAttachments(inbox, archive) : null;
  if (!inbox || !update || (inbox.attachmentCount === update.count &&
      canonical(inbox.attachmentDetails) === canonical(update.details))) return false;
  await tx.mailMessage.update({ where: { id: inbox.id },
    data: { attachmentCount: update.count, attachmentDetails: update.details, updatedAt: inbox.updatedAt } });
  return true;
}

export async function backfillArchiveAttachmentPreviews(db, client, box, ids, readPdf = readAttachmentPdf) {
  if (!ids.length || ids.length > maxArchivePreviewTargets || new Set(ids).size !== ids.length) throw Error("scope");
  const where = { userId: box.userId, accountId: box.id, version: box.archiveGeneration };
  const rows = await db.mailFolderMessage.findMany({
    where: { ...where, id: { in: ids } },
    select: {
      id: true, folder: true, folderKey: true, kind: true, validity: true, uid: true, messageId: true, sender: true,
      mailboxAt: true, occurredAt: true, attachmentCount: true, attachmentDetails: true,
    },
  });
  if (rows.length !== ids.length) throw Error("scope");
  const results = [];
  for (const [folder, group] of Map.groupBy(rows, row => row.folder)) {
    const folderKey = createHash("sha256").update(folder).digest("hex");
    const lock = await client.getMailboxLock(folder, { readOnly: true });
    try {
      const validity = client.mailbox?.uidValidity;
      const eligible = group.filter(row => row.folderKey === folderKey && row.validity === validity);
      const remote = eligible.length ? await client.fetchAll(eligible.map(row => row.uid),
        { uid: true, envelope: true, internalDate: true, bodyStructure: true }, { uid: true }) : [];
      const messages = Map.groupBy(remote, message => message.uid);
      for (const row of group) {
        const copies = row.folderKey === folderKey && row.validity === validity ? messages.get(row.uid) : null;
        const message = copies?.length === 1 ? copies[0] : null;
        const result = { id: String(row.id), status: "source_pending" };
        results.push(result);
        if (!message?.bodyStructure || !matchesPhysicalMessage(row, message)) continue;
        const manifest = remainingAttachments(row, describeArchiveAttachments(message.bodyStructure));
        if (!manifest) {
          result.status = "attachment_mismatch";
          continue;
        }
        const details = await fetchArchiveAttachmentPreviews(client, row.uid, manifest, readPdf);
        if (client.mailbox?.uidValidity !== validity) throw Error("folder_changed");
        const status = await db.$transaction(async tx => {
          const held = await tx.$queryRaw`SELECT id FROM mail_accounts WHERE id=${box.id} AND user_id=${box.userId}
            AND connection_version=${box.connectionVersion} AND archive_generation=${box.archiveGeneration}
            AND status=1 AND deleted_at IS NULL FOR UPDATE`;
          if (!held.length) throw Error("account_changed");
          const current = await tx.mailFolderMessage.findFirst({ where: { ...where, id: row.id },
            select: { attachmentCount: true, attachmentDetails: true } });
          if (!current) throw Error("account_changed");
          const update = remainingAttachments(current, { ...manifest, details });
          if (!update) return "attachment_mismatch";
          const data = { attachmentCount: update.count, attachmentDetails: update.details };
          const changed = canonical(current) !== canonical(data);
          if (changed) await tx.mailFolderMessage.update({ where: { id: row.id }, data });
          const inboxUpdated = await copyArchivePreviewsToInbox(tx, box, row, update);
          return changed || inboxUpdated ? "updated" : "unchanged";
        });
        result.status = status !== "attachment_mismatch" && details.some(detail => detail.status === "fetch_failed")
          ? "fetch_pending" : status;
      }
    } finally {
      lock.release();
    }
  }
  return results;
}
