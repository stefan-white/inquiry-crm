import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { z } from "zod";
import { buildWebsiteLeadNo, buildWebsiteLeadRemark, buildWebsiteLeadTitle, extractWebsiteLeadId,
  normalizeWebsiteSource, WebsiteLeadError, websiteHash, WEBSITE_SITES, type WebsiteLeadPayload } from "./website-lead-ingest";

export const websiteId = z.string().regex(/^[1-9]\d{0,19}$/).refine(v => /^[1-9]\d{0,19}$/.test(v) && BigInt(v) <= BigInt("18446744073709551615"));
export const WebsiteQualificationSchema = z.object({
  operationKey: z.string().min(8).max(160).regex(/^[A-Za-z0-9:_-]+$/),
  expectedReviewerId: websiteId.optional(),
  expectedVersion: z.number().int().min(0).max(2147483646),
  outcome: z.enum(["pending", "qualified", "disqualified"]),
  reason: z.string().trim().min(3).max(1000),
  followupNote: z.string().trim().min(1).max(500).optional(),
  attribution: z.object({ status: z.enum(["verified", "unverified", "conflict"]),
    evidence: z.string().trim().min(3).max(1000) }).strict().optional(),
}).strict();
export async function requireWebsiteOwner(db: PrismaClient, ownerId: bigint) {
  const user = await db.user.findFirst({ where: { id: ownerId, role: "user", status: 1, deletedAt: null }, select: { id: true } });
  if (!user) throw new WebsiteLeadError("integration_owner_unavailable", 503);
}
export async function ingestWebsiteLead(db: PrismaClient, ownerId: bigint, input: WebsiteLeadPayload) {
  const source = normalizeWebsiteSource(input);
  const payload = { ...input, leadId: input.leadId.toLowerCase(), pageUrl: source.pageUrl || undefined, siteKey: source.siteKey, utm: source.utm };
  const payloadHash = websiteHash(payload);
  return db.$transaction(async tx => {
    const owner = await tx.$queryRaw<Array<{ id: bigint }>>`SELECT id FROM users WHERE id=${ownerId} AND role='user' AND status=1 AND deleted_at IS NULL FOR UPDATE`;
    if (owner.length !== 1) throw new WebsiteLeadError("integration_owner_unavailable", 503);
    const found = await tx.websiteLeadSource.findUnique({ where: { ownerId_siteKey_externalLeadId: { ownerId, siteKey: source.siteKey, externalLeadId: payload.leadId } } });
    if (found) {
      if (!found.payloadHash) throw new WebsiteLeadError("legacy_payload_unverifiable");
      if (found.payloadHash !== payloadHash) throw new WebsiteLeadError("submission_payload_conflict");
      const lead = await tx.lead.findFirst({ where: { id: found.leadId, userId: ownerId, sourceType: "website", deletedAt: null }, select: { id: true } });
      if (!lead) throw new WebsiteLeadError("source_deleted_or_transferred", 410);
      return { ok: true, created: false, id: found.leadId.toString(), sourceId: found.id.toString(), websiteLeadId: found.externalLeadId, siteKey: found.siteKey };
    }
    // Legacy rows are never silently duplicated, rebound or rewritten by a submission retry.
    const legacy = await tx.lead.findMany({ where: { userId: ownerId, sourceType: "website", remark: { contains: payload.leadId } }, select: { id: true, remark: true } });
    for (const row of legacy) {
      if (extractWebsiteLeadId(row.remark) !== payload.leadId) continue;
      const binding = await tx.websiteLeadSource.findUnique({ where: { leadId: row.id }, select: { id: true } });
      if (binding) continue;
      const raw = legacyWebsiteSource(row.remark);
      if (!raw || raw.siteKey === source.siteKey) throw new WebsiteLeadError("legacy_source_requires_backfill");
    }
    const lead = await tx.lead.create({ data: {
      userId: ownerId, receiverId: ownerId, leadNo: buildWebsiteLeadNo(payload.leadId, ownerId, source.siteKey),
      sourceType: "website", status: "open", title: buildWebsiteLeadTitle(input), score: 50,
      companyName: payload.company || null, contactName: payload.name, email: payload.email || null,
      ...("submittedAt" in payload && { createdAt: new Date(payload.submittedAt) }),
      phone: payload.phone || payload.whatsapp || null, country: payload.country || null,
      interestedProduct: payload.productId || payload.caseId || null, remark: buildWebsiteLeadRemark({ ...input, pageUrl: payload.pageUrl }),
    } });
    const saved = await tx.websiteLeadSource.create({ data: { ...source, ownerId, leadId: lead.id,
      externalLeadId: payload.leadId, source: input.source, productId: input.productId || null, caseId: input.caseId || null, payloadHash } });
    return { ok: true, created: true, id: lead.id.toString(), sourceId: saved.id.toString(), websiteLeadId: saved.externalLeadId, siteKey: saved.siteKey };
  }, { isolationLevel: "ReadCommitted", maxWait: 10000, timeout: 20000 });
}
export function legacyWebsiteSource(remark: string | null) {
  const externalLeadId = extractWebsiteLeadId(remark);
  const source = remark?.match(/^来源：([^\r\n]+)$/mu)?.[1]?.trim();
  const pageUrl = remark?.match(/^来源页面：([^\r\n]+)$/mu)?.[1]?.trim();
  if (!externalLeadId || !source) return null;
  try { return { externalLeadId, source, ...normalizeWebsiteSource({ source, pageUrl }) }; }
  catch { return null; }
}
type Qualification = Awaited<ReturnType<PrismaClient["websiteLeadQualification"]["findFirst"]>>;
function decision(event: Qualification) {
  return event ? { outcome: event.outcome, reason: event.reason, reviewerId: event.reviewerId.toString(),
    reviewedAt: event.reviewedAt.toISOString(), version: event.version } : {
    outcome: "pending", reason: "needs-review", reviewerId: null, reviewedAt: null, version: 0 };
}
export async function readWebsiteLeadReview(db: PrismaClient, leadId: bigint, reviewerId: bigint, operationKey?: string) {
  return db.$transaction(async tx => {
    const user = await tx.user.findFirst({ where: { id: reviewerId, role: "user", status: 1, deletedAt: null }, select: { id: true } });
    if (!user) throw new WebsiteLeadError("reviewer_unavailable", 403);
    const lead = await tx.lead.findFirst({ where: { id: leadId, sourceType: "website", deletedAt: null,
      OR: [{ userId: reviewerId }, { receiverId: reviewerId }] },
      select: { id: true, title: true, companyName: true, contactName: true, email: true, phone: true, country: true, remark: true } });
    if (!lead) throw new WebsiteLeadError("website_lead_not_accessible", 404);
    const source = await tx.websiteLeadSource.findUnique({ where: { leadId } });
    if (!source) throw new WebsiteLeadError("website_source_requires_backfill");
    const latest = source.qualificationVersion ? await tx.websiteLeadQualification.findUnique({
      where: { sourceId_version: { sourceId: source.id, version: source.qualificationVersion } } }) : null;
    if (source.qualificationVersion && !latest) throw new WebsiteLeadError("qualification_audit_missing", 503);
    const prior = operationKey ? await tx.websiteLeadQualification.findUnique({
      where: { sourceId_operationKey: { sourceId: source.id, operationKey } } }) : null;
    if (prior && prior.reviewerId !== reviewerId) throw new WebsiteLeadError("review_operation_conflict");
    const latestTouch = await tx.inquiryTouch.findFirst({ where: { leadId }, orderBy: { id: "desc" },
      select: { note: true, createdAt: true } });
    return { ok: true, latestTouch, reviewerId: reviewerId.toString(), lead: { ...lead, id: lead.id.toString() },
      source: { siteKey: source.siteKey, pageUrl: source.pageUrl, provenance: source.provenance,
        productId: source.productId, caseId: source.caseId, utm: source.utm },
      attribution: { status: latest?.attributionStatus || "submitted", evidence: latest?.attributionEvidence ?? null },
      qualification: decision(latest), operation: prior ? decision(prior) : null };
  }, { isolationLevel: "RepeatableRead", maxWait: 10000, timeout: 20000 });
}
export async function reviewWebsiteLead(db: PrismaClient, leadId: bigint, reviewerId: bigint, input: z.infer<typeof WebsiteQualificationSchema>) {
  const payloadHash = websiteHash(input);
  return db.$transaction(async tx => {
    const users = await tx.$queryRaw<Array<{ id: bigint }>>`SELECT id FROM users WHERE id=${reviewerId} AND role='user' AND status=1 AND deleted_at IS NULL FOR UPDATE`;
    if (users.length !== 1) throw new WebsiteLeadError("reviewer_unavailable", 403);
    if (input.expectedReviewerId && input.expectedReviewerId !== reviewerId.toString()) throw new WebsiteLeadError("reviewer_changed", 409);
    await tx.$queryRaw`SELECT id FROM leads WHERE id=${leadId} FOR UPDATE`;
    const lead = await tx.lead.findFirst({ where: { id: leadId, sourceType: "website", deletedAt: null,
      OR: [{ userId: reviewerId }, { receiverId: reviewerId }] }, select: { id: true, userId: true, receiverId: true, email: true, phone: true, title: true } });
    if (!lead) throw new WebsiteLeadError("website_lead_not_accessible", 404);
    const source = await tx.websiteLeadSource.findUnique({ where: { leadId } });
    if (!source) throw new WebsiteLeadError("website_source_requires_backfill");
    const prior = await tx.websiteLeadQualification.findUnique({ where: { sourceId_operationKey: { sourceId: source.id, operationKey: input.operationKey } } });
    if (prior) {
      if (prior.reviewerId !== reviewerId || prior.payloadHash !== payloadHash) throw new WebsiteLeadError("review_operation_conflict");
      return { ok: true, replayed: true, id: leadId.toString(), qualification: decision(prior) };
    }
    if (source.qualificationVersion !== input.expectedVersion) throw new WebsiteLeadError("review_version_conflict");
    const last = source.qualificationVersion ? await tx.websiteLeadQualification.findUnique({ where: { sourceId_version: { sourceId: source.id, version: source.qualificationVersion } } }) : null;
    const event = await tx.websiteLeadQualification.create({ data: { sourceId: source.id, version: source.qualificationVersion + 1,
      operationKey: input.operationKey, payloadHash, reviewerId, outcome: input.outcome, reason: input.reason,
      attributionStatus: input.attribution?.status || last?.attributionStatus || "submitted",
      attributionEvidence: input.attribution?.evidence || last?.attributionEvidence || null } });
    if (input.followupNote) {
      const previous = await tx.inquiryTouch.findFirst({ where: { leadId }, orderBy: { id: "desc" }, select: { nextAt: true } });
      await tx.inquiryTouch.create({ data: { leadId, actorId: reviewerId, note: input.followupNote, nextAt: previous?.nextAt } });
    }
    await tx.websiteLeadSource.update({ where: { id: source.id }, data: { qualificationVersion: event.version } });
    if (input.outcome === "qualified" && source.ownerId === lead.userId &&
        (lead.receiverId === null || lead.receiverId === lead.userId) &&
        !await tx.salesMatter.findUnique({ where: { sourceLeadId: lead.id }, select: { id: true } })) {
      await tx.firstContactTask.createMany({ skipDuplicates: true, data: [{
        sourceUserId: lead.userId, groupKey: "web:" + lead.id, websiteLeadId: lead.id,
        peer: lead.email?.trim() || lead.phone?.trim() || lead.title,
        lane: source.siteKey, basis: "官网人工审核",
      }] });
    }
    return { ok: true, replayed: false, id: leadId.toString(), qualification: decision(event) };
  }, { isolationLevel: "ReadCommitted", maxWait: 10000, timeout: 20000 });
}
const Cursor = z.object({ v: z.literal(1), owner: websiteId, site: z.string().nullable(), at: z.string().datetime(), id: websiteId }).strict();
export async function websiteLeadFeed(db: PrismaClient, ownerId: bigint, params: URLSearchParams) {
  if ([...params.keys()].some(k => !["siteKey", "cursor", "limit"].includes(k))) throw new WebsiteLeadError("invalid_parameters", 400);
  if ([...params.keys()].some(k => params.getAll(k).length !== 1)) throw new WebsiteLeadError("duplicate_parameters", 400);
  const site = params.get("siteKey");
  if (site && !WEBSITE_SITES.includes(site as typeof WEBSITE_SITES[number])) throw new WebsiteLeadError("invalid_site", 400);
  const limitRaw = params.get("limit") || "100";
  if (!/^\d{1,3}$/.test(limitRaw) || Number(limitRaw) < 1 || Number(limitRaw) > 100) throw new WebsiteLeadError("invalid_limit", 400);
  const limit = Number(limitRaw);
  let cursor: z.infer<typeof Cursor> | null = null;
  if (params.has("cursor")) {
    try { const raw = params.get("cursor")!; if (raw.length > 1024 || !/^[\w-]+$/.test(raw)) throw Error(); cursor = Cursor.parse(JSON.parse(Buffer.from(raw, "base64url").toString())); }
    catch { throw new WebsiteLeadError("invalid_cursor", 400); }
    if (cursor.owner !== ownerId.toString() || cursor.site !== site) throw new WebsiteLeadError("cursor_scope_mismatch", 400);
  }
  await requireWebsiteOwner(db, ownerId);
  type Row = { id: bigint | null; leadId: bigint; externalLeadId: string; siteKey: string; pageUrl: string | null; domain: string | null;
    utm: Prisma.JsonValue | string | null; productId: string | null; caseId: string | null; provenance: string; qualificationVersion: number; effectiveUpdatedAt: Date; deletedAt: Date | null; scopeRemoved: number; legacyRemark: string | null };
  const rows = await db.$queryRaw<Row[]>(Prisma.sql`
    SELECT s.id, l.id AS leadId, s.external_lead_id AS externalLeadId, s.site_key AS siteKey,
      s.page_url AS pageUrl, s.domain, s.utm, s.product_id AS productId, s.case_id AS caseId, s.provenance,
      s.qualification_version AS qualificationVersion, GREATEST(COALESCE(s.updated_at,l.updated_at),l.updated_at) AS effectiveUpdatedAt, l.deleted_at AS deletedAt,
      CASE WHEN s.id IS NULL THEN l.remark ELSE NULL END AS legacyRemark,
      CASE WHEN l.user_id<>${ownerId} OR l.source_type<>'website' THEN 1 ELSE 0 END AS scopeRemoved
    FROM leads l LEFT JOIN website_lead_sources s ON l.id=s.lead_id
    WHERE (s.owner_id=${ownerId} OR (s.id IS NULL AND l.user_id=${ownerId} AND l.source_type='website'))
      ${site ? Prisma.sql`AND (s.site_key=${site} OR s.id IS NULL)` : Prisma.empty}
      ${cursor ? Prisma.sql`AND (GREATEST(COALESCE(s.updated_at,l.updated_at),l.updated_at)>${new Date(cursor.at)} OR (GREATEST(COALESCE(s.updated_at,l.updated_at),l.updated_at)=${new Date(cursor.at)} AND l.id>${BigInt(cursor.id)}))` : Prisma.empty}
    ORDER BY effectiveUpdatedAt ASC, l.id ASC LIMIT ${limit + 1}`);
  const page = rows.slice(0, limit);
  let unresolvedLegacyCount = 0;
  const projected = await Promise.all(page.map(async row => {
    if (!row.id) {
      const uuid = extractWebsiteLeadId(row.legacyRemark), legacy = legacyWebsiteSource(row.legacyRemark);
      if (!uuid) { unresolvedLegacyCount++; return null; }
      if (site && legacy?.siteKey !== site) { if (!legacy) unresolvedLegacyCount++; return null; }
      return { sourceId: null, crmLeadId: row.leadId.toString(), websiteLeadId: uuid, siteKey: legacy?.siteKey ?? "unknown",
        pageUrl: legacy?.pageUrl ?? null, domain: legacy?.domain ?? null, utm: legacy?.utm ?? null, productId: null, caseId: null,
        provenance: "legacy_unstructured", attribution: { status: "unverified", evidence: null }, qualification: decision(null),
        updatedAt: row.effectiveUpdatedAt.toISOString(), deletedAt: row.deletedAt?.toISOString() ?? null };
    }
    const version = Number(row.qualificationVersion);
    const event = version && !row.scopeRemoved ? await db.websiteLeadQualification.findUnique({ where: { sourceId_version: { sourceId: row.id, version } } }) : null;
    if (row.qualificationVersion && !row.scopeRemoved && !event) throw new WebsiteLeadError("qualification_audit_missing", 503);
    if (row.scopeRemoved) return { sourceId: row.id.toString(), crmLeadId: row.leadId.toString(), websiteLeadId: row.externalLeadId,
      siteKey: row.siteKey, pageUrl: null, domain: null, utm: null, productId: null, caseId: null, provenance: row.provenance,
      attribution: { status: "unavailable", evidence: null }, qualification: decision(null), updatedAt: row.effectiveUpdatedAt.toISOString(),
      deletedAt: row.effectiveUpdatedAt.toISOString(), deletionReason: "out_of_scope" };
    return { sourceId: row.id.toString(), crmLeadId: row.leadId.toString(), websiteLeadId: row.externalLeadId,
      siteKey: row.siteKey, pageUrl: row.pageUrl, domain: row.domain,
      utm: typeof row.utm === "string" ? JSON.parse(row.utm) : row.utm, productId: row.productId, caseId: row.caseId,
      provenance: row.provenance, attribution: { status: event?.attributionStatus || "submitted", evidence: event?.attributionEvidence ?? null },
      qualification: decision(event), updatedAt: row.effectiveUpdatedAt.toISOString(), deletedAt: row.deletedAt?.toISOString() ?? null };
  }));
  const items = projected.filter(item => item !== null);
  const last = page.at(-1);
  const nextCursor = last ? Buffer.from(JSON.stringify({ v: 1, owner: ownerId.toString(), site, at: last.effectiveUpdatedAt.toISOString(), id: last.leadId.toString() })).toString("base64url") : params.get("cursor") || null;
  return { ok: true, items, nextCursor, hasMore: rows.length > limit, unresolvedLegacyCount };
}
