import { matchCustomerAddresses } from "./address-book";
import { bindingRows, customerPeers, salesMailBindings } from "./sales-mail";
import type { ContactDates } from "./service";
import { currentInbox } from "@/lib/customer-mail/store";
import { type CollectionPlan, type MailAccount, Prisma } from "@/generated/prisma/client";
import { mailEvents } from "@/lib/customer-mail/classify";
import { prisma } from "@/lib/prisma";
import { createHash } from "node:crypto";

type CustomerActivityClient = Pick<Prisma.TransactionClient, "customerActivity" | "customer">;

type CustomerActivityLike = {
  id: bigint;
  userId: bigint;
  customerId: bigint;
  contactId: bigint | null;
  activityType: string;
  title: string;
  content: string | null;
  relatedType: string | null;
  relatedId: bigint | null;
  occurredAt: Date;
  createdAt: Date;
};

type CustomerActivityInput = {
  userId: bigint;
  customerId: bigint;
  contactId?: bigint | null;
  activityType: string;
  title: string;
  content?: string | null;
  relatedType?: string | null;
  relatedId?: bigint | null;
  occurredAt?: Date;
};

export function serializeCustomerActivity(activity: CustomerActivityLike) {
  return {
    ...activity,
    id: activity.id.toString(),
    userId: activity.userId.toString(),
    customerId: activity.customerId.toString(),
    contactId: activity.contactId?.toString() ?? null,
    relatedId: activity.relatedId?.toString() ?? null,
  };
}

export async function createCustomerActivity(
  db: CustomerActivityClient,
  input: CustomerActivityInput,
  options: { updateCustomerSummary?: boolean } = {},
) {
  const occurredAt = input.occurredAt || new Date();
  const activity = await db.customerActivity.create({
    data: {
      userId: input.userId,
      customerId: input.customerId,
      contactId: input.contactId || null,
      activityType: input.activityType,
      title: input.title.slice(0, 255),
      content: input.content || null,
      relatedType: input.relatedType || null,
      relatedId: input.relatedId || null,
      occurredAt,
    },
  });

  if (options.updateCustomerSummary !== false) {
    await db.customer.updateMany({
      where: {
        id: input.customerId,
        deletedAt: null,
      },
      data: {
        lastActivityAt: occurredAt,
        activitySummary: input.title.slice(0, 500),
      },
    });
  }

  return activity;
}

export type Envelope = {
  localId?: bigint;
  key: string;
  peer: string;
  at: Date;
  subject: string;
  customerId?: bigint | null;
};

export const normalize = (s: string) => s.trim().toLowerCase();

export async function recordAndAdvance(
  plan: CollectionPlan,
  box: MailAccount,
  direction: "in" | "out",
  rows: Envelope[],
  advance: Prisma.CollectionPlanUpdateManyMutationInput,
  sentEvidence: ReturnType<typeof mailEvents> = [],
) {
  return prisma.$transaction(async (tx) => {
    // Fence old workers, paused mailboxes and changed credentials before advancing either cursor.
    const held = await tx.collectionPlan.updateMany({
      where: {
        accountId: box.id,
        enabled: true,
        claim: plan.claim,
        connectionVersion: box.connectionVersion,
      },
      data: advance,
    });
    if (!held.count) throw Error("collection changed");
    if (
      !(await tx.mailAccount.count({
        where: {
          id: box.id,
          userId: plan.userId,
          connectionVersion: box.connectionVersion,
          deletedAt: null,
          status: 1,
        },
      }))
    )
      throw Error("mailbox changed");
    if (sentEvidence.length) {
      await tx.inquiryMailEvent.createMany({
        data: sentEvidence,
        skipDuplicates: true,
      });
      for (const evidence of sentEvidence) {
        if (evidence.archiveId === null) continue;
        await tx.inquiryMailEvent.updateMany({
          where: { accountId: box.id, userId: box.userId, generation: box.archiveGeneration,
            fingerprint: evidence.fingerprint, archiveId: null },
          data: { archiveId: evidence.archiveId },
        });
      }
    }
    // The salesperson's own collector records CRM activities. A manager-held
    // mirror contributes read-only matching evidence without creating a second activity.
    if (!rows.length || (await salesMailBindings(tx, box.id)).some(b => b.custodianId !== b.salespersonId))
      return new Set<bigint>();
    const triage = await tx.mailTriage.findMany({
      where: {
        accountId: box.id,
        userId: plan.userId,
        generation: box.archiveGeneration,
        messageId: { in: rows.flatMap((r) => (r.localId ? [r.localId] : [])) },
      },
      select: { messageId: true, peer: true },
    });
    const buyerById = new Map(triage.map((t) => [t.messageId, t.peer]));
    rows = rows.map((r) => ({ ...r, peer: r.localId ? buyerById.get(r.localId) || r.peer : r.peer }));
    const peers = [...new Set(rows.map((r) => normalize(r.peer)).filter((s) => s && s !== normalize(box.email)))];
    if (!peers.length) return new Set<bigint>();
    const uid = plan.userId;
    const matches = await matchCustomerAddresses(tx,peers,uid);
    const byEmail = new Map<string, Set<bigint>>();
    for (const m of matches) {
      const email = normalize(m.email);
      const ids = byEmail.get(email) ?? new Set();
      ids.add(m.id);
      byEmail.set(email, ids);
    }
    const actor = await tx.user.findUnique({
      where: { id: uid },
      select: { nickname: true, username: true },
    });
    const data: Prisma.CustomerActivityCreateManyInput[] = [];
    const matched = new Set<bigint>();
    for (const r of rows) {
      const ids = byEmail.get(normalize(r.peer));
      // An explicit link can disambiguate only within the same accessible matching set.
      const customerId = r.customerId
        ? ids?.has(r.customerId)
          ? r.customerId
          : null
        : ids?.size === 1
          ? [...ids][0]
          : null;
      if (!customerId) continue;
      if (r.localId) {
        matched.add(r.localId);
        if (!r.customerId)
          await tx.mailMessage.updateMany({
            where: { id: r.localId, accountId: box.id, userId: uid, customerId: null, deletedAt: null },
            data: { customerId },
          });
      }
      data.push({
        relatedId: r.localId,
        userId: uid,
        customerId,
        activityType: "mail",
        relatedType: direction === "in" ? "mail_received" : "mail_sent",
        mailKey: createHash("sha256")
          .update([box.id, normalize(box.email), direction, r.key].join("|"))
          .digest("hex"),
        title: ((direction === "in" ? "客户来信 · " : "业务员发信 · ") + (r.subject || "无主题")).slice(0, 250),
        content: (actor?.nickname || actor?.username || "业务员") + " · " + box.email,
        occurredAt: r.at,
      });
    }
    if (data.length) await tx.customerActivity.createMany({ data, skipDuplicates: true });
    return matched;
  });
}

/** A saved link can open only an original in the viewer's current mailbox binding. */
export async function currentInboxIds(userId: bigint, ids: bigint[], db: Pick<Prisma.TransactionClient, "$queryRaw"> = prisma) {
  if (!ids.length) return new Set<bigint>();
  const rows = await db.$queryRaw<{ id: bigint }[]>`
    SELECT m.id FROM mail_messages m JOIN mail_accounts b ON b.id=m.account_id AND b.user_id=m.user_id
    WHERE m.user_id=${userId} AND b.deleted_at IS NULL AND m.id IN (${Prisma.join(ids)})
    AND ${Prisma.raw(currentInbox)}`;
  return new Set(rows.map((row) => row.id));
}
export async function activityOriginals(
  userId: bigint,
  activities: {
    id: bigint;
    userId: bigint;
    relatedId: bigint | null;
    relatedType: string | null;
    mailKey: string | null;
  }[],
  db: Pick<Prisma.TransactionClient, "$queryRaw"> = prisma,
) {
  const own = activities.filter((a) => a.userId === userId);
  const inbox = await currentInboxIds(
    userId,
    own.flatMap((a) => (a.relatedType === "mail_received" && a.relatedId ? [a.relatedId] : [])),
    db,
  );
  const links = new Map<bigint, string>();
  for (const a of own)
    if (a.relatedType === "mail_received" && a.relatedId && inbox.has(a.relatedId))
      links.set(a.id, "/dashboard/mail/" + a.relatedId);
  const archived = own.filter(a => a.relatedType === "mail_archive" && a.relatedId && a.mailKey);
  if (archived.length) {
    const rows = await db.$queryRaw<{ id: bigint }[]>`
      SELECT m.id FROM mail_folder_messages m JOIN mail_accounts b
        ON b.id=m.account_id AND b.user_id=m.user_id AND b.archive_generation=m.connection_version AND b.deleted_at IS NULL
      WHERE m.user_id=${userId} AND m.kind IN ('inbox','archive','custom')
        AND m.id IN (${Prisma.join(archived.map(a => a.relatedId!))})`;
    const visible = new Set(rows.map(r => r.id));
    for (const a of archived) {
      if (visible.has(a.relatedId!)) links.set(a.id, "/dashboard/mail/archive?id=" + a.relatedId);
    }
  }
  const sent = own.filter((a) => a.relatedType === "mail_sent" && a.mailKey);
  if (sent.length) {
    const rows = await db.$queryRaw<{ activityId: bigint; originalId: bigint }[]>`
      SELECT act.id activityId, MIN(m.id) originalId FROM customer_activities act
      JOIN mail_folder_messages m ON m.user_id=act.user_id AND m.kind='sent' AND m.occurred_at=act.occurred_at
      JOIN mail_accounts b ON b.id=m.account_id AND b.user_id=m.user_id AND b.deleted_at IS NULL AND b.archive_generation=m.connection_version
      WHERE act.id IN (${Prisma.join(sent.map((a) => a.id))}) AND act.user_id=${userId}
        AND SHA2(CONCAT(b.id,'|',LOWER(TRIM(b.email)),'|out|',m.message_id),256)=act.mail_key
      GROUP BY act.id HAVING COUNT(DISTINCT m.account_id,m.message_id)=1`;
    for (const row of rows) links.set(row.activityId, "/dashboard/mail/archive?id=" + row.originalId);
  }
  return links;
}

/** All CRM contact intervals use Shanghai calendar days, including across midnight. */
const calendarDay = (time: Date) => Math.floor((+time + 8 * 3600_000) / 86400_000);

type ContactCustomer = { id: bigint; nextFollowupAt: Date | null };
type EventMax = { id: bigint; mail: Date | null; manualAt: Date | null; scheduled: Date | null };

// Callers supply ONLY customers already admitted by their customer access policy.
// Resolve unlinked historical events within the evidence owner's private address book.
// Establish uniqueness BEFORE narrowing to a page, or a shared address could match by accident.
export async function contactStates(customers: ContactCustomer[], now = new Date()) {
  const result = new Map<bigint, ContactDates>();
  if (!customers.length) return result;
  const ids = Prisma.join(customers.map((c) => c.id));
  const mirrors = (await salesMailBindings(prisma)).filter(binding => binding.custodianId !== binding.salespersonId);
  const events = await prisma.$queryRaw<EventMax[]>`
    ${customerPeers(ids)}, moments AS (
      SELECT customer_id AS id, occurred_at AS mail, NULL AS manualAt, NULL AS scheduled FROM customer_activities
        WHERE customer_id IN (${ids}) AND mail_key IS NOT NULL AND related_type IN ('mail_received','mail_sent','mail_archive') AND occurred_at<=${now}
      UNION ALL SELECT a.customer_id,NULL,a.occurred_at,NULL FROM customer_activities a
        JOIN leads l ON l.id=a.related_id AND l.source_type='whatsapp' AND l.customer_id=a.customer_id AND l.deleted_at IS NULL
        WHERE a.customer_id IN (${ids}) AND a.related_type='whatsapp' AND a.occurred_at<=${now}
          AND (a.activity_type='whatsapp_sales_contact' OR
            (a.activity_type='whatsapp' AND JSON_EXTRACT(IF(JSON_VALID(l.remark),l.remark,'{}'),'$.phaseOne') IS NULL))
      UNION ALL SELECT m.customer_id,m.received_at,NULL,NULL FROM mail_messages m
        JOIN mail_accounts b ON b.id=m.account_id AND b.user_id=m.user_id AND b.deleted_at IS NULL
        WHERE m.customer_id IN (${ids}) AND m.received_at<=${now} AND ${Prisma.raw(currentInbox)}
      UNION ALL SELECT p.id,e.occurred_at,NULL,NULL FROM peers p
        JOIN inquiry_mail_events e ON e.user_id=p.uid AND e.peer COLLATE utf8mb4_bin=p.peer
        JOIN mail_accounts b ON b.id=e.account_id AND b.user_id=e.user_id AND b.archive_generation=e.generation AND b.deleted_at IS NULL
        WHERE e.type IN ('inquiry','ask','possible','in','out') AND e.occurred_at<=${now}
          ${mirrors.length ? Prisma.sql`AND e.account_id NOT IN (${Prisma.join(mirrors.map(b => b.accountId))})
      UNION ALL SELECT p.id,e.occurred_at,NULL,NULL FROM peers p JOIN (${bindingRows(mirrors)}) s ON s.salesperson=p.uid
        JOIN inquiry_mail_events e ON e.user_id=s.custodian AND e.account_id=s.account_id AND e.generation=s.generation
          AND e.peer COLLATE utf8mb4_bin=p.peer
        WHERE e.type IN ('inquiry','ask','possible','in','out') AND e.occurred_at<=${now}` : Prisma.empty}
      UNION ALL SELECT customer_id,NULL,followup_at,NULL FROM followup_records
        WHERE customer_id IN (${ids}) AND deleted_at IS NULL AND followup_at<=${now}
      UNION ALL SELECT COALESCE(l.customer_id,p.id),NULL,t.created_at,
        CASE WHEN l.status='open' AND t.next_at IS NOT NULL AND NOT EXISTS
          (SELECT 1 FROM inquiry_touches newer WHERE newer.lead_id=l.id AND newer.id>t.id) THEN t.next_at END FROM inquiry_touches t JOIN leads l ON l.id=t.lead_id
        LEFT JOIN peers p ON l.customer_id IS NULL AND p.uid=COALESCE(l.receiver_id,l.user_id) AND p.peer=l.email COLLATE utf8mb4_bin
        WHERE l.deleted_at IS NULL AND COALESCE(l.customer_id,p.id) IN (${ids}) AND t.created_at<=${now}
      UNION ALL SELECT l.customer_id,NULL,COALESCE(f.followed_at,f.contacted_at),
        CASE WHEN f.followed_at IS NULL THEN f.next_at END FROM first_contact_tasks f
        JOIN leads l ON l.id=f.website_lead_id AND l.user_id=f.source_user_id AND l.source_type='website'
          AND l.deleted_at IS NULL AND (l.receiver_id IS NULL OR l.receiver_id=l.user_id)
        JOIN website_lead_sources w ON w.lead_id=l.id AND w.owner_id=l.user_id
        JOIN website_lead_qualifications q ON q.source_id=w.id AND q.version=w.qualification_version AND q.outcome='qualified'
        WHERE l.customer_id IN (${ids}) AND f.done_at<=${now}
      UNION ALL SELECT p.id,NULL,COALESCE(f.followed_at,f.contacted_at,f.done_at),
        CASE WHEN f.followed_at IS NULL THEN f.next_at END
        FROM first_contact_tasks f JOIN peers p ON p.uid=CASE WHEN f.contacted_at IS NULL THEN f.source_user_id ELSE f.done_by END AND p.peer=f.peer COLLATE utf8mb4_bin
        JOIN inquiry_mail_events e ON e.id=f.anchor_id AND e.user_id=f.source_user_id
        JOIN mail_accounts b ON b.id=e.account_id AND b.user_id=e.user_id AND b.archive_generation=e.generation AND b.deleted_at IS NULL
        WHERE f.done_at<=${now}
    ) SELECT id,MAX(mail) AS mail,MAX(manualAt) AS manualAt, MIN(scheduled) AS scheduled FROM moments GROUP BY id`;
  const maxima = new Map(events.map((e) => [e.id, e]));
  for (const c of customers) {
    const { mail, manualAt: manual, scheduled } = maxima.get(c.id) ?? { mail: null, manualAt: null, scheduled: null };
    const next = scheduled && (!c.nextFollowupAt || scheduled < c.nextFollowupAt) ? scheduled : c.nextFollowupAt;
    const last = mail && (!manual || mail > manual) ? mail : manual;
    result.set(c.id, {
      lastMailAt: mail?.toISOString() ?? null,
      lastManualAt: manual?.toISOString() ?? null,
      lastContactAt: last?.toISOString() ?? null,
      nextAppointmentAt: next?.toISOString() ?? null,
      daysWithoutContact: last ? calendarDay(now) - calendarDay(last) : null,
    });
  }
  return result;
}
