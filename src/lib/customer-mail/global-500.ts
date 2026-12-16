import { lstat, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { matchCustomerAddresses } from "@/lib/customers/address-book";
import { prisma } from "@/lib/prisma";
import { readSalesMatters } from "@/lib/sales-matters";
import { getCustomerAccessWhere, type TeamUserContext } from "@/lib/team-permissions";
import { emailAddress } from "./identity";
import { shanghaiDay } from "./inquiry-calendar";
import { affiliationOn, rankedAffiliationLedger, rankedKey, rankedRelation, rankedSource } from "./ranked-affiliations";
import { localFolder, openReviewDatabase } from "./store";
import { salesSourceStamps } from "./reviewed-sales";
import type { ReviewBox } from "./types";

const text = z.string().trim().min(1);
const year = z.number().int().min(1900).max(2100);
const rank = z.number().int().min(1).max(500);
const identities = z.object({
  groupKey: rankedKey, buyerKey: rankedKey, needKey: rankedKey.optional(),
  relation: rankedRelation,
  relationshipSource: rankedSource,
}).optional();
const entry = z.object({
  year, rank,
  group: text, buyer: text, need: text,
  id: z.string().regex(/^[1-9]\d{0,18}$/), seal: z.string().regex(/^[a-f0-9]{64}$/),
  identities,
});
const publishedRank = z.object({ groupKey: rankedKey, group: text, rank: rank.nullable(), publishedName: text.optional() });
const snapshot = z.object({
  edition: year, reviewedOn: z.iso.date(), entries: z.array(entry),
  sources: z.array(z.object({ year, url: rankedSource, reviewedOn: z.iso.date() })).optional(),
  ranks: z.array(publishedRank.extend({ year, rank })).optional(),
});
export const global500File = () => join(localFolder(), "operations", "reviewed-global-500.json");

const market = z.object({
  country: text, list: text, url: rankedSource, industrial: z.boolean(),
  edition: year.optional(), publisher: text.optional(), reviewedOn: z.iso.date().optional(),
  entries: z.array(entry.omit({ year: true, rank: true }).extend({ rank: rank.nullable() })),
  ranks: z.array(publishedRank).optional(),
});
const marketsSnapshot = z.object({ reviewedOn: z.iso.date(), markets: z.array(market), history: z.array(market).optional() });
export const national500File = () => join(localFolder(), "operations", "reviewed-national-500.json");
export const rankedAffiliationFile = () => join(localFolder(), "operations", "reviewed-ranked-affiliations.json");

async function readSnapshot<T>(file: string, schema: z.ZodType<T>) {
  const stat = await lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!stat) return null;
  if (!stat.isFile() || stat.mode & 0o077) throw Error("榜单核对资料需要私有文件权限");
  return schema.parse(JSON.parse(await readFile(file, "utf8")));
}

const knownSources: Record<string, { publisher: string; edition: number; fiscal?: boolean }> = {
  "2026《财富》中国500强": { publisher: "财富中文网", edition: 2026 },
  "2025 Fortune India 500": { publisher: "Fortune India", edition: 2025 },
  "WELT Top 500，2024 财年表": { publisher: "WELT", edition: 2024, fiscal: true },
  "2026 Fortune 500": { publisher: "Fortune", edition: 2026 },
  "2026 CEO Score 500": { publisher: "CEO Score", edition: 2026 },
  "2026 VNR500 综合榜": { publisher: "Vietnam Report", edition: 2026 },
  "2026 Expansión 500": { publisher: "Expansión", edition: 2026 },
  "2026 Financial Post FP500": { publisher: "Financial Post", edition: 2026 },
  "РБК 500，2026 年发布": { publisher: "РБК", edition: 2026 },
  "2025 İSO 500 工业榜，2026 年发布": { publisher: "İstanbul Sanayi Odası", edition: 2025 },
};

type RankedPurchase = {
  id: string;
  title: string;
  customer: string;
  customerHref: string | null;
  customerId: string | null;
  project: string | null;
  assignee: string;
  lastAt: string | null;
  next: { title: string; waitFor: string; dueAt: string } | null;
  workbench: string;
};

async function rankedMatterLinks(context: TeamUserContext, ids: string[]) {
  if (!ids.length) return new Map<string, RankedPurchase>();
  const eligible = await prisma.$queryRaw<{ original: string; matterId: bigint }[]>`
    SELECT CAST(a.id AS CHAR) original, s.id matterId
    FROM mail_folder_messages a JOIN inquiry_mail_events e ON e.archive_id=a.id AND e.account_id=a.account_id
      AND e.user_id=a.user_id AND e.generation=a.connection_version AND e.occurred_at=a.occurred_at
    JOIN first_contact_tasks t ON t.anchor_id=e.id AND t.source_user_id=e.user_id
    JOIN sales_matters s ON s.legacy_task_id=t.id
    WHERE a.id IN (${Prisma.join(ids.map(id => BigInt(id)))}) AND a.kind='inbox'
      AND LOWER(TRIM(t.peer))=LOWER(TRIM(e.peer))
      ${context.isCompanyManager ? Prisma.empty : Prisma.sql`AND s.assignee_id=${context.userId}`}`;
  const grouped = Map.groupBy(eligible, row => row.original);
  const unique = [...grouped.values()].filter(rows => rows.length === 1).map(rows => rows[0]);
  const data = await readSalesMatters(context, undefined, unique.map(row => row.matterId));
  const matters = new Map(data.matters.filter(matter => !matter.unverified && matter.customerHref).map(matter => [matter.id, matter]));
  return new Map<string, RankedPurchase>(unique.flatMap(row => {
    const matter = matters.get(String(row.matterId));
    const next = matter?.actions.find(action => !action.done);
    return matter ? [[row.original, {
      id: matter.id, title: matter.title, customer: matter.customer, customerHref: matter.customerHref,
      customerId: matter.customerHref?.match(/^\/dashboard\/customers\/([1-9]\d*)$/)?.[1] ?? null,
      project: matter.project?.title ?? null, assignee: matter.assignee,
      lastAt: [matter.events.find(event => event.kind === "first" || event.kind === "follow")?.at, matter.emailEvents[0]?.at]
        .filter((stamp): stamp is string => !!stamp).sort().at(-1) ?? null,
      next: next ? { title: next.title, waitFor: next.waitFor, dueAt: next.dueAt } : null,
      workbench: context.isCompanyManager ? "/dashboard/operations" : "/dashboard?view=workbench",
    }] as const] : [];
  }));
}

type RankedEntry = Omit<z.infer<typeof entry>, "year" | "rank"> & { year?: number; rank: number | null };
type RankRecord = z.infer<typeof publishedRank> & { year?: number };
const registeredBuyerId = (buyerKey?: string) => /^crm-([1-9]\d{0,18})$/.exec(buyerKey ?? "")?.[1];
type Pending = {
  id: string; group: string; buyer: string; date: string;
  reason: "missing" | "conflict" | "outside_period" | "rank_pending" | "need_pending";
};

export async function readRankedInquiries(context: TeamUserContext, boxes: ReviewBox[]) {
  if (context.isCompanyManager && !boxes.length) return null;
  const [world, national, affiliations] = await Promise.all([
    readSnapshot(global500File(), snapshot), readSnapshot(national500File(), marketsSnapshot),
    readSnapshot(rankedAffiliationFile(), rankedAffiliationLedger),
  ]);
  if (!world && !national) return null;
  const byBuyer = Map.groupBy(affiliations?.affiliations ?? [], record => record.buyerKey);
  const db = await openReviewDatabase();
  try {
    await db.query("SET SESSION TRANSACTION READ ONLY");
    const allMarkets = [...(national?.markets ?? []), ...(national?.history ?? [])];
    const entries = [...(world?.entries ?? []), ...allMarkets.flatMap(m => m.entries)];
    const ids = new Set(entries.map(entry => entry.id));
    const stamps = await salesSourceStamps(db, [...ids]);
    const visible = new Map(stamps.map(s => [s.id, s]));
    const local = new Set(stamps.filter(s => boxes.some(b => b.id === s.box && b.uid === s.uid)).map(s => s.id));
    const links = await rankedMatterLinks(context, context.isCompanyManager ? [...local] : [...visible.keys()]);
    const identityChecks = entries.flatMap(entry => {
      const customerId = registeredBuyerId(entry.identities?.buyerKey);
      const source = visible.get(entry.id);
      const peer = source?.seal === entry.seal ? emailAddress(source.sender) : "";
      return customerId && peer && local.has(entry.id) && !links.has(entry.id) ? [{ customerId, peer }] : [];
    });
    const verifiedCustomers = new Map<string, string>();
    if (identityChecks.length) {
      const peers = [...new Set(identityChecks.map(check => check.peer))];
      const customerIds = [...new Set(identityChecks.map(check => check.customerId))].map(BigInt);
      const access = await getCustomerAccessWhere(context);
      const [addressMatches, accessibleCustomers] = await Promise.all([
        matchCustomerAddresses(prisma, peers, null),
        prisma.customer.findMany({
          where: { AND: [access, { publicSeaStatus: "private", id: { in: customerIds } }] },
          select: { id: true },
        }),
      ]);
      const matchesByPeer = Map.groupBy(addressMatches.filter(match => match.visibility !== "test"), match => match.email);
      const allowed = new Set(accessibleCustomers.map(customer => String(customer.id)));
      for (const { customerId, peer } of identityChecks) {
        const matches = matchesByPeer.get(peer);
        if (matches?.length === 1 && String(matches[0].id) === customerId && allowed.has(customerId))
          verifiedCustomers.set(peer, customerId);
      }
    }
    const pending = new Map<string, Pending>();
    function verified<T extends RankedEntry>(entries: T[], ranks: RankRecord[] = []) {
      const rankRecords: RankRecord[] = [...ranks, ...entries.flatMap(item => item.identities ? [{
        year: item.year, groupKey: item.identities.groupKey, group: item.group, rank: item.rank,
      }] : [])];
      const documentedRanks = Map.groupBy(rankRecords, item => JSON.stringify([item.year ?? null, item.groupKey]));
      const rows = entries.flatMap(({ seal, identities: identityKeys, ...item }) => {
        const source = visible.get(item.id);
        const linked = links.get(item.id);
        const canOpen = local.has(item.id);
        if (source?.seal !== seal || (!canOpen && (context.isCompanyManager || !linked))) return [];
        const date = source.receivedAt.toISOString();
        const review = (reason: Pending["reason"], group = item.group) => {
          if (context.isCompanyManager && canOpen) pending.set(JSON.stringify([item.id, group, reason]),
            { id: item.id, group, buyer: item.buyer, date, reason });
        };
        const registeredBuyer = linked?.customerId ? `crm-${linked.customerId}` : null;
        const buyerKeys = new Set([registeredBuyer, identityKeys?.buyerKey]);
        const recorded = affiliationOn([...buyerKeys].flatMap(key => key ? byBuyer.get(key) ?? [] : []),
          shanghaiDay(source.receivedAt));
        if (recorded.status === "conflict" || recorded.status === "outside_period") {
          review(recorded.status);
          return [];
        }
        const dated = recorded.status === "verified" ? recorded.record : null;
        let group = item.group;
        let rank = item.rank;
        let publishedName: string | undefined;
        const groupKey = dated?.groupKey ?? identityKeys?.groupKey ?? item.group;
        const buyerKey = dated?.unitKey ?? identityKeys?.buyerKey ?? linked?.customerHref ?? item.buyer;
        if (dated) {
          const proofs = documentedRanks.get(JSON.stringify([item.year ?? null, groupKey])) ?? [];
          const published = new Set(proofs.map(proof => JSON.stringify([proof.group, proof.rank])));
          if (published.size !== 1) {
            review("rank_pending", proofs[0]?.group);
            return [];
          }
          ({ group, rank, publishedName } = proofs[0]);
        }
        const relationshipVerified = !!(dated || identityKeys);
        if (!relationshipVerified) review("missing");
        const customerId = identityKeys && canOpen && verifiedCustomers.get(emailAddress(source.sender));
        const customerHref = linked?.customerHref ?? (customerId && customerId === registeredBuyerId(identityKeys?.buyerKey)
          ? `/dashboard/customers/${customerId}` : null);
        const reviewedNeed = identityKeys?.needKey;
        const needVerified = relationshipVerified && !!(linked || reviewedNeed);
        if (relationshipVerified && !needVerified) review("need_pending", group);
        const needKey = linked ? `matter/${linked.id}` : reviewedNeed ? `reviewed/${reviewedNeed}` : `archive/${item.id}`;
        return [{ ...item, group, rank, publishedName, groupKey, buyerKey, needKey, needVerified, reviewedNeed, linked: linked ?? null, customerHref, canOpen,
          need: canOpen ? item.need : linked?.title ?? item.need,
          buyer: canOpen ? item.buyer : linked?.customer ?? item.buyer,
          relationshipVerified, relationshipSource: canOpen ? dated?.source ?? identityKeys?.relationshipSource ?? null : null,
          relation: dated?.relation ?? identityKeys?.relation ?? null,
          relationshipPeriod: dated ? { from: dated.validFrom, until: dated.validUntil, reviewedOn: dated.reviewedOn } : null,
          date }];
      });
      const byOriginal = Map.groupBy(rows.filter(row => row.relationshipVerified), row => JSON.stringify([row.year ?? null, row.id]));
      const conflicted = new Set([...byOriginal].filter(([, candidates]) =>
        new Set(candidates.map(row => JSON.stringify([row.groupKey, row.buyerKey]))).size > 1).map(([identity]) => identity));
      const byNeed = Map.groupBy(rows.filter(row => row.linked && row.reviewedNeed && !conflicted.has(JSON.stringify([row.year ?? null, row.id]))),
        row => JSON.stringify([row.year ?? null, row.groupKey, row.buyerKey, row.reviewedNeed]));
      const needs = new Map<string, Omit<(typeof rows)[number], "reviewedNeed"> & { originals: { id: string; date: string }[] }>();
      rows.sort((first, second) => Number(!first.linked) - Number(!second.linked) || first.date.localeCompare(second.date));
      for (const { reviewedNeed, ...row } of rows) {
        if (conflicted.has(JSON.stringify([row.year ?? null, row.id]))) {
          if (context.isCompanyManager && row.canOpen) pending.set(JSON.stringify([row.id, row.group, "conflict"]),
            { id: row.id, group: row.group, buyer: row.buyer, date: row.date, reason: "conflict" });
          continue;
        }
        const linkedNeed = byNeed.get(JSON.stringify([row.year ?? null, row.groupKey, row.buyerKey, reviewedNeed])) ?? [];
        const matterIds = new Set(linkedNeed.map(item => item.needKey));
        const needKey = !row.linked && matterIds.size === 1 ? linkedNeed[0].needKey : row.needKey;
        const identity = JSON.stringify([row.year ?? null, row.groupKey, row.buyerKey, needKey]);
        const first = needs.get(identity);
        const original = { id: row.id, date: row.date };
        if (!first) needs.set(identity, { ...row, needKey, originals: row.canOpen ? [original] : [] });
        else if (row.canOpen && !first.originals.some(item => item.id === original.id)) first.originals.push(original);
      }
      return [...needs.values()];
    }
    const needs = verified(world?.entries ?? [], world?.ranks);
    const logoFiles = new Set(national ? await readdir(join(process.cwd(), "public", "brand", "companies")).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    }) : []);
    const markets = allMarkets.flatMap(({ entries, ranks, ...market }) => {
      const companies = verified(entries, ranks).map(company => ({
        ...company,
        logo: logoFiles.has(company.group + ".webp") ? "/brand/companies/" + encodeURIComponent(company.group) + ".webp" : null,
      }));
      const provenance = knownSources[market.list];
      return companies.length ? [{
        ...market, companies, edition: market.edition ?? provenance?.edition ?? null,
        publisher: market.publisher ?? provenance?.publisher ?? null, fiscal: !market.edition && !!provenance?.fiscal,
        reviewedOn: market.reviewedOn ?? national!.reviewedOn,
      }] : [];
    });
    if (!needs.length && !markets.length && !pending.size) return null;
    return {
      world: world && needs.length ? { edition: world.edition, reviewedOn: world.reviewedOn, needs,
        sources: [...new Set(needs.map(need => need.year))].map(year => world.sources?.find(item => item.year === year) ??
          { year, reviewedOn: world.reviewedOn, url: `https://fortune.com/ranking/global500/${year}/` }),
      } : null,
      national: national && markets.length ? { reviewedOn: national.reviewedOn, markets } : null,
      pending: [...pending.values()].sort((first, second) => second.date.localeCompare(first.date)),
    };
  } finally {
    await db.end();
  }
}
