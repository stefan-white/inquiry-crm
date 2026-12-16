import { hourlyShape,validEdition,localStamp } from "./briefing-health";
import { companyNetwork } from "../company-network";
import { createHash, randomUUID } from "node:crypto";
import {
  link,
  mkdir,
  readFile,
  readdir,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { prisma } from "@/lib/prisma";
import {
  getCustomerAccessWhere,
  type TeamUserContext,
} from "@/lib/team-permissions";
import { localFolder } from "./store";
import type { readDailyInquiries } from "./daily";
import { senderPlatform } from "./platform-mail";
import { digest } from "./classify";

type BriefingEvent = { accountId: bigint; archiveId: bigint | null; peer: string; subject: string; occurredAt: Date; fingerprint: string };

// A notification can carry the buyer's address as its extracted peer. Attribute
// those events to their actual envelope, including legacy inbox-only evidence.
export async function directBriefingEvents<T extends BriefingEvent>(owner: bigint, events: T[], range: { gte: Date; lt: Date }): Promise<T[]> {
  const candidates = events.filter(e => !senderPlatform(e.peer));
  if (!candidates.length) return [];
  const archiveIds = candidates.flatMap(e => e.archiveId === null ? [] : [e.archiveId]);
  const inboxEvents = candidates.filter(e => e.archiveId === null);
  const [archive, inbox] = await Promise.all([
    archiveIds.length ? prisma.mailFolderMessage.findMany({
      where: { userId: owner, id: { in: archiveIds } }, select: { id: true, sender: true },
    }) : [],
    inboxEvents.length ? prisma.mailMessage.findMany({
      where: { userId: owner, accountId: { in: [...new Set(inboxEvents.map(e => e.accountId))] },
        receivedAt: range,
        OR: [{ fromAddress: { contains: "alibaba.com" } }, { fromAddress: { contains: "made-in-china.com" } }] },
      select: { accountId: true, messageId: true, subject: true, receivedAt: true, fromAddress: true },
    }) : [],
  ]);
  const platformArchives = new Set(archive.filter(m => senderPlatform(m.sender)).map(m => m.id));
  const envelopes = new Map<string, typeof inbox>();
  const envelopeKey = (id: bigint, at: Date, subject: string) => JSON.stringify([String(id), +at, subject]);
  for (const m of inbox) {
    if (!senderPlatform(m.fromAddress)) continue;
    const key = envelopeKey(m.accountId, m.receivedAt, (m.subject || "").trim().slice(0, 500));
    const group = envelopes.get(key) ?? [];
    group.push(m);
    envelopes.set(key, group);
  }
  return candidates.filter(e => e.archiveId !== null ? !platformArchives.has(e.archiveId) :
    !envelopes.get(envelopeKey(e.accountId, e.occurredAt, e.subject))?.some(m =>
      digest(JSON.stringify([m.messageId, m.fromAddress.trim().toLowerCase(), e.peer, e.subject, +e.occurredAt])) === e.fingerprint));
}

type Day = Awaited<ReturnType<typeof readDailyInquiries>>;
export type BriefItem = {
  label: string;
  title: string;
  detail: string;
  href: string;
};
export function briefingScope(
  ctx: TeamUserContext,
  boxes: { id: bigint; email: string }[],
) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        String(ctx.userId),
        ctx.teamRole,
        boxes.map((b) => [String(b.id), b.email.toLowerCase()]),
      ]),
    )
    .digest("hex");
}
export async function buildBriefing(ctx: TeamUserContext, day: Day) {
  const start = new Date(day.date + "T00:00:00+08:00");
  const range = { gte: start, lt: new Date(+start + 86400000) };
  const boxes = await prisma.mailAccount.findMany({
    where: { userId: ctx.userId, status: 1, deletedAt: null },
    select: {
      id: true,
      archiveGeneration: true,
      email: true,
      lastSyncAt: true,
    },
    orderBy: { id: "asc" },
  });
  const current = day.date === day.today;
  const [appointments, messages] = await Promise.all([
    current
      ? prisma.customer.findMany({
          where: {
            AND: [await getCustomerAccessWhere(ctx), { nextFollowupAt: range }],
          },
          select: { id: true, customerName: true, nextAction: true },
          orderBy: [{ nextFollowupAt: "asc" }, { id: "asc" }],
        })
      : [],
    prisma.inquiryMailEvent.findMany({
      where: {
        userId: ctx.userId,
        OR: boxes.map((b) => ({
          accountId: b.id,
          generation: b.archiveGeneration,
        })),
        occurredAt: range,
        type: { in: ["in", "ask", "tender"] },
      },
      select: {
        id: true,
        type: true,
        accountId: true,
        generation: true,
        peer: true,
        subject: true,
        archiveId: true,
        occurredAt: true,
        fingerprint: true,
      },
      orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
    }),
  ]);
  const peers = new Map<string, (typeof messages)[number]>();
  const tenders = new Map<string, (typeof messages)[number]>();
  for (const message of await directBriefingEvents(ctx.userId, messages, range)) {
    if (message.type === "tender") {
      if (!tenders.has(message.subject)) tenders.set(message.subject, message);
      continue;
    }
    const peer = message.peer.trim().toLowerCase();
    if (peer && !peers.has(peer)) peers.set(peer, message);
  }
  const plans = current ? await prisma.collectionPlan.findMany({
    where:{userId:ctx.userId,enabled:true,accountId:{in:boxes.map(b=>b.id)}},
    select:{accountId:true,result:true,lastRunAt:true,sentStatus:true,lastJobId:true,failures:true},
  }) : [];
  const failedBoxes = plans.filter(p=>p.result==="failed").length;
  // During the next poll the plan is briefly "running"; lastRunAt still refers to
  // the completed poll. Require a successful inbox job and sent pass for every box.
  const potentiallyHealthy = boxes.length > 0 && plans.length === boxes.length && day.mailState === "ready" &&
    plans.every(p=>["ok","running"].includes(p.result) && !p.failures && p.sentStatus==="ok" && p.lastRunAt && p.lastJobId);
  const successCount = potentiallyHealthy ? await prisma.mailSyncJob.count({
    where:{id:{in:plans.flatMap(p=>p.lastJobId ? [p.lastJobId] : [])},userId:ctx.userId,status:"success"},
  }) : 0;
  const allCheckedAfter = potentiallyHealthy && successCount===boxes.length
    ? Math.min(...plans.map(p=>Number(p.lastRunAt)), ...boxes.map(b=>Number(b.lastSyncAt))) : null;
  const stale = boxes.filter(
    (b) => !b.lastSyncAt || b.lastSyncAt < start,
  ).length;
  const summary =
    "已识别 " +
    day.total +
    " 条直接询盘（网站 " +
    day.webCount +
    " 条，邮件 " +
    day.mailCount +
    " 条" + (day.whatsappCount ? "，WhatsApp " + day.whatsappCount + " 条" : "") + "）" +
    (day.forwards.length
      ? "，另有 " + day.forwards.length + " 条转发线索"
      : "") +
    "。";
  const coverageAlerts = [
    ...(failedBoxes
      ? [failedBoxes + " 个邮箱最近一次自动收集失败，请查看邮箱状态。"]
      : []),
    ...(day.mailState !== "ready"
      ? [
          day.mailState === "pending"
            ? "邮件归档尚在准备，询盘统计仅覆盖网站与 WhatsApp 登记。"
            : "账号未绑定可用邮箱，询盘统计仅覆盖网站与 WhatsApp 登记。",
        ]
      : []),
    ...(current && (!companyNetwork().available || companyNetwork().warming)
      ? ["当前处于计划暂停或恢复阶段，将分批补采。当前统计仅含已入库记录。"]
      : current && stale ? [stale + " 个启用邮箱尚无今日收信检查记录。"] : []),
  ];
  const activityReminders = [
    ...(appointments.length
      ? ["客户档案中有 " + appointments.length + " 项跟进预约落在今天。"]
      : []),
    ...(day.pendingReview ? [day.pendingReview + " 条网站登记待审核。"] : []),
    ...(tenders.size
      ? [tenders.size + " 个招标邮件主题需到官方渠道核对。"]
      : []),
    ...(peers.size
      ? ["另查到 " + peers.size + " 个往来邮箱地址有来信记录。"]
      : []),
  ];
  const reminders = [...coverageAlerts, ...activityReminders];
  const items: BriefItem[] = [
    ...appointments.slice(0, 3).map((c) => ({
      label: "跟进预约",
      title: c.customerName,
      detail: c.nextAction || "查看档案，核对本次预约。",
      href: "/dashboard/customers/" + c.id,
    })),
    ...day.highlights.map((i) => ({
      label: i.stage || i.kind,
      title: i.title,
      detail: i.need,
      href: i.href,
    })),
    ...day.forwards.slice(0, 2).map((i) => ({
      label: i.stage,
      title: i.title,
      detail: i.need,
      href: i.href,
    })),
    ...[
      ...Array.from(peers.values()).slice(0, 3),
      ...Array.from(tenders.values()).slice(0, 2),
    ].map((m) => ({
      label:
        m.type === "tender"
          ? "招标线索"
          : m.type === "ask"
            ? "客户提问"
            : "往来邮件",
      title: m.peer,
      detail: m.subject || "查看来信",
      href: m.archiveId
        ? "/dashboard/mail/archive?id=" + m.archiveId
        : "/dashboard/mail/evidence?" +
          new URLSearchParams({
            source: "event",
            id: String(m.id),
            account: String(m.accountId),
            generation: String(m.generation),
          }),
    })),
  ];
  const scope = briefingScope(ctx, boxes);
  const journal = String(ctx.userId) + "-" + ctx.teamRole;
  return {
    day: day.date,
    at: day.checkedAt,
    scope,
    journal,
    summary,
    reminders,
    items,
    counts: {
      total: day.total,
      web: day.webCount,
      mail: day.mailCount,
      whatsapp: day.whatsappCount,
      forwarded: day.forwards.length,
    },
    coverageAlerts,
    activityReminders,
    allCheckedAfter,
  };
}

export type Briefing = Awaited<ReturnType<typeof buildBriefing>>;
type Entry = {
  inquiryChannel?: "direct";
  at: string;
  summary: string;
  reminders: string[];
  references: { label: string; href: string }[];
};
const folder = (b: Briefing) =>
  join(localFolder(), "daily-briefings", b.journal, b.day);
const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOENT";

export async function readBriefingHistory(b: Briefing): Promise<Entry[]> {
  const dir = folder(b);
  const files = await readdir(dir).catch((e) => {
    if (missing(e)) return [];
    throw e;
  });
  return (await Promise.all(
    files
      .filter((f) => /^\d{2}\.json$/.test(f))
      .sort()
      .reverse()
      .map(
        async (f) => {
          try {
            const e=hourlyShape.parse(JSON.parse(await readFile(join(dir,f),"utf8")));
            return localStamp(Date.parse(e.at)).startsWith(b.day+"T"+f.slice(0,2)) ? e : null;
          } catch { return null; }
        },
      ),
  )).filter(e=>e!==null);
}

export async function saveBriefing(b: Briefing) {
  const dir = folder(b);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const hour = new Date(+new Date(b.at) + 8 * 3600000)
    .toISOString()
    .slice(11, 13);
  const tmp = join(dir, randomUUID());
  // Only retain counts, operational reminders and original pointers in the private journal.
  const entry: Entry = {
    inquiryChannel: "direct",
    at: b.at,
    summary: b.summary,
    reminders: b.reminders,
    references: b.items.map(({ label, href }) => ({ label, href })),
  };
  await writeFile(tmp, JSON.stringify(entry), { mode: 0o600, flag: "wx" });
  try {
    await link(tmp, join(dir, hour + ".json"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  } finally {
    await unlink(tmp);
  }
}

export type EditorialNote = {
  inquiryChannel?: "direct";
  primary?: boolean;
  evidenceDigest?: string;
  attempts?: number;
  generatedAt?: string;
  window: string;
  source: string;
  points: {
    title: string;
    action: string;
    references?: { label: string; href: string }[];
  }[];
};
export async function readEditorialNote(
  b: Pick<Briefing, "day" | "scope">,
  filename: "editorial.json" | "ai-morning.json" | "reconciled.json" = "editorial.json",
  strict = false,
): Promise<EditorialNote | null> {
  try {
    const value = JSON.parse(
      await readFile(
        join(localFolder(), "daily-briefings", b.scope, b.day, filename),
        "utf8",
      ),
    );
    const note=validEdition(value,b.day,filename==="reconciled.json");
    if(strict && (!note || note.inquiryChannel!=="direct")) throw Error("已有早报校验失败");
    return note;
  } catch (e) {
    if (missing(e) || !strict) return null;
    throw e;
  }
}
