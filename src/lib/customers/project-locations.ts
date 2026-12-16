import "server-only";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { readMatterProjectOriginals } from "@/lib/customer-mail/first-contact";
import { emailAddress } from "@/lib/customer-mail/identity";
import { readMatterEmailEvidence } from "@/lib/customer-mail/matter-email-evidence";
import { prisma } from "@/lib/prisma";
import { marketCode } from "./markets";
import { projectLocationFromOriginal, reconcileProjectLocationClaims, type ProjectLocationClaim } from "./project-location-evidence";

export const projectLocations = z.array(z.object({
  country: z.string().trim().min(1).max(64),
  basis: z.string().trim().min(1).max(500),
}).strict()).max(12).refine(rows => new Set(rows.map(row => row.country.toLowerCase())).size === rows.length, "项目落地国家有重复");

export const projectLocationFields = { id: true, locations: true, locationsReviewedAt: true, createdAt: true } as const;
type Project = Prisma.ProcurementProjectGetPayload<{ select: typeof projectLocationFields }>;
type Evidence = { claim: ProjectLocationClaim; at: Date; kind: "采购原信" | "客户后续来信"; href: string | null };

function locationView(project: Project, evidence: Evidence[]) {
  const parsed = projectLocations.safeParse(project.locations);
  const manual = parsed.success ? parsed.data.filter(location => !/^原首联任务 #[1-9]\d* · 采购原信(?:正文|附件 \d+)明确注明落地国家$/.test(location.basis)) : [];
  const verifiedCodes = new Set(manual.map(location => marketCode(location.country)));
  const reviewedAt = project.locationsReviewedAt ?? (manual.length ? project.createdAt : null);
  const current = evidence.filter(item => !reviewedAt || item.at > reviewedAt).sort((left, right) => +right.at - +left.at);
  const winner = current[0];
  const inferred = manual.length ? undefined : reconcileProjectLocationClaims(current.map(item => item.claim));
  const conflict = manual.length > 0
    ? current.some(item => item.claim.state === "review" || !verifiedCodes.has(marketCode(item.claim.country)))
    : inferred?.state === "review";
  const recorded = manual.map(location => ({ ...location, href: null as string | null }));
  const locations = conflict ? [] : inferred?.state === "located" && winner ? [{
    country: inferred.country,
    basis: `${winner.kind}${inferred.attachment ? `附件 ${inferred.attachment}` : "正文"}明确注明落地国家`,
    href: winner.href,
  }] : recorded;
  return {
    locations, conflict, formCountries: (conflict ? recorded : locations).map(location => location.country),
    sources: conflict ? [...new Map(current.flatMap(item => item.href ? [[item.href, {
      label: `${item.kind}${item.claim.state === "located" ? `（${item.claim.country}）` : "（国家待核）"}`,
      href: item.href,
    }] as const] : [])).values()].slice(0, 5) : [],
  };
}

export async function readProjectLocations(viewerId: bigint, projects: Project[], excluded: bigint[]) {
  const ids = projects.map(project => project.id);
  const matters = ids.length ? await prisma.salesMatter.findMany({
    where: { projectId: { in: ids }, legacyTaskId: { not: null }, id: { notIn: excluded } },
    select: { id: true, projectId: true, assigneeId: true, legacyTaskId: true, contactEmail: true },
    orderBy: { id: "asc" },
  }) : [];
  const originals = await readMatterProjectOriginals(matters.flatMap(matter => matter.legacyTaskId ? [matter.legacyTaskId] : []));
  const originalsByTask = new Map(originals.map(original => [original.taskId, original]));
  const evidenceByProject = new Map<bigint, Evidence[]>();
  function add(projectId: bigint, evidence: Evidence) {
    const items = evidenceByProject.get(projectId) ?? [];
    items.push(evidence);
    evidenceByProject.set(projectId, items);
  }
  const trusted = matters.flatMap(matter => {
    const root = matter.legacyTaskId === null ? undefined : originalsByTask.get(matter.legacyTaskId);
    const contact = emailAddress(matter.contactEmail ?? "");
    if (!root || matter.projectId === null || matter.projectId !== root.projectId || !contact || emailAddress(root.peer) !== contact) return [];
    const claim = projectLocationFromOriginal(root);
    if (claim.state !== "unknown") {
      const href = root.archiveId ? `/dashboard/mail/archive?id=${root.archiveId}` :
        root.inboxId ? "/dashboard/mail/evidence?" + new URLSearchParams({
          source: "inbox", id: String(root.inboxId), account: String(root.accountId), generation: String(root.generation),
        }) : null;
      add(matter.projectId, {
        claim, at: root.at, kind: "采购原信", href: root.custodian === viewerId ? href : null,
      });
    }
    return [{ ...matter, projectId: matter.projectId, root }];
  });
  const projectsByMatter = new Map(trusted.map(matter => [matter.id, matter.projectId]));
  const replies = await readMatterEmailEvidence(viewerId, trusted, trusted.map(({ root }) => ({
    taskId: root.taskId, peer: root.peer, sender: root.peer, messageId: root.messageId, receivedAt: root.at,
  })), { projectLocations: true });
  for (const reply of replies) {
    const projectId = projectsByMatter.get(reply.matterId);
    if (projectId !== undefined && reply.projectLocation) {
      add(projectId, { claim: reply.projectLocation, at: reply.at, kind: "客户后续来信", href: reply.projectLocationHref ?? null });
    }
  }
  return new Map(projects.map(project => [project.id, locationView(project, evidenceByProject.get(project.id) ?? [])]));
}
