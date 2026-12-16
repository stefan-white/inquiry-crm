import { createHash } from "node:crypto";
import { directReplyId, mailServerDate } from "../src/lib/imap/client.ts";

export const maxReplyTargets = 24;
const fields = { id:true, folder:true, folderKey:true, kind:true, validity:true, uid:true, messageId:true,
  sender:true, subject:true, occurredAt:true, mailboxAt:true, recipients:true };
const hash = s => createHash("sha256").update(s).digest("hex");
const address = s => typeof s === "string" ? s.trim().toLowerCase() : "";
function sameAddresses(saved, current = []) {
  const list = xs => xs.map(x => address(x?.address)).sort();
  if (!Array.isArray(saved) || !Array.isArray(current) || saved.length !== current.length) return false;
  const remote = list(current);
  return list(saved).every((x,i) => x && x === remote[i]);
}

// Neither a subject match nor the last References entry proves a direct parent.
export function inspectReply(row, message) {
  const env = message?.envelope, saved = row.recipients;
  const internal = mailServerDate(message?.internalDate);
  const at = mailServerDate(env?.date) ?? internal;
  if (!env || !Buffer.isBuffer(message.headers) || !at || !saved || row.uid !== message.uid ||
      env.messageId !== row.messageId || env.subject !== row.subject ||
      +at !== +row.occurredAt || (row.mailboxAt && (!internal || +row.mailboxAt !== +internal)) ||
      env.from?.length !== 1 || !address(row.sender) || address(env.from[0].address) !== address(row.sender) ||
      !sameAddresses(saved.to, env.to) || !sameAddresses(saved.cc, env.cc) ||
      (row.kind === "sent" && (env.bcc?.length || saved.bccCount))) return { status:"source_pending" };

  const lines = message.headers.toString("latin1").split(/\r?\n\r?\n/,1)[0]
    .replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/).filter(Boolean);
  const values = name => lines.filter(line => line.toLowerCase().startsWith(name + ":"))
    .map(line => line.slice(name.length+1).trim());
  const ids = values("message-id"), parents = values("in-reply-to");
  if (ids.length !== 1 || ids[0] !== row.messageId || !directReplyId(ids[0]) ||
      lines.some(line => !/^(?:message-id|in-reply-to):/i.test(line))) return { status:"header_conflict" };
  if (!parents.length && !env.inReplyTo && !saved.inReplyTo) return { status:"no_direct_header" };
  const parent = parents.length === 1 && env.inReplyTo?.trim() && directReplyId(parents[0], env.inReplyTo);
  if (!parent || parent !== parents[0] || parent === row.messageId || saved.threadReply === false ||
      (saved.inReplyTo != null && saved.inReplyTo !== parent)) return { status:"header_conflict" };
  return saved.inReplyTo === parent ? { status:"unchanged" } : { status:"verified", parent };
}

export async function backfillReplyHeaders(db, client, box, ids, verifyOnly = true) {
  if (!ids.length || ids.length > maxReplyTargets || new Set(ids).size !== ids.length ||
      !ids.every(id => typeof id === "bigint" && id > 0n) || typeof verifyOnly !== "boolean") throw Error("scope");
  const where = { userId:box.userId, accountId:box.id, version:box.archiveGeneration };
  const rows = await db.mailFolderMessage.findMany({ where:{ ...where, id:{ in:ids } }, select:fields, orderBy:{ id:"asc" } });
  if (rows.length !== ids.length || rows.some(r => !["sent","inbox"].includes(r.kind) ||
      !r.folder || r.folderKey !== hash(r.folder) || r.uid <= 0 || r.validity <= 0n)) throw Error("scope");
  const plan = rows.some(r => r.kind === "sent") ? await db.collectionPlan.findFirst({
    where:{ accountId:box.id, userId:box.userId, enabled:true, connectionVersion:box.connectionVersion },
    select:{ sentFolder:true, sentValidity:true },
  }) : null;
  if (rows.some(r => r.kind === "sent" ? r.folder !== plan?.sentFolder || r.validity !== plan.sentValidity :
    r.folder.toUpperCase() !== "INBOX" || r.validity !== box.uidValidity)) throw Error("folder_changed");

  const results = [];
  for (const [folder, group] of Map.groupBy(rows, r => r.folder)) {
    const lock = await client.getMailboxLock(folder, { readOnly:true });
    try {
      const check = () => {
        if (client.mailbox?.readOnly !== true || client.mailbox.path !== folder ||
            group.some(r => r.validity !== client.mailbox.uidValidity)) throw Error("folder_changed");
      };
      check();
      const messages = await client.fetchAll(group.map(r => r.uid), {
        uid:true, envelope:true, internalDate:true, headers:["message-id","in-reply-to"],
      }, { uid:true });
      check();
      const matches = Map.groupBy(messages, m => m.uid);
      const evidence = r => {
        const hits = matches.get(r.uid);
        return inspectReply(r, hits?.length === 1 ? hits[0] : null);
      };
      if (verifyOnly) {
        for (const row of group) results.push({ id:String(row.id), status:evidence(row).status });
        continue;
      }
      const updated = await db.$transaction(async tx => {
        const held = await tx.$queryRaw`SELECT uid_validity AS epoch FROM mail_accounts WHERE id=${box.id}
          AND user_id=${box.userId} AND connection_version=${box.connectionVersion}
          AND archive_generation=${box.archiveGeneration} AND status=1 AND deleted_at IS NULL FOR UPDATE`;
        if (held.length !== 1) throw Error("account_changed");
        if (group.some(r => r.kind === "inbox" && r.validity !== held[0].epoch)) throw Error("folder_changed");
        if (group.some(r => r.kind === "sent")) {
          const found = await tx.$queryRaw`SELECT account_id FROM collection_plans WHERE account_id=${box.id}
            AND user_id=${box.userId} AND connection_version=${box.connectionVersion} AND enabled=1
            AND BINARY sent_folder=BINARY ${folder} AND sent_validity=${plan.sentValidity} FOR UPDATE`;
          if (found.length !== 1) throw Error("folder_changed");
        }
        const processed = [];
        for (const row of group) {
          await tx.$queryRaw`SELECT id FROM mail_folder_messages WHERE id=${row.id} AND user_id=${box.userId}
            AND account_id=${box.id} AND connection_version=${box.archiveGeneration} FOR UPDATE`;
          const current = await tx.mailFolderMessage.findFirst({ where:{ ...where, id:row.id }, select:fields });
          if (!current || current.folder !== folder || current.kind !== row.kind || current.folderKey !== row.folderKey ||
              current.validity !== row.validity || current.uid !== row.uid || current.messageId !== row.messageId)
            throw Error("account_changed");
          const { status, parent } = evidence(current);
          if (parent) {
            await tx.mailFolderMessage.update({ where:{ id:row.id },
              data:{ recipients:{ ...current.recipients, inReplyTo:parent, threadReply:true } } });
          }
          processed.push({ id:String(row.id), status:parent ? "updated" : status });
        }
        check();
        return processed;
      });
      results.push(...updated);
    } finally { lock.release(); }
  }
  return results;
}
