// Explicit operator-triggered historical sync; read-only IMAP, loopback CRM only.
// node --import tsx scripts/sync-mail-folders.mjs OWNER_ID ACCOUNT_ID [...]
import dotenv from "dotenv";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import { maintenanceGate, acquireProcessLock, checkExistingCollector, privateOperations } from "./operation-policy.mjs";
import { backfillArchiveAttachmentPreviews, copyArchivePreviewsToInbox, maxArchivePreviewTargets, remainingAttachments } from "./backfill-archive-attachment-previews.mjs";
import { backfillInboxEvidence, hasThreadReply, maxInboxEvidenceTargets, validInboxEvidenceUid, validInboxEvidenceValidity } from "./backfill-inbox-evidence.mjs";
import { readAttachmentPdf } from "./attachment-pdf-preview.mjs";
import { backfillReplyHeaders, maxReplyTargets } from "./backfill-reply-headers.mjs";
const loadApp = createRequire(import.meta.url);
dotenv.config({ path: [".env.local", ".env"], quiet: true });
import { createHash } from "node:crypto";
import { archiveSubject, parts, readBodies } from "./mail-archive-content.mjs";
const { prisma: db } = loadApp("../src/lib/prisma.ts");
const { createClient, mailServerDate, originalDateHeader } = loadApp("../src/lib/imap/client.ts");
const { describeArchiveAttachments, fetchArchiveAttachmentPreviews } = loadApp("../src/lib/imap/attachment-details.ts");
const { decrypt } = loadApp("../src/lib/crypto.ts");
const { persistFetchedMessages } = loadApp("../src/lib/imap/sync.ts");
const sha = (s) => createHash("sha256").update(s).digest("hex");
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const addresses = (xs) =>
  (xs || []).map((x) => ({ address: x.address || "", name: x.name || "" }));
export async function syncFolder(c, b, f, slice, readPdf) {
  const lock = await c.getMailboxLock(f.path, { readOnly: true });
  try {
    return await syncLockedFolder(c, b, f, slice, readPdf);
  } finally {
    lock.release();
  }
}

// The caller holds the read-only folder lock through UID validation and archival.
export async function syncLockedFolder(c, b, f, slice, readPdf = readAttachmentPdf) {
  const box = c.mailbox;
  if (!box?.uidValidity) throw Error("no_uidvalidity");
  const validity = box.uidValidity,
    folderKey = sha(f.path),
    base = {
      accountId: b.id,
      userId: b.userId,
      version: b.archiveGeneration,
      folderKey,
      validity,
    };
  const kind = (f.specialUse || "custom").replace(/^\\/, "").toLowerCase(),
    inbox = f.path.toUpperCase() === "INBOX";
  if (slice && validity !== slice.validity) throw Error("folder_changed");
  const uids = slice
    ? slice.uids
    : box.exists
      ? await c.search({ all: true }, { uid: true })
      : [];
  if (!Array.isArray(uids)) throw Error("search_failed");
  const present = new Set(
    (
      await db.mailFolderMessage.findMany({
        where: { ...base, ...(slice ? { uid: { in: uids } } : {}) },
        select: { uid: true },
      })
    ).map((x) => x.uid),
  );
  const refresh = new Set();
  if (inbox && !slice) {
    // The CRM inbox deduplicates by Message-ID. Two remote UIDs can legitimately share it.
    // Fetch their bodies independently so the historical folder keeps both originals.
    const repeated = await db.mailFolderMessage.groupBy({
      by: ["messageId"],
      where: base,
      having: { messageId: { _count: { gt: 1 } } },
    });
    if (repeated.length)
      for (const r of await db.mailFolderMessage.findMany({
        where: {
          ...base,
          messageId: { in: repeated.map((x) => x.messageId) },
        },
        select: { uid: true },
      }))
        refresh.add(r.uid);
  }
  const missing = uids.filter((uid) => !present.has(uid) || refresh.has(uid));
  if (!slice)
    console.log(
      "START",
      String(b.id),
      kind,
      uids.length,
      "missing",
      missing.length,
    );
  async function save(ms) {
    if (!ms.length) return;
    for (const message of ms) message.row.attachmentDetails =
      await fetchArchiveAttachmentPreviews(c, message.row.uid, message.attachments, readPdf);
    if (inbox) {
      const pending = ms
        .filter((m) => !m.existing)
        .map((m) => ({
          uid: m.row.uid,
          messageId: m.row.messageId,
          fromAddress: m.row.sender,
          fromName: m.name,
          toAddress: m.row.recipients.to,
          ccAddress: m.row.recipients.cc,
          subject: m.row.subject.slice(0, 1000),
          textContent: m.row.text,
          htmlContent: m.row.html,
          receivedAt: m.row.occurredAt,
          deliveryAt: m.row.mailboxAt,
          dateHeader: m.row.dateHeader,
          attachmentCount: m.row.attachmentCount,
          attachmentDetails: m.row.attachmentDetails,
          isThreadReply: m.row.recipients.threadReply,
        }));
      if (pending.length)
        await persistFetchedMessages({
          userId: b.userId,
          accountId: b.id,
          messages: pending,
          mailboxVersion: b.connectionVersion,
        });
    }
    await db.$transaction(async (tx) => {
      const held =
        await tx.$queryRaw`SELECT id FROM mail_accounts WHERE id=${b.id} AND user_id=${b.userId} AND connection_version=${b.connectionVersion} AND status=1 AND deleted_at IS NULL FOR UPDATE`;
      if (!held.length) throw Error("account_changed");
      await tx.mailFolderMessage.createMany({
        data: ms.map((m) => m.row),
        skipDuplicates: true,
      });
      for (const message of ms) {
        if (message.existing && message.row.attachmentDetails.some(detail => detail.status === "preview"))
          await copyArchivePreviewsToInbox(tx, b, message.row, { count: message.row.attachmentCount, details: message.row.attachmentDetails });
      }
      for (const { row } of ms)
        if (refresh.has(row.uid))
          await tx.mailFolderMessage.updateMany({
            where: { ...base, uid: row.uid },
            data: { text: row.text, html: row.html, mailboxAt: row.mailboxAt, dateHeader: row.dateHeader,
              attachmentCount: row.attachmentCount, attachmentDetails: row.attachmentDetails },
          });
    });
  }
  for (let off = 0; off < missing.length; off += 120) {
    const range = missing.slice(off, off + 120);
    const members = await c.fetchAll(
      range,
      { uid: true, envelope: true, bodyStructure: true, internalDate: true, headers: ["date", "references", "subject"] },
      { uid: true },
    );
    const meta = [];
    for (const m of members) {
      if (!m.envelope || !m.bodyStructure)
        throw Error("missing_envelope_or_structure");
      const e = m.envelope;
      const fallback = inbox
        ? b.email + "\0" + validity + "\0" + m.uid
        : [b.email, folderKey, validity, m.uid].join("\0");
      const raw = e.messageId || "generated-" + sha(fallback);
      const mid = raw.length <= 512 ? raw : "long-" + sha(raw);
      const mailboxAt = mailServerDate(m.internalDate);
      const date = mailServerDate(e.date) ?? mailboxAt;
      const attachments = describeArchiveAttachments(m.bodyStructure);
      const threadReply = hasThreadReply(e, m.headers);
      meta.push({
        parts: parts(m.bodyStructure),
        attachments,
        name: (e.from?.[0]?.name || "").slice(0, 255),
        row: {
          ...base,
          folder: f.path,
          kind: inbox ? "inbox" : kind,
          uid: m.uid,
          messageId: mid,
          subject: await archiveSubject(e.subject, m.headers),
          sender: (e.from?.[0]?.address || "").slice(0, 255),
          recipients: { to: addresses(e.to), cc: addresses(e.cc), threadReply,
            ...(kind === "sent" ? { bccCount: e.bcc?.length || 0 } : {}), ...(e.inReplyTo ? { inReplyTo: e.inReplyTo } : {}) },
          occurredAt: date || new Date(0),
          mailboxAt,
          dateHeader: m.headers ? originalDateHeader(m.headers) : null,
          attachmentCount: attachments.count,
          attachmentDetails: attachments.details,
          text: "",
          html: "",
        },
      });
    }
    const known = inbox
      ? await db.mailMessage.findMany({
          where: {
            accountId: b.id,
            userId: b.userId,
            messageId: { in: meta.map((m) => m.row.messageId) },
          },
          select: {
            uid: true,
            messageId: true,
            textContent: true,
            htmlContent: true,
            receivedAt: true,
            sourceArchiveGeneration: true,
            attachmentCount: true,
            attachmentDetails: true,
          },
        })
      : [];
    const byId = new Map(known.map((k) => [k.messageId, k]));
    const done = [],
      groups = new Map();
    for (const m of meta) {
      const prev = byId.get(m.row.messageId);
      if (prev && prev.uid === m.row.uid && !refresh.has(m.row.uid)) {
        m.existing = true;
        m.row.text = prev.textContent || "";
        m.row.html = prev.htmlContent || "";
        if (prev.sourceArchiveGeneration === b.archiveGeneration && +prev.receivedAt === +m.row.occurredAt &&
          prev.attachmentCount === m.row.attachmentCount && prev.attachmentCount > 0) {
          m.attachments = remainingAttachments(prev, m.attachments) ?? m.attachments;
        }
        done.push(m);
        continue;
      }
      if (!m.parts.length) {
        done.push(m);
        continue;
      }
      const key = m.parts.map((p) => p.key).join(",");
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(m);
    }
    for (let i = 0; i < done.length; i += 12)
      await save(done.slice(i, i + 12));
    for (const [key, g] of groups) {
      for (let i = 0; i < g.length; i += 30) {
        const slice = g.slice(i, i + 30);
        const bm = await c.fetchAll(
          slice.map((m) => m.row.uid),
          { uid: true, bodyParts: key.split(",") },
          { uid: true },
        );
        const byUid = new Map(bm.map((m) => [m.uid, m]));
        const ready = [];
        for (const m of slice) {
          if (!byUid.has(m.row.uid)) continue;
          Object.assign(m.row, await readBodies(m, byUid.get(m.row.uid)));
          ready.push(m);
        }
        for (let j = 0; j < ready.length; j += 10)
          await save(ready.slice(j, j + 10));
      }
    }
    if (off % 600 === 0 && off > 0)
      console.log("PROGRESS", String(b.id), kind, off, missing.length);
  }
  if (slice) {
    const matched = await db.mailFolderMessage.count({ where: { ...base, uid: { in: uids } } });
    if (matched !== new Set(uids).size) throw Error("archive_incomplete");
    return;
  }
  const finalUids = c.mailbox.exists
    ? await c.search({ all: true }, { uid: true })
    : [];
  if (!Array.isArray(finalUids) || c.mailbox.uidValidity !== validity)
    throw Error("folder_changed");
  const stored = new Set(
    (
      await db.mailFolderMessage.findMany({
        where: base,
        select: { uid: true },
      })
    ).map((r) => r.uid),
  );
  if (finalUids.some((uid) => !stored.has(uid)))
    throw Error("folder_changed");
  if (inbox) {
    const cursor = finalUids.reduce((a, v) => Math.max(a, v), 0);
    await db.mailAccount.updateMany({
      where: {
        id: b.id,
        userId: b.userId,
        connectionVersion: b.connectionVersion,
        uidValidity: b.uidValidity,
        lastSyncUid: b.lastSyncUid,
        deletedAt: null,
      },
      data: {
        lastSyncAt: new Date(),
        uidValidity: validity,
        lastSyncUid:
          validity === b.uidValidity
            ? Math.max(b.lastSyncUid, cursor)
            : cursor,
      },
    });
  }
  console.log("VERIFIED", String(b.id), kind, finalUids.length);
  return finalUids.length;
}
async function inspectFolders(client, box, folders, since) {
  const tasks = [];
  let remote = 0;
  let missingCount = 0;
  const byFolder = {};
  for (const folder of folders) {
    const lock = await client.getMailboxLock(folder.path, { readOnly: true });
    try {
      const validity = client.mailbox.uidValidity;
      if (!validity) throw Error("no_uidvalidity");
      const all = client.mailbox.exists
        ? await client.search(since ? { since } : { all: true }, { uid: true })
        : [];
      if (!Array.isArray(all)) throw Error("search_failed");
      const known = new Set((await db.mailFolderMessage.findMany({
        where: { accountId: box.id, userId: box.userId, version: box.archiveGeneration, folderKey: sha(folder.path), validity },
        select: { uid: true },
      })).map(row => row.uid));
      const missing = all.filter(uid => !known.has(uid));
      const kind = (folder.specialUse || "custom").replace(/^\\/, "").toLowerCase();
      remote += all.length;
      byFolder[kind] = (byFolder[kind] || 0) + all.length;
      missingCount += missing.length;
      for (let offset = 0; offset < missing.length; offset += 120)
        tasks.push({ f: folder, validity, uids: missing.slice(offset, offset + 120) });
    } finally {
      lock.release();
    }
  }
  return { tasks, remote, missing: missingCount, byFolder };
}

async function sync(b, verifyOnly = false, slots = 3, since = null, attachmentIds = [], inboxEvidence = null, replyIds = []) {
  const client = () =>
    createClient({
      host: b.imapHost,
      port: b.imapPort,
      secure: b.imapSecure === 1,
      user: b.email,
      password: decrypt(b.password),
    });
  const c = await client();
  const clients = [c];
  let abort = false;
  try {
    await c.connect();
    if (replyIds.length) {
      const results = await backfillReplyHeaders(db, c, b, replyIds, verifyOnly);
      console.log(JSON.stringify({ account:String(b.id), verifyOnly, results }));
      return results.every(r => ["verified","unchanged","no_direct_header","updated"].includes(r.status));
    }
    if (inboxEvidence) {
      const results = await backfillInboxEvidence(db, c, b, inboxEvidence.validity, inboxEvidence.uids);
      console.log(JSON.stringify({ account: String(b.id), uidValidity: String(inboxEvidence.validity), results }));
      return results.every(result => result.status === "updated" || result.status === "unchanged");
    }
    if (attachmentIds.length) {
      const results = await backfillArchiveAttachmentPreviews(db, c, b, attachmentIds);
      console.log(JSON.stringify({ account: String(b.id), results }));
      return results.every(result => result.status === "updated" || result.status === "unchanged");
    }
    const listed = (await c.list()).filter(folder => !folder.flags.has("\\Noselect"));
    const folders = since ? listed.filter(folder => folder.path.toUpperCase() === "INBOX" || folder.specialUse === "\\Sent") : listed;
    if (since && (!folders.some(folder => folder.path.toUpperCase() === "INBOX") ||
      !folders.some(folder => folder.specialUse === "\\Sent"))) throw Error("missing_correspondence_folder");
    const { tasks, remote, missing: n, byFolder } = await inspectFolders(c, b, folders, since);
    if (verifyOnly) {
      console.log(
        JSON.stringify({
          account: String(b.id),
          folders: folders.length,
          remote,
          missing: n,
          byFolder,
          ...(since && { since: since.toISOString().slice(0, 10) }),
        }),
      );
      return n === 0;
    }
    const count = n > 1200 ? slots : n > 120 ? Math.min(slots, 2) : 1;
    // Keep concurrent memory bounded; never mix two select/fetch operations on one IMAP connection.
    for (let i = 1; i < count; i++) {
      const extra = await client();
      try {
        await extra.connect();
        clients.push(extra);
      } catch {
        extra.close();
        break;
      }
    }
    console.log("PENDING", String(b.id), n, "lanes", clients.length);
    let advanced = 0;
    const results = await Promise.allSettled(
      clients.map(async (conn) => {
        while (tasks.length && !abort) {
          const task = tasks.shift();
          try {
            await syncFolder(conn, b, task.f, task);
            advanced += task.uids.length;
            if (advanced % 600 < task.uids.length)
              console.log("PROGRESS", String(b.id), advanced, n);
          } catch (e) {
            abort = true;
            throw e;
          }
        }
      }),
    );
    const failed = results.find((r) => r.status === "rejected");
    if (failed) throw failed.reason;
    if (since) {
      const result = await inspectFolders(c, b, folders, since);
      if (result.missing) throw Error("folder_changed");
      console.log(JSON.stringify({ account: String(b.id), since: since.toISOString().slice(0, 10),
        remote: result.remote, missing: result.missing, byFolder: result.byFolder }));
      return true;
    }
    let total = 0;
    for (const f of folders) total += await syncFolder(c, b, f);
    console.log("ACCOUNT_VERIFIED", String(b.id), folders.length, total);
    return true;
  } finally {
    for (const item of clients) item.close();
  }
}
async function main() {
  const args = process.argv.slice(2);
  const verifyOnly = args[0] === "--verify-only";
  if (verifyOnly) args.shift();
  const attachmentMode = args[0] === "--attachment-previews";
  const inboxEvidenceMode = args[0] === "--inbox-evidence";
  const replyMode = args[0] === "--archive-reply-headers";
  if (attachmentMode || inboxEvidenceMode || replyMode) args.shift();
  let day;
  let since = null;
  if (args[0] === "--personal-correspondence-since") {
    day = args[1] ?? "";
    since = new Date(day + "T12:00:00Z");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(+since) || since.toISOString().slice(0, 10) !== day)
      throw Error("scope");
    args.splice(0, 2);
  }
  if (
    !["127.0.0.1", "localhost"].includes(
      new URL(process.env.DATABASE_URL).hostname,
    ) ||
    (since ? args.length !== 2 : args.length < 2) ||
    (replyMode && (since || args.length < 3 || args.length > maxReplyTargets + 2)) ||
    (attachmentMode && (verifyOnly || since || args.length < 3 || args.length > maxArchivePreviewTargets + 2)) ||
    (inboxEvidenceMode && (verifyOnly || since || args.length < 4 || args.length > maxInboxEvidenceTargets + 3)) ||
    args.some((s) => !/^[1-9]\d*$/.test(s))
  )
    throw Error("scope");
  const accountsArgs = attachmentMode || inboxEvidenceMode || replyMode ? args.slice(0, 2) : args;
  const replyIds = replyMode ? args.slice(2).map(BigInt) : [];
  if (new Set(replyIds).size !== replyIds.length) throw Error("scope");
  const attachmentArgs = attachmentMode ? args.slice(2) : [];
  const [userId, ...ids] = accountsArgs.map(BigInt);
  const attachmentIds = attachmentArgs.map(BigInt);
  if (new Set(attachmentIds).size !== attachmentIds.length) throw Error("scope");
  const inboxEvidence = inboxEvidenceMode ? { validity: BigInt(args[2]), uids: args.slice(3).map(Number) } : null;
  if (inboxEvidence && (!validInboxEvidenceValidity(inboxEvidence.validity) || !inboxEvidence.uids.every(validInboxEvidenceUid) ||
      new Set(inboxEvidence.uids).size !== inboxEvidence.uids.length)) throw Error("scope");
  const release = await maintenanceGate("historical-sync", { details: { accounts: accountsArgs, verifyOnly,
    ...(attachmentMode && { attachmentArchiveIds: attachmentArgs }),
    ...(replyMode && { replyArchiveIds: args.slice(2) }),
    ...(inboxEvidence && { inboxEvidence: { uidValidity: args[2], uids: inboxEvidence.uids } }),
    ...(since && { personalCorrespondenceSince: day }) } });
  if (!release) return;
  let collectorRelease;
  try {
  collectorRelease = acquireProcessLock(join(privateOperations, "collector.sqlite"));
  checkExistingCollector();
  const accounts = await db.mailAccount.findMany({
    where: { id: { in: ids }, userId, status: 1, deletedAt: null },
  });
  if (accounts.length !== ids.length) throw Error("scope");
  if (since) {
    const user = await db.user.findFirst({ where: { id: userId, role: "user", teamRole: "sales", status: 1, deletedAt: null },
      select: { email: true } });
    if (!user || user.email.trim().toLowerCase() !== accounts[0].email.trim().toLowerCase()) throw Error("scope");
  }
  const results = await Promise.all(
    accounts.map(async (b) => {
      for (let i = 0; i < 4; i++) {
        try {
          return await sync(
            b,
            verifyOnly,
            Math.min(5, Math.max(1, Math.floor(10 / accounts.length))),
            since,
            attachmentIds,
            inboxEvidence,
            replyIds,
          );
        } catch (e) {
          console.error(
            "RETRY",
            String(b.id),
            i + 1,
            e.code || e.name,
            String(e.message).match(
              /^(missing_\w+|folder_changed|account_changed|search_failed|no_uidvalidity)$/,
            )?.[1] || "transport_or_storage",
          );
          if (e.authenticationFailed) break;
          await delay(1000 * (i + 1));
        }
      }
      return false;
    }),
  );
  if (!results.every(Boolean)) process.exitCode = 1;
  } finally { collectorRelease?.(); release(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main()
    .catch(() => {
      console.error("Sync could not start. Check explicit local scope.");
      process.exitCode = 1;
    })
    .finally(() => db.$disconnect());
