import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { getCustomerAccessWhere, type TeamUserContext } from "@/lib/team-permissions";
import { marketCode, marketName, type MarketCount } from "./markets";
import { readMatterEmailEvidence } from "@/lib/customer-mail/matter-email-evidence";
import { excludedForwardMatters } from "@/lib/customer-mail/first-contact";
import { projectLocationFields, readProjectLocations } from "./project-locations";

export async function readProjectMarkets(context: TeamUserContext, filters: { owner?: string; q?: string; country?: string; deal?: string }) {
  const q = typeof filters.q === "string" ? filters.q.trim().slice(0, 100) : "";
  const owner = typeof filters.owner === "string" && /^[1-9]\d{0,19}$/.test(filters.owner) &&
    BigInt(filters.owner) <= BigInt("18446744073709551615") ? filters.owner : "";
  const country = filters.country === "unknown" ? "unknown" : marketCode(filters.country) ?? "";
  const wonOnly = filters.deal === "won";
  const [allowed, excluded] = await Promise.all([getCustomerAccessWhere(context), excludedForwardMatters()]);
  const matterScope: Prisma.SalesMatterWhereInput = {
    id: { notIn: excluded }, ...(!context.isCompanyManager && { assigneeId: context.userId }),
  };
  const projects = await prisma.procurementProject.findMany({
    where: {
      customer: { AND: [allowed, { publicSeaStatus: "private", deletedAt: null }] },
      matters: { some: matterScope },
      ...(wonOnly && { sale: { isNot: null } }),
      ...(q && { OR: [{ title: { contains: q } }, { customer: { customerName: { contains: q } } },
        { customer: { companyName: { contains: q } } }] }),
    },
    orderBy: [{ title: "asc" }, { id: "asc" }],
    select: {
      ...projectLocationFields, title: true, sale: { select: { projectId: true } },
      customer: { select: { id: true, customerName: true, companyName: true, ownerId: true, userId: true } },
      matters: {
        where: matterScope,
        orderBy: { id: "asc" },
        select: {
          id: true, assigneeId: true, legacyTaskId: true, firstContactAt: true,
          activities: { where: { kind: { in: ["first", "follow"] } }, orderBy: { occurredAt: "desc" }, take: 1,
            select: { occurredAt: true } },
          actions: { where: { completedById: null }, orderBy: [{ dueAt: "asc" }, { id: "asc" }], take: 1,
            select: { title: true, dueAt: true, waitFor: true } },
          _count: { select: { actions: { where: { completedById: null } } } },
        },
      },
    },
  });
  const ids = [...new Set(projects.map(project => project.customer.ownerId ?? project.customer.userId))];
  const filteredProjects = projects.filter(project => !owner || String(project.customer.ownerId ?? project.customer.userId) === owner);
  const [people, mail, locationViews] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, username: true, nickname: true } }),
    readMatterEmailEvidence(context.userId, filteredProjects.flatMap(project => project.matters)),
    readProjectLocations(context.userId, filteredProjects, excluded),
  ]);
  const mailByMatter = Map.groupBy(mail, row => row.matterId);
  const names = new Map(people.map(user => [String(user.id), user.nickname || user.username]));
  const markets = new Map<string, { count: number; customers: Set<string> }>();
  const customers = new Set<string>();
  const details = [];
  let known = 0;
  let total = 0;
  for (const project of filteredProjects) {
    const firstMatter = project.matters[0];
    if (!firstMatter) continue;
    const ownerId = String(project.customer.ownerId ?? project.customer.userId);
    const customerId = String(project.customer.id);
    const location = locationViews.get(project.id);
    const codes = new Set((location?.locations ?? []).map(item => marketCode(item.country)).filter(code => code !== null));
    total++;
    customers.add(customerId);
    if (codes.size) known++;
    const bucketsForProject = codes.size ? [...codes] : ["unknown"];
    for (const code of bucketsForProject) {
      const entry = markets.get(code) ?? { count: 0, customers: new Set<string>() };
      entry.count++;
      entry.customers.add(customerId);
      markets.set(code, entry);
    }
    if (country && !bucketsForProject.includes(country)) continue;
    const latest = project.matters.flatMap(matter => [matter.firstContactAt, matter.activities[0]?.occurredAt, mailByMatter.get(matter.id)?.[0]?.at])
      .filter(date => date != null).sort((left, right) => +right - +left)[0];
    const next = project.matters.flatMap(matter => matter.actions).sort((left, right) => +left.dueAt - +right.dueAt)[0];
    details.push({
      id: String(project.id), title: project.title, customerId, matterId: String(firstMatter.id),
      won: !!project.sale,
      customer: project.customer.companyName || project.customer.customerName, owner: names.get(ownerId) || "历史账号",
      countries: bucketsForProject.map(marketName), locationConflict: location?.conflict ?? false, matters: project.matters.length,
      awaiting: project.matters.filter(matter => !matter.firstContactAt &&
        !mailByMatter.get(matter.id)?.some(row => row.direction === "sales" && !row.deliveryFailed)).length,
      actions: project.matters.reduce((sum, matter) => sum + matter._count.actions, 0),
      latest: latest?.toISOString(), next,
    });
  }
  const buckets: MarketCount[] = [...markets].map(([code, entry]) => ({
    code, label: marketName(code), count: entry.count, customers: entry.customers.size, won: 0,
  }));
  return { details, buckets, summary: { known, total, customers: customers.size }, owner, country, q, wonOnly,
    owners: ids.map(id => ({ id: String(id), name: names.get(String(id)) || "历史账号" })) };
}
