import { canAssignCustomer } from "./customer-mail/identity";
import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { WebsiteLeadError, websiteHash } from "./website-lead-ingest";
import { type WebsiteCustomerData } from "./website-customer-input";
import { createCustomerActivity } from "./customers/timeline";

type Tx = Prisma.TransactionClient;

async function carryInquiryReminder(tx: Tx, leadId: bigint, customerId: bigint) {
  const latest = await tx.inquiryTouch.findFirst({
    where: { leadId },
    orderBy: { id: "desc" },
    select: { nextAt: true },
  });
  if (!latest?.nextAt) return;
  await tx.customer.updateMany({
    where: { id: customerId, OR: [{ nextFollowupAt: null }, { nextFollowupAt: { gt: latest.nextAt } }] },
    data: { nextFollowupAt: latest.nextAt },
  });
}
type Operation = NonNullable<Awaited<ReturnType<Tx["websiteLeadConversion"]["findUnique"]>>>;
function receipt(op: Operation) {
  return { operationKey: op.operationKey, reviewerId: op.operatorId.toString(), leadId: op.leadId.toString(),
    qualificationVersion: op.qualificationVersion, mode: op.mode, customerId: op.customerId.toString(),
    customerName: op.customerName, confirmedInput: op.confirmedInput, createdAt: op.createdAt.toISOString() };
}
async function scope(tx: Tx, leadId: bigint, who: bigint) {
  const user = await tx.user.findFirst({ where: { id: who, role: "user", status: 1, deletedAt: null }, select: { id: true } });
  if (!user) throw new WebsiteLeadError("reviewer_unavailable", 403);
  const lead = await tx.lead.findFirst({ where: { id: leadId, userId: who, sourceType: "website", deletedAt: null,
    OR: [{ receiverId: who }, { receiverId: null }] } });
  if (!lead) throw new WebsiteLeadError("website_conversion_not_accessible", 404);
  const source = await tx.websiteLeadSource.findUnique({ where: { leadId } });
  if (!source || source.ownerId !== who) throw new WebsiteLeadError("website_source_requires_backfill");
  const qualification = source.qualificationVersion ? await tx.websiteLeadQualification.findUnique({
    where: { sourceId_version: { sourceId: source.id, version: source.qualificationVersion } } }) : null;
  if (source.qualificationVersion && !qualification) throw new WebsiteLeadError("qualification_audit_missing", 503);
  return { lead, source, qualification };
}
function customerScope(who: bigint) { return { userId: who, ownerId: who, publicSeaStatus: "private", deletedAt: null }; }
async function accessibleCustomer(tx: Tx, id: bigint, who: bigint, lock = false) {
  if (lock) await tx.$queryRaw`SELECT id FROM customers WHERE id=${id} FOR UPDATE`;
  const c = await tx.customer.findFirst({ where: { id, ...customerScope(who) }, select: { id: true, customerName: true } });
  if (!c) throw new WebsiteLeadError("customer_not_accessible", 409);
  return c;
}
async function candidates(tx: Tx, who: bigint, company: string | null, email: string | null, phone: string | null, includeUnavailable = false) {
  const matches: Prisma.CustomerWhereInput[] = [];
  if (company?.trim()) matches.push({ companyName: company.trim() }, { customerName: company.trim() });
  if (email?.trim()) matches.push({ email: email.trim() });
  if (phone?.trim()) matches.push({ phone: phone.trim() });
  const contacts = email || phone ? await tx.customerContact.findMany({ where: { userId: who, deletedAt: null,
    OR: [...(email ? [{ email: email.trim() }] : []), ...(phone ? [{ phone: phone.trim() }] : [])] }, select: { customerId: true } }) : [];
  if (contacts.length) matches.push({ id: { in: contacts.map(c => c.customerId) } });
  if (!matches.length) return [];
  return tx.customer.findMany({ where: { ...(includeUnavailable ? { userId: who, deletedAt: null } : customerScope(who)), OR: matches }, orderBy: { id: "asc" }, take: 21,
    select: { id: true, customerName: true, companyName: true } });
}
export async function readWebsiteCustomerConversion(db: PrismaClient, leadId: bigint, who: bigint, operationKey?: string, search?: string) {
  return db.$transaction(async tx => {
    const { lead, source, qualification } = await scope(tx, leadId, who);
    const bound = lead.customerId ? await accessibleCustomer(tx, lead.customerId, who) : null;
    const prior = await tx.websiteLeadConversion.findUnique({ where: { leadId } });
    if (prior && (prior.operatorId !== who || prior.customerId !== lead.customerId)) throw new WebsiteLeadError("conversion_binding_conflict", 409);
    const operation = operationKey ? await tx.websiteLeadConversion.findUnique({ where: { operatorId_operationKey: { operatorId: who, operationKey } } }) : null;
    if (operation && operation.leadId !== leadId) throw new WebsiteLeadError("conversion_operation_conflict");
    const matched = await candidates(tx, who, lead.companyName, lead.email, lead.phone);
    const found = search ? await tx.customer.findMany({ where: { ...customerScope(who), OR: [
      { customerName: { contains: search } }, { companyName: { contains: search } }, { email: { contains: search } } ] },
      take: 20, orderBy: { id: "asc" }, select: { id: true, customerName: true, companyName: true } }) : [];
    const customers = Array.from(new Map([...matched, ...found].map(c => [c.id.toString(), { ...c, id: c.id.toString() }])).values());
    return { ok: true, reviewerId: who.toString(), lead: { id: leadId.toString(), title: lead.title,
      companyName: lead.companyName, contactName: lead.contactName, email: lead.email, phone: lead.phone },
      siteKey: source.siteKey, qualification: { version: source.qualificationVersion, outcome: qualification?.outcome || "pending", reason: qualification?.reason || null },
      customer: bound ? { ...bound, id: bound.id.toString() } : null, conversion: prior ? receipt(prior) : null,
      operation: operation ? receipt(operation) : null, candidates: customers, candidateLimitReached: matched.length > 20 };
  }, { isolationLevel: "RepeatableRead", timeout: 20000 });
}
export async function convertWebsiteCustomer(db: PrismaClient, leadId: bigint, who: bigint, input: WebsiteCustomerData) {
  const payloadHash = websiteHash(input);
  return db.$transaction(async tx => {
    const users = await tx.$queryRaw<Array<{ id: bigint; email: string }>>`SELECT id,email FROM users WHERE id=${who} AND role='user' AND status=1 AND deleted_at IS NULL FOR UPDATE`;
    if (users.length !== 1) throw new WebsiteLeadError("reviewer_unavailable", 403);
    if (input.expectedReviewerId !== who.toString()) throw new WebsiteLeadError("reviewer_changed");
    await tx.$queryRaw`SELECT id FROM leads WHERE id=${leadId} FOR UPDATE`;
    const { lead, source, qualification } = await scope(tx, leadId, who);
    const prior = await tx.websiteLeadConversion.findUnique({ where: { operatorId_operationKey: { operatorId: who, operationKey: input.operationKey } } });
    if (prior) {
      if (prior.leadId !== leadId || prior.payloadHash !== payloadHash) throw new WebsiteLeadError("conversion_operation_conflict");
      if (lead.customerId !== prior.customerId || lead.status !== "converted") throw new WebsiteLeadError("conversion_binding_conflict");
      await accessibleCustomer(tx, prior.customerId, who, true);
      return { ok: true, replayed: true, operation: receipt(prior) };
    }
    if (lead.customerId || lead.status === "converted") throw new WebsiteLeadError("website_lead_already_linked");
    if (source.qualificationVersion !== input.expectedVersion) throw new WebsiteLeadError("review_version_conflict");
    if (!qualification || qualification.outcome !== "qualified") throw new WebsiteLeadError("human_qualification_required");
    let customer;
    if (input.mode === "link") {
      customer = await accessibleCustomer(tx, BigInt(input.customerId), who, true);
    } else {
      if (!canAssignCustomer(users[0].email)) throw new WebsiteLeadError("historical_owner", 403);
      const duplicate = await candidates(tx, who, input.companyName, input.email, input.phone, true);
      if (duplicate.length) {
        const visible = await candidates(tx, who, input.companyName, input.email, input.phone);
        throw new WebsiteLeadError(visible.length ? "existing_customer_candidate" : "customer_matching_requires_owner_review");
      }
      customer = await tx.customer.create({ data: { userId: who, ownerId: who, customerName: input.companyName,
        companyName: input.companyName, contactName: input.contactName, email: input.email || null, phone: input.phone || null,
        sourceChannel: "网站询盘", customerSource: source.siteKey, interestedProduct: lead.interestedProduct,
        status: "新客户", remark: lead.remark } });
      await tx.customerContact.create({ data: { customerId: customer.id, userId: who, name: input.contactName,
        email: input.email || null, phone: input.phone || null, isPrimary: 1 } });
    }
    await carryInquiryReminder(tx, leadId, customer.id);
    await tx.lead.update({ where: { id: leadId }, data: { customerId: customer.id, status: "converted", convertedAt: new Date() } });
    const operation = await tx.websiteLeadConversion.create({ data: { sourceId: source.id, leadId, operatorId: who,
      operationKey: input.operationKey, payloadHash, qualificationVersion: source.qualificationVersion, mode: input.mode,
      customerId: customer.id, customerName: customer.customerName, confirmedInput: input } });
    await createCustomerActivity(tx, { userId: who, customerId: customer.id, activityType: "lead",
      title: `网站询盘${input.mode === "link" ? "关联已有客户" : "建档"}：${lead.title}`,
      content: input.identityEvidence, relatedType: "lead", relatedId: leadId });
    return { ok: true, replayed: false, operation: receipt(operation) };
  }, { isolationLevel: "ReadCommitted", maxWait: 10000, timeout: 20000 });
}
