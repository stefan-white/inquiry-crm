import { type Envelope, normalize, recordAndAdvance } from "../customers/timeline";
import { errorCategory } from "@/lib/safe-log";
import { createClient, directReplyId, fetchNewMessages } from "./client";
import { createHash } from "node:crypto";
import type { CollectionPlan, MailAccount } from "@/generated/prisma/client";
import { decrypt, decryptWithMetadata, encrypt } from "@/lib/crypto";
import { buildMailRuleReviewData, inboxEvidence, mailEvents, normalizeMailSubject } from "@/lib/customer-mail/classify";
import { createFirstContactTasks } from "../customer-mail/first-contact-intake";
import { currentInbox } from "../customer-mail/store";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";

type SyncStatus = "queued" | "running" | "success" | "failed";

function activeMailJob(status: string | undefined) {
  return status === "queued" || status === "running";
}

const QUEUE_TIMEOUT = 10 * 60 * 1000;
const inboxFolderKey = createHash("sha256").update("INBOX").digest("hex");

const RUN_TIMEOUT = 45 * 60 * 1000;

const day = 86400_000,
  batch = 50;

export type SentArchiver = (
  client: Awaited<ReturnType<typeof createClient>>, box: MailAccount,
  folder: { path: string; specialUse?: string }, slice: { validity: bigint; uids: number[] }
) => Promise<unknown>;

export async function syncCustomerHistory(plan: CollectionPlan, box: MailAccount, archiveSent: SentArchiver) {
  const since = new Date(Date.now() - 30 * day);
  if (plan.replayAt <= new Date()) {
    const reset = await prisma.collectionPlan.updateMany({
      where: { accountId: box.id, enabled: true, claim: plan.claim },
      data: {
        inboxAfter: BigInt(0),
        sentValidity: null,
        sentAfter: 0,
        replayAt: new Date(Date.now() + day),
      },
    });
    if (!reset.count) return;
    plan = { ...plan, inboxAfter: BigInt(0), sentValidity: null, sentAfter: 0 };
  }
  const inbox = await prisma.$queryRaw<{
    id: bigint; messageId: string; customerId: bigint | null; fromAddress: string; receivedAt: Date; subject: string | null;
  }[]>`
    SELECT m.id,m.message_id AS messageId,m.customer_id AS customerId,m.from_address AS fromAddress,
      m.received_at AS receivedAt,m.subject FROM mail_messages m
    JOIN mail_accounts b ON b.id=m.account_id AND b.user_id=m.user_id AND b.deleted_at IS NULL
    WHERE m.account_id=${box.id} AND m.user_id=${box.userId} AND b.archive_generation=${box.archiveGeneration}
      AND m.id>${plan.inboxAfter} AND m.received_at>=${since} AND ${Prisma.raw(currentInbox)}
    ORDER BY m.id LIMIT ${batch}`;
  if (inbox.length)
    await recordAndAdvance(
      plan,
      box,
      "in",
      inbox.map((m) => ({
        localId: m.id,
        key: m.messageId,
        peer: m.fromAddress,
        at: m.receivedAt,
        subject: m.subject ?? "",
        customerId: m.customerId,
      })),
      { inboxAfter: inbox[inbox.length - 1].id },
    );
  const client = await createClient({
    host: box.imapHost,
    port: box.imapPort,
    secure: !!box.imapSecure,
    user: box.email,
    password: decrypt(box.password),
  });
  try {
    await client.connect();
    const folders = await client.list();
    const sent = folders.find((f) => f.specialUse === "\\Sent");
    if (!sent) {
      await recordAndAdvance(plan, box, "out", [], { sentStatus: "missing" });
      return inbox.length === batch;
    }
    const lock = await client.getMailboxLock(sent.path, { readOnly: true });
    try {
      const mailbox = client.mailbox;
      if (!mailbox || !mailbox.uidValidity || !mailbox.uidNext) throw Error("sent cursor unavailable");
      const validity = mailbox.uidValidity,
        end = mailbox.uidNext - 1;
      let ids: number[];
      let next: number;
      if (plan.sentValidity !== validity || plan.sentFolder !== sent.path) {
        const found = await client.search({ since }, { uid: true });
        if (found === false) throw Error("sent search failed");
        ids = found.sort((a, b) => a - b).slice(0, batch);
        next = found.length > batch ? ids[ids.length - 1] : end;
      } else {
        next = Math.min(end, plan.sentAfter + batch);
        ids = Array.from({ length: Math.max(0, next - plan.sentAfter) }, (_, i) => plan.sentAfter + i + 1);
      }
      const seenUids: number[] = [];
      const rows: Envelope[] = [];
      const indexed: { uid: number; messageId: string; events: ReturnType<typeof mailEvents> }[] = [];
      if (ids.length)
        for await (const m of client.fetch(ids, { uid: true, envelope: true, internalDate: true }, { uid: true })) {
          seenUids.push(m.uid);
          const env = m.envelope;
          if (!env) throw Error("sent envelope unavailable");
          const from = env.from?.[0]?.address;
          const to = [...new Set((env.to ?? []).map((v) => normalize(v.address ?? "")).filter(Boolean))];
          const at = new Date(m.internalDate ?? env.date ?? 0);
          if (at >= since && !env.bcc?.length) {
            const messageId = env.messageId || [sent.path, validity, m.uid].join(":");
            const items = mailEvents(box, {
              kind: "sent",
              sender: from ?? "",
              subject: env.subject ?? "",
              messageId,
              recipients: { to: env.to, cc: env.cc, inReplyTo: env.inReplyTo },
              occurredAt: env.date ?? at,
            });
            if (items.length) indexed.push({ uid: m.uid, messageId, events: items });
          }
          if (
            !from ||
            normalize(from) !== normalize(box.email) ||
            to.length !== 1 ||
            env.cc?.length ||
            env.bcc?.length ||
            !(at >= since)
          )
            continue;
          rows.push({
            key: env.messageId || [sent.path, validity, m.uid].join(":"),
            at,
            peer: to[0],
            subject: env.subject ?? "",
          });
        }
      if (seenUids.length) {
        await archiveSent(client, box, sent, { validity, uids: seenUids });
      }
      const savedOriginals = indexed.length ? await prisma.mailFolderMessage.findMany({
        where: { accountId: box.id, userId: box.userId, version: box.archiveGeneration, folder: sent.path,
          validity, uid: { in: indexed.map((row) => row.uid) }, kind: "sent" },
        select: { id: true, uid: true, messageId: true, occurredAt: true },
      }) : [];
      const savedByUid = new Map(savedOriginals.map((row) => [row.uid, row]));
      const sentEvidence = indexed.flatMap(({ uid, messageId, events }) => {
        const saved = savedByUid.get(uid);
        return events.map((event) => ({ ...event, archiveId: saved?.messageId === messageId &&
          +saved.occurredAt === +event.occurredAt ? saved.id : null }));
      });
      await recordAndAdvance(
        plan,
        box,
        "out",
        rows,
        {
          sentStatus: "ok",
          sentFolder: sent.path,
          sentValidity: validity,
          sentAfter: next,
        },
        sentEvidence,
      );
      return inbox.length === batch || next < end;
    } finally {
      lock.release();
    }
  } finally {
    client.close();
  }
}

type SyncType = "incremental" | "full";

const JOB_HEARTBEAT_INTERVAL_MS = 30 * 1000;

interface SerializedMailSyncJob {
  id: string;
  userId: string;
  accountId: string;
  accountEmail: string | null;
  syncType: SyncType;
  fetchMode: "initial" | "incremental" | null;
  status: SyncStatus;
  progressPercent: number;
  totalMessages: number;
  processedMessages: number;
  fetchedCount: number;
  savedCount: number;
  deduplicatedCount: number;
  lastSeenUid: number;
  statusText: string | null;
  errorMessage: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

function toSafePercent(processed: number, total: number) {
  if (total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((processed / total) * 100)));
}

type CollectionFence = { userId: bigint; accountId: bigint; version: number; claim: string };

async function requireCollection(tx: Pick<typeof prisma, "$queryRaw">, f: CollectionFence) {
  const held = await tx.$queryRaw<
    { id: bigint }[]
  >`SELECT b.id FROM mail_accounts b JOIN collection_plans p ON p.account_id=b.id
    JOIN users u ON u.id=b.user_id WHERE b.id=${f.accountId} AND b.user_id=${f.userId} AND b.status=1 AND b.deleted_at IS NULL
    AND u.status=1 AND u.deleted_at IS NULL AND b.connection_version=${f.version} AND p.connection_version=b.connection_version
    AND p.enabled=1 AND p.claim=${f.claim} FOR UPDATE`;
  if (!held.length) throw Error("自动收集已暂停或邮箱连接已变更");
}

export async function persistFetchedMessages(params: {
  userId: bigint;
  accountId: bigint;
  fence?: CollectionFence;
  mailboxVersion?: number;
  incrementalIntake?: boolean;
  archiveInbox?: { validity: bigint; previousValidity: bigint | null };
  messages: Awaited<ReturnType<typeof fetchNewMessages>>["messages"];
}) {
  const { userId, accountId, messages } = params;
  if (messages.length === 0) {
    return { savedCount: 0, deduplicatedCount: 0 };
  }

  const messageIds = messages.map((item) => item.messageId);
  // Commit message and initial rule together: a crash must not leave an invisible inquiry.
  return prisma.$transaction(
    async (tx) => {
      if (params.fence) await requireCollection(tx, params.fence);
      else if (params.mailboxVersion !== undefined) {
        const held = await tx.$queryRaw<
          { id: bigint }[]
        >`SELECT id FROM mail_accounts WHERE id=${accountId} AND user_id=${userId} AND connection_version=${params.mailboxVersion} AND deleted_at IS NULL FOR UPDATE`;
        if (!held.length) throw Error("邮箱配置已变化，请重试");
      }
      const version = params.fence?.version ?? params.mailboxVersion;
      const box = await tx.mailAccount.findFirst({
        where: { id: accountId, userId, deletedAt: null, connectionVersion: version },
        select: { id: true, userId: true, email: true, archiveGeneration: true, status: true, uidValidity: true },
      });
      const prior = params.incrementalIntake ? new Set((await tx.mailMessage.findMany({
        where: { userId, accountId, messageId: { in: messageIds } }, select: { messageId: true },
      })).map(m => m.messageId)) : null;
      const inserted = await tx.mailMessage.createMany({
        data: messages.map((msg) => ({
          userId,
          accountId,
          messageId: msg.messageId,
          uid: msg.uid,
          isRead: msg.isRead ?? 0,
          fromAddress: msg.fromAddress,
          fromName: msg.fromName,
          toAddress: msg.toAddress,
          ccAddress: msg.ccAddress,
          subject: msg.subject.slice(0, 1000),
          normalizedSubject: normalizeMailSubject(msg.subject),
          textContent: msg.textContent,
          htmlContent: msg.htmlContent,
          receivedAt: msg.receivedAt,
          deliveryAt: msg.deliveryAt,
          dateHeader: msg.dateHeader,
          attachmentCount: msg.attachmentCount,
          attachmentDetails: msg.attachmentDetails,
          isThreadReply: msg.isThreadReply,
          sourceArchiveGeneration: version === undefined ? null : box?.archiveGeneration,
        })),
        skipDuplicates: true,
      });

      // The inbox deduplicates by Message-ID. The archive must keep each physical UID,
      // including a second copy, in the same transaction before advancing the cursor.
      if (params.archiveInbox) {
        const { validity, previousValidity } = params.archiveInbox;
        if (!box || box.status !== 1 || version === undefined || validity <= BigInt(0) || previousValidity !== box.uidValidity)
          throw Error("收件邮箱或游标已变化，保留原增量游标");
        const binding = { userId, accountId, version: box.archiveGeneration, folderKey: inboxFolderKey, validity };
        const expected = new Map(messages.map(m => [m.uid, m.messageId]));
        if (expected.size !== messages.length || messages.some(m => !Number.isSafeInteger(m.uid) || m.uid <= 0))
          throw Error("收件 UID 无效，保留原增量游标");
        await tx.mailFolderMessage.createMany({
          data: messages.map(m => {
            const parent = directReplyId(m.inReplyTo);
            return {
              ...binding, folder: "INBOX", kind: "inbox", uid: m.uid, messageId: m.messageId,
              subject: m.subject, sender: m.fromAddress,
              recipients: { to: m.toAddress, cc: m.ccAddress, threadReply: !!m.isThreadReply || !!parent,
                ...(parent ? { inReplyTo: parent } : {}) },
              occurredAt: m.receivedAt, mailboxAt: m.deliveryAt, dateHeader: m.dateHeader,
              attachmentCount: m.attachmentCount, attachmentDetails: m.attachmentDetails,
              text: m.textContent, html: m.htmlContent,
            };
          }),
          skipDuplicates: true,
        });
        const stored = await tx.mailFolderMessage.findMany({
          where: { ...binding, kind: "inbox", uid: { in: [...expected.keys()] } },
          select: { uid: true, messageId: true },
        });
        if (stored.length !== expected.size || stored.some(row => expected.get(row.uid) !== row.messageId))
          throw Error("收件原件与 UID 不一致，保留原增量游标");
      }
      const intake: { messageId: string; soleRecipient: string | null; event: NonNullable<ReturnType<typeof inboxEvidence>> }[] = [];
      if (box) {
        const data = messages.flatMap((m) => {
          const fresh = prior && !prior.has(m.messageId);
          const e = inboxEvidence(box, {
            kind: "inbox",
            sender: m.fromAddress,
            subject: m.subject,
            text: m.textContent,
            html: m.htmlContent,
            messageId: m.messageId,
            occurredAt: m.receivedAt,
            recipients: { to: m.toAddress, cc: m.ccAddress },
          }, fresh ? m.isThreadReply : undefined);
          if (e?.type === "inquiry" && fresh) {
            const soleRecipient = m.toAddress.length === 1 && m.ccAddress.length === 0 ? normalize(m.toAddress[0].address) : null;
            intake.push({ messageId: m.messageId, event: e, soleRecipient });
          }
          return e ? [e] : [];
        });
        if (data.length) await tx.inquiryMailEvent.createMany({ data, skipDuplicates: true });
      }
      const savedMessages = await tx.mailMessage.findMany({
        where: {
          userId,
          accountId,
          messageId: { in: messageIds },
          deletedAt: null,
        },
        select: {
          id: true,
          messageId: true,
          fromAddress: true,
          fromName: true,
          subject: true,
          textContent: true,
          receivedAt: true,
          htmlContent: true,
          customerId: true,
        },
      });

      if (box && intake.length) await createFirstContactTasks(tx, box, intake, savedMessages);
      const reviewed = await tx.mailRuleReview.findMany({
        where: { messageId: { in: savedMessages.map((m) => m.id) } },
        select: { messageId: true },
      });
      const known = new Set(reviewed.map((r) => r.messageId));
      const missing = savedMessages.filter((m) => !known.has(m.id));
      if (missing.length)
        await tx.mailRuleReview.createMany({
          data: missing.map((msg) =>
            buildMailRuleReviewData({ ...msg, customerId: msg.customerId?.toString() ?? null }, userId, msg.id),
          ),
          skipDuplicates: true,
        });
      return {
        savedCount: inserted.count,
        deduplicatedCount: messages.length - inserted.count,
      };
    },
    { timeout: 30000 },
  );
}

async function updateJob(jobId: bigint, data: Parameters<typeof prisma.mailSyncJob.update>[0]["data"]) {
  const update = await prisma.mailSyncJob.updateMany({
    where: { id: jobId, status: "running" },
    data,
  });
  if (!update.count) throw new Error("任务已结束");
}

async function executeMailSyncJob(jobId: bigint) {
  // The DB claim also coordinates distinct Node processes. Terminal jobs cannot restart.
  const claimed = await prisma.mailSyncJob.updateMany({
    where: { id: jobId, status: "queued" },
    data: { status: "running", startedAt: new Date(), statusText: "开始同步", errorMessage: null },
  });
  if (!claimed.count) return;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  try {
    const job = await prisma.mailSyncJob.findUnique({
      where: { id: jobId },
    });

    if (!job) return;

    const account = await prisma.mailAccount.findFirst({
      where: {
        id: job.accountId,
        userId: job.userId,
        deletedAt: null,
      },
    });

    if (!account) {
      await updateJob(jobId, {
        status: "failed",
        errorMessage: "邮箱账号不存在或已删除",
        statusText: "任务失败",
        finishedAt: new Date(),
      });
      return;
    }

    let fence: CollectionFence | undefined;
    if (job.syncType === "collection") {
      const plan = await prisma.collectionPlan.findFirst({
        where: {
          accountId: account.id,
          userId: job.userId,
          enabled: true,
          connectionVersion: account.connectionVersion,
        },
        select: { claim: true },
      });
      if (!plan?.claim) throw Error("自动收集未启用或任务已失效");
      fence = { accountId: account.id, userId: job.userId, version: account.connectionVersion, claim: plan.claim };
      await requireCollection(prisma, fence);
    }
    const requestedFullSync = job.syncType === "full";
    const { plaintext: password, shouldReencrypt } = decryptWithMetadata(account.password);

    if (shouldReencrypt) {
      await prisma.mailAccount.updateMany({
        where: {
          id: account.id,
          connectionVersion: account.connectionVersion,
          password: account.password,
          deletedAt: null,
        },
        data: { password: encrypt(password) },
      });
    }

    let totalSaved = 0;
    let totalDeduplicated = 0;
    heartbeatTimer = setInterval(() => {
      void prisma.mailSyncJob
        .updateMany({
          where: { id: jobId, status: "running" },
          data: { updatedAt: new Date() },
        })
        .catch(() => console.error("Mail sync heartbeat failed"));
    }, JOB_HEARTBEAT_INTERVAL_MS);
    heartbeatTimer.unref?.();

    const result = await fetchNewMessages(
      {
        host: account.imapHost,
        port: account.imapPort,
        secure: account.imapSecure === 1,
        user: account.email,
        password,
      },
      account.lastSyncUid,
      {
        fullSync: requestedFullSync,
        savedUidValidity: account.uidValidity,
        incrementalOnly: job.syncType === "incremental_only",
        // On server UID renumbering, rebuild from the last successful collection (with
        // overlap), covering long outages. Never require a person to reset the cursor.
        initialSince:
          job.syncType === "collection"
            ? new Date(Math.min(Date.now() - 30 * 86400_000, (account.lastSyncAt?.getTime() ?? Date.now()) - 86400_000))
            : undefined,
        onBatch: async (batch, progress) => {
          const persisted = await persistFetchedMessages({
            userId: job.userId,
            accountId: account.id,
            messages: batch,
            incrementalIntake: !requestedFullSync && progress.mode === "incremental",
            archiveInbox: fence ? { validity: progress.uidValidity, previousValidity: account.uidValidity } : undefined,
            fence,
            mailboxVersion: account.connectionVersion,
          });

          totalSaved += persisted.savedCount;
          totalDeduplicated += persisted.deduplicatedCount;
          const progressPercent = requestedFullSync
            ? Math.min(99, toSafePercent(progress.processedCount, progress.totalInMailbox))
            : progress.fetchedCount > 0
              ? 90
              : 50;
          const statusText = requestedFullSync
            ? `已扫描 ${progress.processedCount}/${progress.totalInMailbox || "?"} 封`
            : `已处理 ${progress.fetchedCount} 封新邮件`;

          await updateJob(jobId, {
            fetchMode: progress.mode,
            totalMessages: progress.totalInMailbox,
            processedMessages: progress.processedCount,
            fetchedCount: progress.fetchedCount,
            savedCount: totalSaved,
            deduplicatedCount: totalDeduplicated,
            lastSeenUid: progress.maxSeenUid,
            progressPercent,
            statusText,
          });
        },
      },
    );

    await prisma.$transaction(async (tx) => {
      if (fence) await requireCollection(tx, fence);
      const committed = await tx.mailAccount.updateMany({
        where: {
          id: account.id,
          deletedAt: null,
          connectionVersion: account.connectionVersion,
          lastSyncUid: account.lastSyncUid,
          uidValidity: account.uidValidity,
        },
        data: {
          lastSyncAt: new Date(),
          lastSyncUid: result.maxSeenUid,
          uidValidity: result.uidValidity,
        },
      });
      if (!committed.count) throw new Error("邮箱连接或同步游标已变更，请重试");

      const completed = await tx.mailSyncJob.updateMany({
        where: { id: jobId, status: "running" },
        data: {
          fetchMode: result.mode,
          status: "success",
          totalMessages: result.totalInMailbox,
          processedMessages: result.processedCount,
          fetchedCount: result.fetchedCount,
          savedCount: totalSaved,
          deduplicatedCount: totalDeduplicated,
          lastSeenUid: result.maxSeenUid,
          progressPercent: 100,
          statusText:
            totalSaved > 0
              ? `同步完成，新增 ${totalSaved} 封邮件`
              : requestedFullSync
                ? "全量同步完成，没有新增邮件"
                : "增量收取完成，没有新邮件",
          finishedAt: new Date(),
        },
      });
      if (!completed.count) throw new Error("任务已结束");
    });
  } catch (error) {
    console.error("Execute mail sync job error:", errorCategory(error));
    await prisma.mailSyncJob.updateMany({
      where: { id: jobId, status: "running" },
      data: {
        status: "failed",
        statusText: "任务失败",
        errorMessage: error instanceof Error ? error.message : "邮件同步失败",
        finishedAt: new Date(),
      },
    });
  } finally {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
    }
  }
}

function serializeMailSyncJob(
  job: {
    id: bigint;
    userId: bigint;
    accountId: bigint;
    syncType: string;
    fetchMode: string | null;
    status: string;
    progressPercent: number;
    totalMessages: number;
    processedMessages: number;
    fetchedCount: number;
    savedCount: number;
    deduplicatedCount: number;
    lastSeenUid: number;
    statusText: string | null;
    errorMessage: string | null;
    startedAt: Date | null;
    finishedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
  },
  accountEmail: string | null,
): SerializedMailSyncJob {
  return {
    id: job.id.toString(),
    userId: job.userId.toString(),
    accountId: job.accountId.toString(),
    accountEmail,
    syncType: job.syncType === "full" ? "full" : "incremental",
    fetchMode: (job.fetchMode as "initial" | "incremental" | null) ?? null,
    status: job.status as SyncStatus,
    progressPercent: job.progressPercent,
    totalMessages: job.totalMessages,
    processedMessages: job.processedMessages,
    fetchedCount: job.fetchedCount,
    savedCount: job.savedCount,
    deduplicatedCount: job.deduplicatedCount,
    lastSeenUid: job.lastSeenUid,
    statusText: job.statusText,
    errorMessage: job.errorMessage,
    startedAt: job.startedAt?.toISOString() || null,
    finishedAt: job.finishedAt?.toISOString() || null,
    createdAt: job.createdAt.toISOString(),
    updatedAt: job.updatedAt.toISOString(),
  };
}

export async function createMailSyncJob(params: {
  userId: bigint;
  accountId: bigint;
  fullSync: boolean;
  incrementalOnly?: boolean;
  collection?: boolean;
}) {
  const { userId, accountId, fullSync } = params;

  await recoverStaleMailSyncJobs({ userId, accountId });

  return prisma.$transaction(
    async (tx) => {
      const [account] = await tx.$queryRaw<Array<{ email: string }>>`
      SELECT email FROM mail_accounts WHERE id=${accountId} AND user_id=${userId}
      AND deleted_at IS NULL FOR UPDATE`;
      if (!account) throw new Error("邮箱账号不存在");
      const existing = await tx.mailSyncJob.findFirst({
        where: { userId, accountId, status: { in: ["queued", "running"] } },
        orderBy: { id: "desc" },
      });
      const job =
        existing ??
        (await tx.mailSyncJob.create({
          data: {
            userId,
            accountId,
            syncType: fullSync
              ? "full"
              : params.collection
                ? "collection"
                : params.incrementalOnly
                  ? "incremental_only"
                  : "incremental",
            status: "queued",
            statusText: fullSync ? "等待开始全量同步" : "等待开始增量收取",
          },
        }));
      return { reused: !!existing, job: serializeMailSyncJob(job, account.email) };
    },
    { isolationLevel: "ReadCommitted" },
  );
}

export async function startMailSyncJob(jobId: bigint) {
  await executeMailSyncJob(jobId);
}

async function recoverStaleMailSyncJobs(params: { userId: bigint; accountId?: bigint }) {
  const now = Date.now();
  const result = await prisma.mailSyncJob.updateMany({
    where: {
      userId: params.userId,
      accountId: params.accountId,
      OR: [
        { status: "queued", updatedAt: { lt: new Date(now - QUEUE_TIMEOUT) } },
        { status: "running", updatedAt: { lt: new Date(now - RUN_TIMEOUT) } },
      ],
    },
    data: {
      status: "failed",
      finishedAt: new Date(now),
      statusText: "任务已中断，请重试",
      errorMessage: "同步任务排队或心跳已超时",
    },
  });
  return result.count;
}

export async function listMailSyncJobs(params: { userId: bigint; accountId?: bigint; limit?: number }) {
  await recoverStaleMailSyncJobs({
    userId: params.userId,
    accountId: params.accountId,
  });

  const jobs = await prisma.mailSyncJob.findMany({
    where: {
      userId: params.userId,
      ...(params.accountId ? { accountId: params.accountId } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: Math.min(20, Math.max(1, params.limit ?? 10)),
  });

  const accountIds = [...new Set(jobs.map((job) => job.accountId.toString()))];
  const accounts =
    accountIds.length > 0
      ? await prisma.mailAccount.findMany({
          where: { id: { in: accountIds.map((id) => BigInt(id)) } },
          select: { id: true, email: true },
        })
      : [];

  const accountMap = new Map(accounts.map((account) => [account.id.toString(), account.email]));

  const list = jobs.map((job) => serializeMailSyncJob(job, accountMap.get(job.accountId.toString()) || null));

  return {
    list,
    activeCount: list.filter((job) => activeMailJob(job.status)).length,
  };
}

export async function retryMailSyncJob(params: { userId: bigint; jobId: bigint }) {
  const { userId, jobId } = params;
  await recoverStaleMailSyncJobs({ userId });
  const job = await prisma.mailSyncJob.findFirst({
    where: {
      id: jobId,
      userId,
    },
  });

  if (!job) {
    throw new Error("同步任务不存在");
  }

  if (activeMailJob(job.status)) throw new Error("任务仍在进行中，暂时不能重试");

  return createMailSyncJob({
    userId,
    accountId: job.accountId,
    fullSync: job.syncType === "full",
    incrementalOnly: job.syncType === "incremental_only",
    collection: job.syncType === "collection",
  });
}

export async function deleteMailSyncJob(params: { userId: bigint; jobId: bigint }) {
  const { userId, jobId } = params;
  await recoverStaleMailSyncJobs({ userId });
  const job = await prisma.mailSyncJob.findFirst({
    where: {
      id: jobId,
      userId,
    },
  });

  if (!job) {
    throw new Error("同步任务不存在");
  }

  if (activeMailJob(job.status)) throw new Error("任务仍在进行中，暂时不能删除");

  await prisma.mailSyncJob.delete({
    where: { id: job.id },
  });
}
