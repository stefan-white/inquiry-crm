import { createHash } from "node:crypto";
import type { PrismaClient } from "@/generated/prisma/client";
import { WebsiteLeadError, websiteHash } from "./website-lead-ingest";
import { legacyWebsiteSource } from "./website-leads";
export type LegacyWebsiteRow = { id: bigint; userId: bigint; sourceType: string; leadNo: string; remark: string | null; updatedAt: Date; deletedAt: Date | null };
export function planWebsiteBackfill(rows: LegacyWebsiteRow[], ownerId: bigint) {
  const rejected: Array<{ id: string; reason: string }> = [];
  const entries: Array<{ id: string; fingerprint: string; siteKey: string; externalLeadId: string }> = [];
  const identities = new Set<string>();
  for (const row of rows) {
    const source = legacyWebsiteSource(row.remark);
    const rawUuid = row.remark?.match(/^官网线索ID：([^\r\n]+)$/mu)?.[1]?.trim();
    const numbers = rawUuid ? [rawUuid, rawUuid.toLowerCase()].map(v => `WEB${createHash("sha256").update(v).digest("hex").slice(0, 29).toUpperCase()}`) : [];
    let reason = row.userId !== ownerId || row.sourceType !== "website" ? "outside_scope"
      : !source || !numbers.includes(row.leadNo) ? "legacy_source_unverifiable" : "";
    const identity = source ? `${source.siteKey}:${source.externalLeadId}` : "";
    if (!reason && identities.has(identity)) reason = "duplicate_legacy_identity";
    if (reason || !source) { rejected.push({ id: row.id.toString(), reason }); continue; }
    identities.add(identity);
    entries.push({ id: row.id.toString(), siteKey: source.siteKey, externalLeadId: source.externalLeadId,
      fingerprint: websiteHash({ id: row.id.toString(), owner: row.userId.toString(), leadNo: row.leadNo,
        remarkHash: websiteHash(row.remark), updatedAt: row.updatedAt.toISOString(), deletedAt: row.deletedAt?.toISOString() ?? null }) });
  }
  // Duplicate UUIDs require manual selection of the historical master; never pick the first silently.
  if (rejected.some(v => v.reason === "duplicate_legacy_identity")) throw new WebsiteLeadError("duplicate_legacy_identity");
  return { version: 1, ownerId: ownerId.toString(), entries, rejected };
}
export async function applyWebsiteBackfill(db: PrismaClient, ownerId: bigint, entry: ReturnType<typeof planWebsiteBackfill>["entries"][number]) {
  return db.$transaction(async tx => {
    const owner = await tx.$queryRaw<Array<{ id: bigint }>>`SELECT id FROM users WHERE id=${ownerId} AND role='user' AND status=1 AND deleted_at IS NULL FOR UPDATE`;
    if (owner.length !== 1) throw new WebsiteLeadError("integration_owner_unavailable", 503);
    const id = BigInt(entry.id);
    await tx.$queryRaw`SELECT id FROM leads WHERE id=${id} FOR UPDATE`;
    const row = await tx.lead.findFirst({ where: { id, userId: ownerId, sourceType: "website" } });
    if (!row) throw new WebsiteLeadError("backfill_source_changed");
    const fresh = planWebsiteBackfill([row], ownerId).entries[0];
    if (!fresh || websiteHash(fresh) !== websiteHash(entry)) throw new WebsiteLeadError("backfill_source_changed");
    const source = legacyWebsiteSource(row.remark)!;
    const existing = await tx.websiteLeadSource.findUnique({ where: { leadId: id } });
    if (existing) {
      if (existing.ownerId !== ownerId || existing.externalLeadId !== source.externalLeadId || existing.siteKey !== source.siteKey) throw new WebsiteLeadError("backfill_binding_conflict");
      return { id: entry.id, created: false };
    }
    const duplicate = await tx.websiteLeadSource.findUnique({ where: { ownerId_siteKey_externalLeadId: { ownerId, siteKey: source.siteKey, externalLeadId: source.externalLeadId } } });
    if (duplicate) throw new WebsiteLeadError("backfill_binding_conflict");
    await tx.websiteLeadSource.create({ data: { ...source, ownerId, leadId: id, provenance: "legacy_backfill", payloadHash: null } });
    return { id: entry.id, created: true };
  }, { isolationLevel: "ReadCommitted", maxWait: 10000, timeout: 20000 });
}
