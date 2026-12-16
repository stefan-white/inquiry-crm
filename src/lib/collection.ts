import { syncCustomerHistory, type SentArchiver } from "@/lib/imap/sync";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { createMailSyncJob, startMailSyncJob } from "@/lib/imap/sync";


import { companyNetwork } from "./company-network";
import { morningGate } from "./collection-network";
const availableBoxes = morningGate();
const minute = 60_000;
export async function setCollection(
  userId: bigint,
  accountId: bigint,
  enabled: boolean,
) {
  return prisma.$transaction(async (tx) => {
    // Serialize enable/disable (including the first insert) and read the live mailbox baseline.
    const [box] = await tx.$queryRaw<
      {
        status: number;
        connection_version: bigint | number;
      }[]
    >`
      SELECT status,connection_version FROM mail_accounts WHERE id=${accountId} AND user_id=${userId} AND deleted_at IS NULL FOR UPDATE`;
    if (!box) return "missing";
    if (enabled && box.status !== 1) return "baseline";
    const old = await tx.collectionPlan.findUnique({ where: { accountId } });
    if (old?.enabled === enabled || (!old && !enabled)) return "ok";
    const now = new Date();
    const baseline = {
      // MariaDB returns raw unsigned INTs as bigint; the Prisma Int field expects a number.
      connectionVersion: Number(box.connection_version),
      replayAt: new Date(+now + 86400_000),
      inboxAfter: BigInt(0),
      sentValidity: null,
      sentAfter: 0,
      sentStatus: "waiting",
    };
    if (enabled)
      await tx.collectionPlan.upsert({
        where: { accountId },
        create: {
          ...baseline,
          userId,
          accountId,
          enabled,
          enabledAt: now,
          nextRunAt: now,
        },
        update: {
          ...baseline,
          enabled,
          enabledAt: now,
          nextRunAt: now,
          claim: null,
          result: "waiting",
          failures: 0,
          lastHandled: 0,
          lastJobId: null,
          lastRunAt: null,
        },
      });
    else
      await tx.collectionPlan.update({
        where: { accountId },
        data: { enabled, claim: null, result: "paused" },
      });
    return "ok";
  });
}
export async function beat() {
  const seenAt = new Date();
  await prisma.collectionHeartbeat.upsert({
    where: { name: "inbox" },
    create: { name: "inbox", seenAt },
    update: { seenAt },
  });
}
export async function collectOne(accountId: bigint, archiveSent: SentArchiver) {
  if (!companyNetwork().available) return;
  const now = new Date(),
    claim = randomUUID();
  const acquired = await prisma.collectionPlan.updateMany({
    where: { accountId, enabled: true, nextRunAt: { lte: now } },
    data: { claim, result: "running", nextRunAt: new Date(+now + 60 * minute) },
  });
  if (!acquired.count) return;
  const plan = await prisma.collectionPlan.findFirst({
    where: { accountId, claim },
  });
  if (!plan) return;
  const { userId } = plan;
  const where = { accountId, enabled: true, claim };
  let handled = 0, jobId: bigint | undefined;
  const finish = async (result: string, wait: number, failures: number) =>
    !companyNetwork().available && result !== "ok"
      ? prisma.collectionPlan.updateMany({where,data:{claim:null,result:"waiting",nextRunAt:new Date(companyNetwork().next)}})
      : prisma.collectionPlan.updateMany({
      where,
      data: {
        result,
        failures,
        claim: null,
        nextRunAt: new Date(Date.now() + wait),
        lastRunAt: new Date(),
        lastHandled: handled,
        lastJobId: jobId,
      },
    });
  try {
    const [owner, box] = await Promise.all([
      prisma.user.count({
        where: { id: userId, status: 1, role: "user", deletedAt: null },
      }),
      prisma.mailAccount.findFirst({
        where: { id: accountId, userId, status: 1, deletedAt: null },
      }),
    ]);
    if (!owner || !box || box.connectionVersion !== plan.connectionVersion) {
      await prisma.collectionPlan.updateMany({
        where,
        data: {
          enabled: false,
          claim: null,
          result: "paused",
          lastRunAt: new Date(),
        },
      });
      return;
    }
    if (!(await prisma.collectionPlan.count({ where }))) return;
    const { job, reused } = await createMailSyncJob({
      accountId,
      userId,
      fullSync: false,
      collection: true,
    });
    jobId = BigInt(job.id);
    if (
      reused &&
      (job.status !== "queued" ||
        !(await prisma.mailSyncJob.count({
          where: { id: jobId, syncType: "collection" },
        })))
    ) {
      await finish("busy", minute, 0);
      return;
    }
    await startMailSyncJob(jobId);
    const ended = await prisma.mailSyncJob.findUniqueOrThrow({
      where: { id: jobId },
      select: { status: true, errorMessage: true, savedCount: true },
    });
    handled = ended.savedCount;
    if (ended.status === "running") {
      await finish("busy", minute, 0);
      return;
    }
    if (ended.status !== "success") {
      throw Error("sync failed");
    }
    if (!companyNetwork().available) {
      await prisma.collectionPlan.updateMany({where,data:{claim:null,result:"waiting",nextRunAt:new Date(companyNetwork().next)}});
      return;
    }
    let backlog;
    try {
      backlog = await syncCustomerHistory(plan, box, archiveSent);
    } catch {
      if (!companyNetwork().available) { await finish("waiting",0,plan.failures); return; }
      await prisma.collectionPlan.updateMany({
        where,
        data: { sentStatus: "failed" },
      });
      await finish("history_failed", 5 * minute, plan.failures + 1);
      return;
    }

    await finish("ok", backlog ? minute : 5 * minute, 0);
  } catch {
    const n = Math.min(12, plan.failures + 1);
    await finish("failed", Math.min(60, 2 ** n) * minute, n);
  }
}
export async function tickCollection(archiveSent: SentArchiver) {
  await beat();
  const now = Date.now();
  const policy = companyNetwork(now);
  if (!policy.available) return false;
  const plans = await prisma.collectionPlan.findMany({where:{enabled:true},select:{accountId:true}});
  const boxes = await prisma.mailAccount.findMany({
    where:{id:{in:plans.map(p=>p.accountId)},status:1,deletedAt:null},
    select:{id:true,imapHost:true,imapPort:true},
  });
  const ready = await availableBoxes(boxes,now);
  const blocked = boxes.filter(b=>!ready.includes(b.id)).map(b=>b.id);
  const due = await prisma.collectionPlan.findMany({
    where: { enabled: true, accountId:{notIn:blocked}, nextRunAt: { lte: new Date() } },
    select: { accountId: true },
    orderBy: [{ nextRunAt: "asc" }, { accountId: "asc" }],
    take: policy.warming ? 2 : 4,
  });
  await Promise.allSettled(
    due.map(({ accountId }) => collectOne(accountId, archiveSent)),
  ).then((results) => {
    if (results.some((r) => r.status === "rejected"))
      throw Error("collection storage unavailable");
  });
  return ready.length>0 && companyNetwork().available;
}
