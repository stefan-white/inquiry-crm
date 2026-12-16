import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { ownedCustomerWhere, type TeamUserContext } from "@/lib/team-permissions";
import { canReceiveSalesHandoff } from "./identity";
import { shanghaiDay } from "./inquiry-calendar";
import { excludedForwardMatters } from "./first-contact";

export const departureStates = {
  missing: "尚未发现转交",
  forwarded: "已转发待接续",
  continued: "已有接续回执",
  review: "归属待核",
} as const;

type State = keyof typeof departureStates;
const personFields = {
  id: true, username: true, nickname: true, email: true, status: true, deletedAt: true,
} as const;
const customerFields = {
  id: true, customerName: true, companyName: true, ownerId: true, userId: true, publicSeaStatus: true,
} as const;
const realCustomer = { OR: [{ category: null }, { category: { not: "测试数据" } }] } satisfies Prisma.CustomerWhereInput;

export async function recordSalesDeparture(context: TeamUserContext, userId: bigint, day: string) {
  if (!context.isCompanyManager) return "forbidden";
  const effectiveAt = new Date(`${day}T00:00:00+08:00`);
  if (Number.isNaN(+effectiveAt) || shanghaiDay(effectiveAt) !== day || day > shanghaiDay(new Date()))
    return "bad_day";

  return prisma.$transaction(async tx => {
    const [person] = await tx.$queryRaw<{ id: bigint }[]>`
      SELECT id FROM users WHERE id=${userId} AND role='user' AND team_role='sales' FOR UPDATE`;
    if (!person) return "missing_user";
    const existing = await tx.salesDeparture.findUnique({ where: { userId } });
    if (existing) return +existing.effectiveAt === +effectiveAt ? "saved" : "conflict";
    await tx.salesDeparture.create({ data: { userId, effectiveAt, recordedBy: context.userId } });
    await tx.$executeRaw`
      INSERT INTO sales_departure_customers (user_id, customer_id)
      SELECT ${userId}, c.id FROM customers c
      WHERE c.deleted_at IS NULL AND c.public_sea_status='private'
        AND (c.category IS NULL OR c.category<>'测试数据') AND COALESCE(c.owner_id,c.user_id)=${userId}
      UNION
      SELECT ${userId}, h.customer_id FROM dossier_handoffs h
      JOIN customers c ON c.id=h.customer_id AND c.deleted_at IS NULL
        AND (c.category IS NULL OR c.category<>'测试数据')
      WHERE h.previous_owner_id=${userId} AND h.assigned_at>=${effectiveAt}`;
    return "saved";
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export async function listSalesDepartures(context: TeamUserContext) {
  if (!context.isCompanyManager) return [];
  const [people, departures] = await Promise.all([
    prisma.user.findMany({
      where: { role: "user", teamRole: "sales" }, select: personFields, orderBy: { id: "asc" },
    }),
    prisma.salesDeparture.findMany({ select: { userId: true, effectiveAt: true } }),
  ]);
  const dates = new Map(departures.map(departure => [departure.userId, departure.effectiveAt]));
  return people.map(person => ({
    id: String(person.id), name: person.nickname || person.username,
    day: dates.has(person.id) ? shanghaiDay(dates.get(person.id)!) : null,
  }));
}

export async function readDepartureCustomers(
  context: TeamUserContext, userId: bigint, filter: State | "all", requested: number,
) {
  if (!context.isCompanyManager) return null;
  const departure = await prisma.salesDeparture.findUnique({ where: { userId } });
  if (!departure) return null;
  const { effectiveAt } = departure;
  const [snapshots, historical, owned] = await Promise.all([
    prisma.salesDepartureCustomer.findMany({ where: { userId }, select: { customerId: true } }),
    prisma.dossierHandoff.findMany({ where: { previousOwnerId: userId, assignedAt: { gte: effectiveAt } }, select: { customerId: true } }),
    prisma.customer.findMany({ where: { AND: [ownedCustomerWhere(userId), realCustomer] }, select: { id: true } }),
  ]);
  const ids = [...new Set([
    ...snapshots.map(row => row.customerId), ...historical.map(row => row.customerId), ...owned.map(row => row.id),
  ])];
  const forwardRows = Prisma.sql`SELECT f.customer_id customerId,f.archive_id archiveId,f.user_id custodian,
    f.primary_user_id recipient,f.task_id taskId,f.occurred_at occurredAt,f.status
    FROM operator_forward_receipts f
    JOIN mail_accounts b ON b.id=f.account_id AND b.user_id=f.user_id AND b.archive_generation=f.generation
      AND b.deleted_at IS NULL AND b.status=1
    JOIN mail_folder_messages m ON m.id=f.archive_id AND m.user_id=b.user_id AND m.account_id=b.id
      AND m.connection_version=b.archive_generation AND m.kind='sent'`;
  const [customers, handoffs, forwards, eligible, departures] = await Promise.all([
    prisma.customer.findMany({
      where: { id: { in: ids }, deletedAt: null, AND: [realCustomer] }, select: customerFields, orderBy: { id: "asc" },
    }),
    prisma.dossierHandoff.findMany({
      where: { customerId: { in: ids }, previousOwnerId: userId, assignedAt: { gte: effectiveAt }, supersededAt: null },
      select: { id: true, assignedAt: true, acceptedAt: true, ownerId: true, customerId: true },
      orderBy: [{ assignedAt: "desc" }, { id: "desc" }],
    }),
    ids.length ? prisma.$queryRaw<{
      customerId: bigint; archiveId: bigint; custodian: bigint; recipient: bigint | null;
      taskId: bigint | null; occurredAt: Date; status: string;
    }[]>`${forwardRows} WHERE f.customer_id IN (${Prisma.join(ids)}) AND f.occurred_at>=${effectiveAt}
      ORDER BY f.occurred_at DESC,f.archive_id DESC` : [],
    prisma.user.findMany({ where: { teamRole: "sales", role: "user", status: 1, deletedAt: null }, select: personFields }),
    prisma.salesDeparture.findMany({ where: { effectiveAt: { lte: new Date() } }, select: { userId: true } }),
  ]);
  const former = new Set(departures.map(row => row.userId));
  const active = new Map(eligible.filter(user => !former.has(user.id) && canReceiveSalesHandoff(user.email))
    .map(user => [user.id, user.nickname || user.username]));
  const handoffsByCustomer = Map.groupBy(handoffs, row => row.customerId);
  const forwardsByCustomer = Map.groupBy(forwards, row => row.customerId);
  const counts: Record<State, number> = { missing: 0, forwarded: 0, continued: 0, review: 0 };
  const report = customers.map(customer => {
    const owner = customer.ownerId ?? customer.userId;
    const handoff = handoffsByCustomer.get(customer.id)?.[0];
    const later = (forwardsByCustomer.get(customer.id) ?? [])
      .filter(row => !handoff || row.occurredAt > handoff.assignedAt);
    const observed = later[0];
    const recipients = new Set(later.map(row => row.recipient));
    const recipient = observed ? observed.recipient : handoff?.ownerId ?? null;
    const recipientName = recipient === null ? null : active.get(recipient) ?? null;
    let state: State = "missing";
    if (customer.publicSeaStatus !== "private" || (observed && (!recipientName || recipients.size !== 1 ||
        later.some(row => row.taskId === null || row.status === "task_conflict") ||
        (owner !== userId && owner !== recipient) || (handoff && handoff.ownerId !== recipient)))) {
      state = "review";
    } else if (handoff && owner === handoff.ownerId && recipientName) {
      state = handoff.acceptedAt ? "continued" : "forwarded";
    } else if (observed && recipientName) {
      state = "forwarded";
    } else if (owner !== userId || handoff) {
      state = "review";
    }
    counts[state]++;
    return {
      ...customer, state, recipientName,
      recordedAt: observed?.occurredAt ?? handoff?.assignedAt ?? null,
      acceptedAt: state === "continued" ? handoff?.acceptedAt ?? null : null,
      archiveId: observed?.custodian === context.userId ? observed.archiveId : null,
    };
  });
  const relevant = filter === "all" ? report : report.filter(row => row.state === filter);
  const size = 25;
  const pages = Math.max(1, Math.ceil(relevant.length / size));
  const page = Math.min(requested, pages);
  const items = relevant.slice((page - 1) * size, page * size);
  const excluded = await excludedForwardMatters();
  const matters = await prisma.salesMatter.findMany({
    where: { id: { notIn: excluded }, customerId: { in: items.map(row => row.id) }, actions: { some: { completedById: null } } },
    select: {
      id: true, customerId: true, title: true, project: { select: { id: true, title: true } },
      actions: {
        where: { completedById: null }, orderBy: [{ dueAt: "asc" }, { id: "asc" }],
        select: { id: true, title: true, kind: true, dueAt: true, waitFor: true },
      },
    },
    orderBy: { id: "asc" },
  });
  const work = Map.groupBy(matters, row => row.customerId);
  return { total: report.length, counts, pages, page, items: items.map(item => ({ ...item, matters: work.get(item.id) ?? [] })) };
}
