import { type PrismaClient } from "@/generated/prisma/client";
import { websiteId } from "./website-leads";
import { WebsiteLeadError } from "./website-lead-ingest";

// A bounded full read for the single-owner workbench; contacts and original
// messages remain behind the human CRM login, outside this metadata feed.
export async function websiteWorklist(db: PrismaClient, ownerId: bigint, params: URLSearchParams) {
  if ([...params.keys()].some(k => !["cursor", "limit"].includes(k)) || ["cursor", "limit"].some(k => params.getAll(k).length > 1))
    throw new WebsiteLeadError("invalid_parameters", 400);
  const cursor = params.get("cursor") || "0", limitText = params.get("limit") || "100";
  if (cursor !== "0" && !websiteId.safeParse(cursor).success || !/^\d{1,3}$/.test(limitText) || +limitText < 1 || +limitText > 100)
    throw new WebsiteLeadError("invalid_parameters", 400);
  const limit = +limitText;
  return db.$transaction(async tx => {
    const active = await tx.user.findFirst({ where: { id: ownerId, status: 1, role: "user", deletedAt: null }, select: { id: true } });
    if (!active) throw new WebsiteLeadError("integration_owner_unavailable", 503);
    const rows = await tx.lead.findMany({ where: { userId: ownerId, sourceType: "website", deletedAt: null, id: { gt: BigInt(cursor) } },
      orderBy: { id: "asc" }, take: limit + 1,
      select: { id: true, status: true, receiverId: true, customerId: true, createdAt: true } });
    const page = rows.slice(0, limit), ids = page.map(r => r.id);
    const sources = ids.length ? await tx.websiteLeadSource.findMany({ where: { leadId: { in: ids } } }) : [];
    const operations = ids.length ? await tx.websiteLeadConversion.findMany({ where: { leadId: { in: ids } } }) : [];
    const pairs = [...sources.filter(s => s.qualificationVersion > 0).map(s => ({ sourceId: s.id, version: s.qualificationVersion })),
      ...operations.map(o => ({ sourceId: o.sourceId, version: o.qualificationVersion }))];
    const events = pairs.length ? await tx.websiteLeadQualification.findMany({ where: { OR: pairs } }) : [];
    const customerIds = page.flatMap(r => r.customerId ? [r.customerId] : []);
    const customers = customerIds.length ? await tx.customer.findMany({ where: { id: { in: customerIds }, userId: ownerId, ownerId,
      publicSeaStatus: "private", deletedAt: null }, select: { id: true } }) : [];
    const bindings = customers.length ? await tx.feishuCustomerBinding.findMany({ where: { customerId: { in: customers.map(c => c.id) },
      instance: "example-crm-local", actorUserId: ownerId }, orderBy: [{ acceptedAt: "desc" }, { id: "asc" }] }) : [];
    const customerKeys = new Map<string, string>();
    for (const binding of bindings) if (!customerKeys.has(binding.customerId.toString())) customerKeys.set(binding.customerId.toString(), binding.customerKey);
    const sourceMap = new Map(sources.map(s => [s.leadId.toString(), s])), opMap = new Map(operations.map(o => [o.leadId.toString(), o]));
    const eventMap = new Map(events.map(e => [`${e.sourceId}:${e.version}`, e])), allowedCustomers = new Set(customers.map(c => c.id.toString()));
    const checkedAt = new Date();
    const items = page.map(lead => {
      const source = sourceMap.get(lead.id.toString()), op = opMap.get(lead.id.toString());
      const sourceState = !source ? "missing" : source.ownerId !== ownerId ? "conflict" : "recorded";
      const visibleSource = sourceState === "recorded" ? source : undefined;
      const event = visibleSource?.qualificationVersion ? eventMap.get(`${visibleSource.id}:${visibleSource.qualificationVersion}`) : undefined;
      const auditValid = !!event && ["qualified", "pending", "disqualified"].includes(event.outcome) && event.reviewedAt <= checkedAt;
      let linkState = "none";
      if (lead.customerId || op || lead.status === "converted") {
        const originalDecision = op ? eventMap.get(`${op.sourceId}:${op.qualificationVersion}`) : undefined;
        linkState = lead.customerId && !allowedCustomers.has(lead.customerId.toString()) ? "unavailable"
          : !op ? "legacy_unverified"
          : !visibleSource || op.sourceId !== visibleSource.id || op.operatorId !== ownerId || op.customerId !== lead.customerId
            || lead.status !== "converted" || !["create", "link"].includes(op.mode) || !originalDecision
            || originalDecision.outcome !== "qualified" || originalDecision.reviewedAt > op.createdAt || op.qualificationVersion > visibleSource.qualificationVersion
            || op.createdAt > checkedAt || !auditValid || event?.outcome !== "qualified" ? "conflict" : "linked";
      }
      return { crmLeadId: lead.id.toString(), siteKey: visibleSource?.siteKey || "unknown", sourceState,
        productId: visibleSource?.productId || null, caseId: visibleSource?.caseId || null, status: lead.status,
        actionableByOwner: lead.receiverId === null || lead.receiverId === ownerId, receivedAt: lead.createdAt.toISOString(),
        qualification: { version: visibleSource?.qualificationVersion || 0, outcome: auditValid ? event!.outcome : "pending",
          auditValid, reviewedAt: auditValid ? event!.reviewedAt.toISOString() : null },
        customerLink: { state: linkState, crmCustomerId: linkState === "linked" ? lead.customerId!.toString() : null,
          receiptId: linkState === "linked" ? op!.id.toString() : null,
          customerKey: linkState === "linked" ? customerKeys.get(lead.customerId!.toString()) || null : null } };
    });
    return { ok: true, ownerId: ownerId.toString(), checkedAt: checkedAt.toISOString(), items, hasMore: rows.length > limit,
      nextCursor: page.at(-1)?.id.toString() || cursor };
  }, { isolationLevel: "RepeatableRead", timeout: 20000 });
}
