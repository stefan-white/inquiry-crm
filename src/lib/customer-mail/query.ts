import { bindingStamp, channelName, companyKey, publicMailboxes, reviewChannels, salesChannelPolicy } from "./identity";
import {
  bindingSql,
  openReviewDatabase,
  operationsStore,
  readReviewUsers,
  select,
  setting,
  visibleEvidence,
} from "./store";
import type {
  Dossier,
  Piece,
  Proof,
  ReviewBox,
  UnifiedCustomerListItem,
  UnifiedCustomerPage,
  CustomerListFilters,
  FollowGroup,
  HandlerCount,
} from "./types";
import { readProfileFacts } from "./reviewed-profiles";
import { readVerifiedSales, type VerifiedSale } from "./reviewed-sales";
import { marketCode, marketName, type MarketCount } from "../customers/markets";
import { contactStates } from "../customers/timeline";
import {
  customerNextStep,
  manualNextStep,
  customerTitle,
  customerWorkflow,
  followupStatuses,
  recordedDeal,
} from "../customers/service";
import { prisma } from "@/lib/prisma";
import { getCustomerAccessWhere, type TeamUserContext } from "@/lib/team-permissions";

export function proofLink(p: Proof, boxes: ReviewBox[]) {
  const r = p.refs.find((ref) => boxes.some((b) => b.id === ref.box));
  if (!r) return null;
  const box = boxes.find((b) => b.id === r.box)!;
  return r.source === "archive"
    ? "/dashboard/mail/archive?id=" + r.id
    : "/dashboard/mail/evidence?" +
        new URLSearchParams({ source: r.source, id: r.id, account: r.box, generation: String(box.generation) });
}

type CatalogEntry = {
  item: UnifiedCustomerListItem;
  mail: { id: string; dossier: Dossier }[];
  search: string[];
  candidates: string[];
};
const normalizeEmail = (value: string | null | undefined) => value?.trim().toLowerCase() || "";
const unique = (values: string[]) => [...new Set(values)];

// Preserve the spelling in the sender's own display name only when it corroborates the identified organization.
function displayCompany(dossier: Dossier) {
  const name = dossier.organization.name;
  if (!name || name.includes("@")) return null;
  if (!dossier.organization.companyVerified) return name;
  const compare = (value: string) =>
    companyKey(value.replace(/\bholdings?\b/gi, "holding").replace(/\b(?:ltd|limited)\b/gi, "limited"));
  return dossier.contacts.find((contact) => compare(contact) === compare(name)) ?? name;
}

function emptyCounts(): Record<FollowGroup, number> {
  return { 待交接: 0, 跟进中: 0, 沉默: 0, 已丢: 0, 全部: 0 };
}

async function customerCatalog(context: TeamUserContext, scope: Scope | null, includeMarkets = false) {
  const customers = await prisma.customer.findMany({
    where: {
      AND: [await getCustomerAccessWhere(context), { OR: [{ category: null }, { category: { not: "测试数据" } }] }],
    },
    select: {
      id: true,
      userId: true,
      ownerId: true,
      customerName: true,
      country: true,
      companyName: true,
      contactName: true,
      email: true,
      interestedProduct: true,
      status: true,
      followupStatus: true,
      nextAction: true,
      nextFollowupAt: true,
      procurementProjects: {
        where: { sale: { isNot: null } }, take: 1, select: { id: true },
      },
    },
    orderBy: { id: "asc" },
  });
  const ids = customers.map((c) => c.id);
  const ownerIds = [
    ...customers.map((c) => c.ownerId ?? c.userId),
    ...Array.from(scope?.laneOwners.values() ?? [], (id) => BigInt(id)),
  ];
  const [contacts, owners, states, activities] = await Promise.all([
    prisma.customerContact.findMany({
      where: { customerId: { in: ids }, deletedAt: null },
      select: { customerId: true, email: true, name: true },
      orderBy: [{ isPrimary: "desc" }, { id: "asc" }],
    }),
    prisma.user.findMany({
      where: { id: { in: ownerIds }, deletedAt: null },
      select: { id: true, username: true, nickname: true },
    }),
    contactStates(customers),
    prisma.customerActivity.groupBy({
      by: ["customerId"],
      where: { customerId: { in: ids }, mailKey: { not: null } },
      _count: { _all: true },
    }),
  ]);
  const activityCounts = new Map(activities.map((a) => [a.customerId, a._count._all]));
  const peopleById = new Map(owners.map((o) => [String(o.id), o]));
  const peopleByChannel = new Map(
    Array.from(scope?.laneOwners ?? [], ([email, id]) => [channelName(email), peopleById.get(id)]),
  );
  const ownerNames = new Map(owners.map((o) => [o.id, o.nickname || o.username]));
  const people = new Map<bigint, typeof contacts>();
  for (const contact of contacts) {
    const list = people.get(contact.customerId) ?? [];
    list.push(contact);
    people.set(contact.customerId, list);
  }
  const customersById = new Map(customers.map((c) => [String(c.id), c]));
  const byEmail = new Map<string, Set<string>>();
  const entries = new Map<string, CatalogEntry>();
  for (const c of customers) {
    const key = String(c.id),
      peopleForCustomer = people.get(c.id) ?? [];
    const emails = [c.email, ...peopleForCustomer.map((p) => p.email)].map(normalizeEmail).filter(Boolean);
    for (const email of emails) {
      const ids = byEmail.get(email) ?? new Set<string>();
      ids.add(key);
      byEmail.set(email, ids);
    }
    const contact = c.contactName?.trim() || peopleForCustomer[0]?.name || null;
    const ownerId = c.ownerId ?? c.userId;
    const handlerName = ownerNames.get(ownerId) ?? null;
    const title = customerTitle(c.companyName, c.customerName, contact, emails[0]);
    const state = states.get(c.id);
    const flow = customerWorkflow(c, state, ownerNames.has(c.ownerId ?? c.userId));
    const item: UnifiedCustomerListItem = {
      key,
      kind: "crm",
      country: marketCode(c.country),
      title,
      companyPending: !c.companyName?.trim(),
      contact,
      email: emails[0] || null,
      handler: handlerName || "待交接",
      handlerName,
      handlerKey: handlerName ? "user:" + ownerId : null,
      historical: [],
      need: c.interestedProduct,
      progress: flow.followup,
      commercial: c.procurementProjects.length ? "已成交" : flow.deal,
      nextAction: customerNextStep({
        manual: c.nextAction,
        appointment: state?.nextAppointmentAt,
        status: flow.followup,
        last: state?.lastContactAt ?? null,
      }),
      manualPlan: manualNextStep(c.nextAction),
      appointmentAt: state?.nextAppointmentAt ?? null,
      latestAt: state?.lastContactAt ?? null,
      messageCount: activityCounts.get(c.id) ?? 0,
      ambiguous: false,
    };
    entries.set(key, {
      item,
      mail: [],
      candidates: [],
      search: [c.customerName, ...emails, ...peopleForCustomer.map((p) => p.name)],
    });
  }
  if (!scope) return entries;
  const reviewed = await readProfileFacts(scope.own);
  const db = operationsStore(true);
  try {
    if (!db) return entries;
    db.exec("BEGIN");
    if (setting(db, "ready") !== scope.stamp) return entries;
    const rows = db
      .prepare(
        "SELECT id,summary FROM dossiers WHERE state<>'context_only' AND json_extract(summary,'$.intake.reason') IS NOT NULL ORDER BY COALESCE(json_extract(summary,'$.business.last.at'),'') DESC,latest DESC,id",
      )
      .all();
    // Retain correspondence from an identified contact even if that contact never started an inquiry.
    const reviewedPeers = [...reviewed].filter(([, facts]) => facts.some(f => f.field === "registration")).map(([peer]) => peer);
    if (reviewedPeers.length) {
      rows.push(...db.prepare(`SELECT DISTINCT d.id,d.summary FROM dossiers d JOIN membership m ON m.dossier=d.id
        WHERE d.state='context_only' AND m.peer IN (${reviewedPeers.map(() => "?").join(",")}) ORDER BY d.id`).all(...reviewedPeers));
    }
    for (const row of rows) {
      const id = String(row.id),
        dossier = JSON.parse(String(row.summary)) as Dossier;
      const candidates = unique(dossier.peers.flatMap((peer) => [...(byEmail.get(normalizeEmail(peer)) ?? [])]));
      const linked = candidates.length === 1 ? entries.get(candidates[0]) : undefined;
      if (!dossier.intake?.reason) {
        if (linked && dossier.peers.every(peer => reviewed.get(peer)?.some(f => f.field === "registration" && f.value === linked.item.key))) {
          if (!linked.mail.length) linked.item.messageCount = 0;
          linked.mail.push({ id, dossier });
          linked.item.messageCount += dossier.messages;
        }
        continue;
      }
      const mailKey = "mail-" + id;
      const holder = dossier.business.handler;
      const named = ["待交接", "负责人待核实"].includes(holder) ? null : holder.replace(/^已转给 /, "");
      const employee = named ? peopleByChannel.get(named) : null;
      const company = displayCompany(dossier);
      const person = dossier.contacts.find((c) => c !== company && !c.includes("@")) ?? null;
      // A projection can carry a registration's old outcome, even when its mailbox matches several customers.
      const mailDeal = recordedDeal(dossier.commercial) === "已成交" ? "成交登记待核实" : dossier.commercial;
      const entry: CatalogEntry = linked ?? {
        item: {
          key: mailKey,
          kind: "mail",
          country: null,
          title: customerTitle(company, null, person, dossier.peers[0]),
          companyPending: !dossier.organization.companyVerified,
          contact: person,
          email: dossier.peers[0] ?? null,
          handler: holder,
          handlerKey: employee ? "user:" + employee.id : named ? "mail:" + named : null,
          handlerName: employee ? employee.nickname || employee.username : named,
          historical: [],
          progress: dossier.stage,
          commercial: mailDeal,
          need: null,
          nextAction: null,
          latestAt: dossier.business.last?.at ?? null,
          messageCount: 0,
          ambiguous: candidates.length > 1,
        },
        candidates,
        mail: [],
        search: [],
      };
      const customer = linked ? customersById.get(entry.item.key) : undefined;
      if (!entry.mail.length) {
        entry.item.messageCount = 0;
        entry.item.need ||= dossier.business.equipment || dossier.business.need || dossier.intake?.project || null;
        if (customer) {
          entry.item.contact ||= person;
          entry.item.email ||= dossier.peers[0] || null;
          entry.item.title = customerTitle(
            customer.companyName,
            customer.customerName,
            entry.item.contact,
            entry.item.email,
          );
          entry.item.progress = followupStatuses.find((s) => s === customer.followupStatus) ?? dossier.stage;
          entry.item.commercial = customer.procurementProjects.length ? "已成交" : recordedDeal(customer.status) ?? mailDeal;
        }
        const state = customer ? states.get(customer.id) : undefined;
        const last = dossier.business.last;
        const latest =
          [last?.at, state?.lastManualAt]
            .filter((v): v is string => !!v)
            .sort()
            .at(-1) ?? null;
        entry.item.latestAt = latest;
        entry.item.nextAction = customerNextStep({
          manual: customer?.nextAction,
          appointment: state?.nextAppointmentAt,
          status: entry.item.progress,
          handler: holder,
          last: latest,
          lastOutbound: last && /发给(?:客户|对方)/.test(last.label) ? last.at : null,
        });
      }
      if (customer && !customer.companyName?.trim() && entry.item.companyPending && company) {
        entry.item.title = company;
        entry.item.companyPending = !dossier.organization.companyVerified;
      }
      entry.item.historical = unique([...entry.item.historical, ...dossier.business.historical]);
      entry.item.messageCount += dossier.messages;
      entry.search.push(
        ...dossier.peers,
        ...dossier.contacts,
        dossier.organization.name || "",
        dossier.intake?.project || "",
        dossier.business.equipment || "",
        dossier.business.need || "",
      );
      entry.mail.push({ id, dossier });
      if (!linked) entries.set(mailKey, entry);
    }
    // The original author and mailbox must both match before a mail fact can locate a customer.
    const dossierCountries = new Map<string, Set<string>>();
    if (includeMarkets && scope.own.length) {
      const facts = db.prepare(`SELECT DISTINCT d.id, json_extract(e.data,'$.signal.facts.country') AS country
        FROM dossiers d JOIN membership m ON m.dossier=d.id
        JOIN evidence e ON e.bucket=d.bucket AND e.peer=m.peer
        JOIN sources s ON s.src=e.src AND s.id=e.id
        WHERE d.state<>'context_only' AND e.kind IN ('public','in','forward')
        AND json_extract(e.data,'$.author.author')=e.peer AND country IS NOT NULL
        AND s.box IN (${scope.own.map(() => "?").join(",")}) AND ${visibleEvidence}`).all(...scope.own.map(box => box.id));
      for (const fact of facts) {
        const countries = dossierCountries.get(String(fact.id)) ?? new Set<string>();
        countries.add(marketCode(fact.country) ?? "unknown");
        dossierCountries.set(String(fact.id), countries);
      }
    }
    for (const entry of entries.values()) {
      if (entry.item.kind === "mail" && !entry.item.ambiguous) {
        const peers = unique(entry.mail.flatMap(m => m.dossier.peers));
        for (const field of ["company", "country"] as const) {
          const values = peers.map(p => reviewed.get(p)?.find(f => f.field === field)?.value);
          if (!values[0] || !values.every(v => v === values[0])) continue;
          if (field === "country") entry.item.country = marketCode(values[0]);
          else if (entry.item.companyPending) {
            entry.item.title = values[0];
            entry.item.companyPending = false;
          }
        }
      }
      if (includeMarkets && !entry.item.country && !entry.item.ambiguous) {
        const countries = new Set(entry.mail.flatMap(({ id }) => [...(dossierCountries.get(id) ?? [])]));
        if (countries.size === 1) entry.item.country = marketCode([...countries][0]);
      }
      if (entry.mail.length > 1) {
        const ids = entry.mail.map((x) => x.id);
        entry.item.messageCount = Number(
          db.prepare("SELECT count(DISTINCT e.mkey) n" + timelineJoin(ids)).get(...ids)?.n ?? 0,
        );
      }
    }
    return entries;
  } finally {
    db?.close();
  }
}
// Attach an audited sale once, using the reviewed CRM record or a unique exact correspondent.
function attachSales(entries: Map<string, CatalogEntry>, sales: VerifiedSale[]) {
  for (const sale of sales) {
    if (sale.result !== "won") continue;
    const peer = normalizeEmail(sale.peer);
    const matches = !sale.crmId && peer ? [...entries.values()].filter(e =>
      normalizeEmail(e.item.email) === peer || e.mail.some(m => m.dossier.peers.includes(peer))) : [];
    const existing = sale.crmId ? entries.get(sale.crmId) : matches.length === 1 ? matches[0] : undefined;
    if (sale.crmId && (!existing || (peer && normalizeEmail(existing.item.email) !== peer))) continue;
    const title = sale.company || sale.contact || sale.oldLabel || "成交客户";
    if (existing && !existing.item.ambiguous && !existing.item.sale) {
      const item = existing.item;
      item.sale = sale;
      item.country = marketCode(sale.country) ?? item.country;
      item.title = sale.company || (item.title.includes("@") ? title : item.title);
      if (sale.company) item.companyPending = false;
      item.contact ||= sale.contact || null;
      item.need ||= sale.project;
      item.commercial = "已成交";
      existing.search.push(title, sale.role, sale.project, sale.oldLabel || "");
      continue;
    }
    const key = "history-" + sale.slug;
    const dates = sale.proofs.map(p => p.at).sort();
    entries.set(key, { item: { key, kind: "mail", title, sale, country: marketCode(sale.country), companyPending: !sale.company, ambiguous: false,
      contact: sale.contact || null, email: peer || null, need: sale.project, handler: "待交接", handlerKey: null,
      handlerName: null, historical: [], progress: "待交接", commercial: "已成交", nextAction: null,
      latestAt: dates.at(-1) || null, messageCount: new Set(sale.proofs.map(p => p.id)).size },
      search: [title, sale.oldLabel || "", sale.role, sale.project], mail: [], candidates: [] });
  }
}

export async function followupCatalog(context: TeamUserContext, scope: Scope | null) {
  const [entries, sales] = await Promise.all([customerCatalog(context, scope), readVerifiedSales(scope?.own || [])]);
  attachSales(entries, sales);
  return entries;
}

export async function reviewedSaleForKey(context: TeamUserContext, key: string) {
  const scope = await operationsAccess(context);
  if (!scope) return null;
  const sales = await readVerifiedSales(scope.own);
  if (key.startsWith("history-")) return sales.find(s => "history-" + s.slug === key) || null;
  if (!sales.some(s => s.crmId === key)) return null;
  const entries = await customerCatalog(context, scope);
  attachSales(entries, sales);
  return entries.get(key)?.item.sale || null;
}

export async function readUnifiedCustomers(
  context: TeamUserContext,
  scope: Scope | null,
  params: CustomerListFilters,
): Promise<UnifiedCustomerPage> {
  const q = typeof params.q === "string" ? params.q.trim().slice(0, 100) : "";
  const needle = q.toLowerCase();

  const options = new Map<string, HandlerCount>();
  const counts = emptyCounts();
  const handler = typeof params.handler === "string" ? params.handler : "";
  const wonOnly = params.deal === "won";
  const country = params.country === "unknown" ? "unknown" : marketCode(params.country) || "";
  const review = params.review === "companyPending" || params.review === "ambiguous" ? params.review : "";
  const reviewCounts = { companyPending: 0, ambiguous: 0 };
  const overview = !review && !country && !wonOnly && !params.follow && (params.view === "board" || (!q && !handler && !params.page));
  const [catalog, sales] = await Promise.all([customerCatalog(context, scope, overview || !!country), readVerifiedSales(scope?.own || [])]);
  attachSales(catalog, sales);
  const markets = new Map<string, MarketCount>();
  const follow: FollowGroup =
    followupStatuses.find((s) => s === params.follow) ??
    (params.follow === "全部" || review || country || overview || wonOnly || (!params.follow && (q || handler)) ? "全部" : "待交接");
  const sort = params.sort === "asc" ? "asc" : "desc";
  const matched: UnifiedCustomerListItem[] = [];
  let wonCount = 0;
  let allCount = 0;
  for (const { item, search } of catalog.values()) {
    const code = item.country ?? "unknown";
    if ((country && country !== code) || (review && !item[review])) continue;
    const status = followupStatuses.find((s) => s === item.progress);
    if (!status) continue;
    const matches =
      !needle ||
      [...search, item.title, item.contact, item.email, item.need].some((v) => v?.toLowerCase().includes(needle));
    if (item.handlerKey && item.handlerName) {
      const person = options.get(item.handlerKey) ?? {
        key: item.handlerKey,
        name: item.handlerName,
        counts: emptyCounts(),
      };
      if (matches && (!wonOnly || item.commercial === "已成交")) {
        person.counts[status]++;
        person.counts.全部++;
      }
      options.set(person.key, person);
    }
    if (!matches || (handler && handler !== item.handlerKey && handler !== item.handlerName)) continue;
    if (overview) {
      if (item.companyPending) reviewCounts.companyPending++;
      if (item.ambiguous) reviewCounts.ambiguous++;
      const market = markets.get(code) ?? { code, label: marketName(code), count: 0, won: 0 };
      market.count++;
      if (item.commercial === "已成交") market.won++;
      markets.set(code, market);
    }
    allCount++;
    if (item.commercial === "已成交") wonCount++;
    else if (wonOnly) continue;
    counts[status]++;
    counts.全部++;
    matched.push(item);
  }
  matched.sort((a, b) => {
    if (!a.latestAt || !b.latestAt) return Number(!a.latestAt) - Number(!b.latestAt) || a.key.localeCompare(b.key);
    return (
      (sort === "asc" ? a.latestAt.localeCompare(b.latestAt) : b.latestAt.localeCompare(a.latestAt)) ||
      a.key.localeCompare(b.key)
    );
  });
  const rows = follow === "全部" ? matched : matched.filter((item) => item.progress === follow);
  const pages = Math.max(1, Math.ceil(rows.length / 20));
  const page = Math.min(pages, Math.max(1, Number.parseInt(params.page ?? "1", 10) || 1));
  return {
    rows: overview ? [] : rows.slice((page - 1) * 20, page * 20),
    board: overview,
    country,
    markets: [...markets.values()].sort((a, b) => a.label.localeCompare(b.label, "zh-CN")),
    reconciled: sales.filter(s => s.oldLabel).map(s => ({ slug: s.slug, title: s.company || s.contact || s.oldLabel!,
      label: s.oldLabel!, verdict: s.oldStatus || (s.result === "won" ? "已有成交依据" : "交易主体待核实") })),
    wonCount,
    allCount,
    wonOnly,
    review,
    reviewCounts,
    total: rows.length,
    page,
    pages,
    q,
    handler,
    follow,
    sort,
    counts,
    handlers: [...options.values()].sort(
      (a, b) => b.counts.全部 - a.counts.全部 || a.name.localeCompare(b.name, "zh-CN") || a.key.localeCompare(b.key),
    ),
  };
}
function timelineJoin(ids: string[]) {
  return (
    " FROM evidence e JOIN dossiers d ON d.bucket=e.bucket JOIN membership m ON m.dossier=d.id AND m.peer=e.peer WHERE d.id IN (" +
    ids.map(() => "?").join(",") +
    ") AND " +
    visibleEvidence
  );
}
export async function readMailProfile(context: TeamUserContext, key: string, page?: string) {
  const scope = await operationsAccess(context);
  if (!scope) return null;
  const entries = await customerCatalog(context, scope);
  attachSales(entries, await readVerifiedSales(scope.own));
  const entry =
    entries.get(key) ??
    (key.startsWith("mail-")
      ? [...entries.values()].find((e) => e.mail.some((m) => "mail-" + m.id === key))
      : undefined);
  if (!entry?.mail.length) return null;
  const detail = readMailTimeline(
    scope,
    entry.mail.map((m) => m.id),
    page,
  );
  if (!detail) return null;
  return {
    item: entry.item,
    candidates: entry.candidates,
    dossiers: entry.mail.map((m) => m.dossier),
    boxes: scope.own,
    ...detail,
  };
}

export async function ownedMailScope(context: TeamUserContext) {
  const sql = await openReviewDatabase();
  try {
    await sql.query("SET SESSION TRANSACTION READ ONLY");
    const boxes = await select<ReviewBox>(sql, bindingSql);
    const own = boxes.filter((box) => box.uid === String(context.userId));
    const channels = reviewChannels(boxes, await readReviewUsers(sql));
    return { own, laneOwners: channels.owners, stamp: bindingStamp(boxes, channels) };
  } finally {
    await sql.end();
  }
}

export async function operationsAccess(context: TeamUserContext | null) {
  if (!context?.isCompanyManager) return null;
  const scope = await ownedMailScope(context);
  return scope.own.some(box => publicMailboxes().has(box.email)) ? scope : null;
}

type Scope = NonNullable<Awaited<ReturnType<typeof operationsAccess>>>;

export function readMailTimeline(scope: Scope, ids: string[], pageValue?: string, view: "profile" | "handoff" = "profile") {
  const database = operationsStore(true);
  if (!database) return null;
  try {
    database.exec("BEGIN");
    if (setting(database, "ready") !== scope.stamp) return null;
    // A handoff shows excerpts and source links only from the reviewing operator's own mailboxes.
    const ownOnly = view === "handoff";
    const boxes = scope.own.map(box => box.id);
    const join = timelineJoin(ids) + (ownOnly
      ? " AND EXISTS (SELECT 1 FROM sources s WHERE s.src=e.src AND s.id=e.id AND s.box IN (" + boxes.map(() => "?").join(",") + "))"
      : "");
    const args = ownOnly ? [...ids, ...boxes] : ids;
    const order = ownOnly ? "t DESC,e.mkey DESC" : "t,e.mkey";
    const count = Number(database.prepare("SELECT count(DISTINCT e.mkey) n" + join).get(...args)!.n);
    const pages = Math.max(1, Math.ceil(count / 25));
    const page = Math.min(pages, Math.max(1, Number.parseInt(pageValue ?? "1", 10) || 1));
    const keys = database
      .prepare("SELECT e.mkey,min(e.at) t" + join + " GROUP BY e.mkey ORDER BY " + order + " LIMIT 25 OFFSET ?")
      .all(...args, (page - 1) * 25)
      .map((item) => item.mkey);
    const timeline = keys.map((key) => {
      const entries = database
        .prepare("SELECT e.data,e.peer,e.kind,e.lane" + join + " AND e.mkey=? ORDER BY e.at,e.src,e.id")
        .all(...args, key);
      const original = entries.map((entry) => JSON.parse(String(entry.data)) as Piece);
      const head = original.find((item) => item.signal) ?? original[0];
      const labels = [
        ...new Set(
          entries.map(
            (entry, index) =>
              ({
                forward: original[index].humanHandoff ? "人工转交" : "转发留存",
                public: "公共箱收到来信",
                in: "业务员收到来信",
                out: "我方发出",
                receipt: "平台通知",
              })[String(entry.kind)] ?? original[index].label,
          ),
        ),
      ];
      const refs = new Map(
        original.map((item) => {
          const ref = item.proof.refs[0];
          return [ref.source + "/" + ref.id, { ref, href: proofLink(item.proof, scope.own) }];
        }),
      );
      return {
        key: String(key),
        at: head.proof.at,
        labels,
        refs: [...refs.values()],
        topic: head.topic || "",
        occurrence: head.author?.occurrence,
        excerpt:
          head.signal?.facts.authoredExcerpt || head.signal?.facts.summary || head.author?.text.slice(0, 130) || "",
      };
    });
    const mail = database
      .prepare(
        "SELECT DISTINCT e.kind,e.lane,json_extract(e.data,'$.humanHandoff') human, CASE WHEN e.kind IN ('public','in','forward') THEN json_extract(e.data,'$.signal.facts.country') END country" +
          join,
      )
      .all(...args);
    const kinds = new Set(mail.map((item) => String(item.kind)));
    const sources: string[] = (
      [
        ["public", "公共询盘箱来信"],
        ["forward", mail.some((item) => item.human === 1) ? "运营转交" : "转发留存"],
        ["in", "业务员直接收件"],
        ["receipt", "平台通知"],
      ] as const
    )
      .filter(([kind]) => kinds.has(kind))
      .map(([, label]) => label);
    const historical = salesChannelPolicy([]).historical;
    for (const lane of new Set(mail.map((item) => String(item.lane)).filter((lane) => historical.has(lane)))) {
      sources.push("历史通道留存 · " + channelName(lane));
    }
    const countries = [...new Set(mail.flatMap((item) => (typeof item.country === "string" ? [item.country] : [])))];
    return { timeline, page, pages, count, sources, countries };
  } finally {
    database.close();
  }
}
