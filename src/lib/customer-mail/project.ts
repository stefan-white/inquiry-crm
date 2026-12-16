import {
  digest,
  intakeSignals,
  leadDetails,
  type Occurrence,
  sameConversation,
  type Signal,
  type UnmatchedForward,
} from "./classify";
import {
  type AuthorProof,
  contactValue,
  channelName,
  type Channels,
  companyKey,
  companyValue,
  type Organization,
  ownerIdentity,
  resolveOrganization,
  salesChannelPolicy,
  type WebEntity,
} from "./identity";
import { atomic, type DirectoryFacts, visibleEvidence } from "./store";
import type { Dossier, Field, Finding, Proof, ReviewBox, ReviewRow } from "./types";
import { recordedDeal } from "@/lib/customers/service";
import type { DatabaseSync } from "node:sqlite";

function requestType(text: string) {
  if (!text || /〔敏感信息已隐藏〕|\b(?:no longer|not|never|do[n’']t|if|unless)\b|无需|不需|不要|如果|假如/i.test(text))
    return "";
  const asking =
    /[?？]|\b(?:please|kindly|could you|can you|would you|request(?:ing)?|inquir(?:e|ing)|we (?:seek|need|want|would like))\b|请|求购|需要|询问|咨询/i.test(
      text,
    );
  if (
    /询价|\bRFQ\b/i.test(text) ||
    (asking && /报价|价格|\b(?:quot(?:e|ation)|pricing|price|costings?|devis)\b/i.test(text))
  )
    return "询问报价";
  if (asking && /交期|交货|\b(?:lead time|delivery time)\b/i.test(text)) return "询问交期";
  if (asking && /参数|规格|\b(?:specifications?|technical (?:details|data))\b/i.test(text)) return "索取技术参数";
  if (asking && /目录|样本|\bcatalog(?:ue)?\b/i.test(text)) return "索取产品资料";
  if (
    /求购|(?:需要|希望|计划|想要)(?:采购|购买)|\b(?:looking for|interested in|(?:need|want|wish|like) to (?:purchase|buy))\b/i.test(
      text,
    )
  )
    return "咨询采购";
  return "";
}

type SalesPolicy = ReturnType<typeof salesChannelPolicy>;

function businessConclusion(
  row: ReviewRow,
  signals: Signal[],
  policy: SalesPolicy,
  owners: string[],
  supported: (finding?: Finding) => boolean,
  now: number,
  organization: Organization,
  buyingRequests?: Signal[],
  historicalOccurrences: Proof[] = [],
) {
  const ordered = [...signals].sort((a, b) => b.proof.at.localeCompare(a.proof.at));
  const direct = ordered.filter((s) => s.kind === "in" || s.kind === "public" || s.kind === "out");
  const latest = direct[0];
  const past = new Set(
    [...row.lanes, ...owners, ...row.files.map((f) => f.owner ?? ""), ...ordered.map((s) => s.lane)].filter((lane) =>
      policy.historical.has(lane),
    ),
  );
  const previousDates = [
    ...historicalOccurrences.map((p) => p.at),
    ...ordered.filter((s) => past.has(s.lane)).map((s) => s.proof.at),
    ...row.evidence.filter((e) => [...past].some((lane) => e.label === "公共箱转至 " + lane)).map((e) => e.proof.at),
  ];
  const after = previousDates.sort().at(-1);
  // A forward, a Cc, one outbound message, or a salesperson's name in the CRM is not a handover.
  const eligible = direct.filter(
    (s) => policy.active.has(s.lane) && s.facts.substantial && (!past.size || (after && s.proof.at > after)),
  );
  const incoming = eligible.filter((s) => s.kind === "in");
  const pairs = new Map<string, Proof[]>();
  for (const out of eligible) {
    if (out.kind !== "out" || pairs.has(out.lane)) continue;
    const inbound = incoming.find((s) => sameConversation(s, out));
    if (inbound)
      pairs.set(
        out.lane,
        [inbound.proof, out.proof].sort((a, b) => a.at.localeCompare(b.at)),
      );
  }
  const assigned = [...new Set(owners.filter((o) => policy.active.has(o)))];
  const forward =
    row.assignment === "forward" && row.lanes.length === 1 && policy.active.has(row.lanes[0]) ? row.lanes[0] : null;
  let handler = "负责人待核实",
    handlerBasis = "暂无明确接手记录",
    pair: Proof[] = [];
  if (
    pairs.size === 1 &&
    (past.size ||
      (assigned.length <= 1 && (!assigned.length || pairs.has(assigned[0])) && (!forward || pairs.has(forward))))
  ) {
    const [lane, proofs] = [...pairs][0];
    handler = channelName(lane);
    handlerBasis = past.size ? "后续与客户已有往返" : "与客户已有往返";
    pair = proofs;
  } else if (past.size && !pairs.size) {
    handler = "待交接";
    handlerBasis = "尚未确认在岗接手人";
  } else if (
    pairs.size > 1 ||
    (pairs.size && assigned.length) ||
    row.assignment === "conflict" ||
    assigned.length > 1
  ) {
    handlerBasis = "经办记录需核对";
  } else if (!pairs.size && assigned.length === 1 && (!forward || forward === assigned[0])) {
    handler = channelName(assigned[0]);
    handlerBasis = "档案登记负责人";
  } else if (!pairs.size && forward && !assigned.length) {
    handler = "已转给 " + channelName(forward);
    handlerBasis = "接手情况待确认";
  } else if (!assigned.length && row.missedThreads.length && !pairs.size) {
    handler = "待交接";
    handlerBasis = "本地归档尚未找到转交证据";
  }
  const fields = row.fields;
  const company = organization.companyVerified ? organization.name : null;
  const otherRole =
    !buyingRequests?.length &&
    ["协会往来", "会务或会员往来", "供应方来信", "中介或代理来信", "平台往来", "内部往来"].includes(organization.role);
  const person = supported(fields.contact) ? contactValue(fields.contact?.value) : null;
  const contact =
    person &&
    person !== organization.name &&
    !/^(?:unknown|none|null|n\/?a|buyer|customer|未知|未提供|待核实|客户)$|\bsecretariat\b|秘书处|采购部/i.test(person)
      ? person
      : null;
  const request = buyingRequests
    ? [...buyingRequests]
        .reverse()
        .find((s) => requestType(s.facts.summary) || requestType(s.facts.authoredExcerpt) || s.facts.equipment)
    : !otherRole
      ? ordered.find((s) => s.kind !== "out" && s.facts.ask && s.facts.substantial && requestType(s.facts.summary))
      : undefined;
  const need =
    requestType(request?.facts.summary ?? "") ||
    (buyingRequests ? requestType(request?.facts.authoredExcerpt ?? "") : "");
  const equipment =
    request?.facts.equipment || (!otherRole && supported(fields.equipment) ? fields.equipment?.value : "") || null;
  const equipmentInRequest = !!request?.facts.equipment;
  const latestLabel =
    latest?.kind === "out"
      ? policy.active.has(latest.lane) || policy.historical.has(latest.lane)
        ? "业务员发给客户"
        : "我方邮箱发给客户"
      : latest?.facts.ask && requestType(latest.facts.summary)
        ? "客户来信 · " + requestType(latest.facts.summary)
        : "客户来信";
  const last = latest
    ? {
        at: latest.proof.at,
        label: otherRole ? (latest.kind === "out" ? "我方发给对方" : "对方来信") : latestLabel,
        proof: latest.proof,
      }
    : null;
  const follow =
    handler === "待交接"
      ? "后续跟进待核实"
      : latest?.kind === "out"
        ? pair.length
          ? "已有双向往来"
          : "已留存发给客户的邮件"
        : latest
          ? "后续回复待核实"
          : "跟进情况待核实";
  const old = last && now - Date.parse(last.at) > 90 * 86400000;
  const action = otherRole
    ? handler === "待交接"
      ? "核对最近往来，确认一位在岗接手人。"
      : "核对往来目的，确认后续联系人。"
    : handler === "待交接"
      ? "核对原询盘，确认一位在岗接手人。"
      : handler === "负责人待核实"
        ? "核对经办记录，确认由谁继续跟进。"
        : handler.startsWith("已转给 ")
          ? "向收件业务员确认是否已接手。"
          : old
            ? "先向经办人确认项目近况，再决定是否联系客户。"
            : !need && !equipment
              ? "先核实客户的具体需求。"
              : latest?.kind === "out"
                ? "查看客户是否已回复，确认下一次跟进时间。"
                : need === "询问报价"
                  ? "先核对是否已经报价，再安排回复。"
                  : "核对最近来信，确认下一步回复。";
  return {
    company,
    contact,
    equipment,
    equipmentInRequest,
    need: need || null,
    requestProof: request?.proof ?? null,
    handler,
    handlerBasis,
    follow,
    action,
    last,
    pair,
    historical: [...past].map(channelName),
    owners: owners.map(channelName),
  };
}

export type BusinessConclusion = ReturnType<typeof businessConclusion>;

const mark = (label: string, s: Signal) => ({ label, proof: s.proof });

const distinct = <T>(values: T[]) => [...new Set(values)];

const newest = (a: Signal, b: Signal) => b.proof.at.localeCompare(a.proof.at) || a.key.localeCompare(b.key);

function matchingThread(a: Signal, b: Signal) {
  return (
    a.peer === b.peer &&
    (a.thread === b.thread ||
      a.quotedTopic === b.thread ||
      b.quotedTopic === a.thread ||
      (!!a.parent && a.parent === b.mid) ||
      (!!b.parent && b.parent === a.mid))
  );
}

type Pair = { incoming: Signal; outgoing: Signal };

function salesPairs(group: Signal[]) {
  const replies = group.filter((s) => s.kind === "out" && s.facts.substantial);
  const receipts = group.filter((s) => s.kind === "in" && s.facts.substantial);
  const pairs = new Map<string, Pair[]>();
  for (const outgoing of replies) {
    const incoming =
      receipts.find((s) => s.lane === outgoing.lane && matchingThread(s, outgoing)) ??
      group.find(
        (s) =>
          s.kind === "public" &&
          s.facts.ask &&
          !!s.mid &&
          s.mid === outgoing.parent &&
          s.peer === outgoing.peer &&
          s.proof.at <= outgoing.proof.at,
      );
    if (!incoming) continue;
    const list = pairs.get(outgoing.lane) ?? [];
    list.push({ incoming, outgoing });
    pairs.set(outgoing.lane, list);
  }
  return pairs;
}

// A customer keeps their evidenced owner. A later, different project can still lack a handoff.
// For known customers, leave ambiguous subject changes out if there is any subsequent handling.
function missedPublicThreads(group: Signal[], unresolved: UnmatchedForward[], hasOwnerEvidence: boolean) {
  const asks = group.filter((s) => s.kind === "public" && s.facts.ask);
  const handling = group.filter((s) => s.kind === "forward" || (s.kind === "out" && s.facts.substantial));
  const lastContact = group.find(
    (s) => s.kind === "forward" || (["in", "out"].includes(s.kind) && s.facts.substantial),
  );
  const gaps = new Map<string, Signal>();
  for (const ask of asks) {
    if (handling.some((s) => matchingThread(ask, s))) continue;
    if (unresolved.some((f) => f.thread === ask.thread && f.proof.at >= ask.proof.at)) continue;
    if (
      hasOwnerEvidence &&
      (ask.proof.at <= (lastContact?.proof.at ?? "") ||
        ask.thread === ask.key ||
        /^(?:rfq|inquir[ey]|enquir[ey]|quotation|quote|询盘|询价|报价)$/i.test(ask.thread))
    )
      continue;
    const key = JSON.stringify([ask.peer, ask.thread]);
    if (!gaps.has(key)) gaps.set(key, ask);
  }
  return [...gaps.values()];
}

function summarizeAssignment(
  group: Signal[],
  unresolved: UnmatchedForward[],
  pairs: Map<string, Pair[]>,
  gaps: Signal[],
) {
  const forwards = group.filter((s) => s.kind === "forward");
  const lanes = distinct(forwards.map((s) => s.lane)).sort();
  const evidence: ReviewRow["evidence"] = [];
  function pairProof(p: Pair) {
    evidence.push(
      mark(p.incoming.kind === "public" ? "运营收到原询盘" : "客户致业务员", p.incoming),
      mark("业务员致客户", p.outgoing),
    );
  }
  function result(assignment: ReviewRow["assignment"], basis: string, lanes: string[] = [], high = false) {
    return { assignment, basis, lanes, high, evidence };
  }
  for (const lane of lanes)
    evidence.push(
      mark(
        "公共箱转至 " + lane,
        forwards.find((s) => s.lane === lane)!,
      ),
    );
  if (lanes.length === 1) {
    const pair = pairs.get(lanes[0])?.[0];
    if (pair) pairProof(pair);
    return result("forward", "公共箱转发原件中已识别客户，收件业务员唯一。", lanes, true);
  }
  if (lanes.length > 1) {
    const since = forwards[0].proof.at;
    const later = (p: Pair) =>
      p.outgoing.proof.at >= since &&
      (p.incoming.proof.at >= since || (!!p.outgoing.parent && p.outgoing.parent === p.incoming.mid));
    const active = [...pairs].filter(([, ps]) => ps.some(later));
    if (active.length === 1 && lanes.includes(active[0][0])) {
      pairProof(active[0][1].find(later)!);
      return result(
        "forward",
        "运营曾转给多人，最后一次转发后仅一位收件业务员有可核对的客户往返。",
        [active[0][0]],
        true,
      );
    }
    for (const [, ps] of active) pairProof(ps[0]);
    return result("conflict", "运营转给多位业务员，后续往来未能确定唯一接手人。", lanes);
  }
  for (const [, ps] of pairs) pairProof(ps[0]);
  if (pairs.size === 1)
    return result("takeover", "未找到明确运营转发，同一客户与业务员的业务来信及发信可相互核对。", [...pairs.keys()]);
  if (pairs.size > 1)
    return result("conflict", "未找到运营转发，多位业务员分别与客户有实质往返。", [...pairs.keys()].sort());
  if (gaps.length) {
    evidence.push(mark("公共箱收到采购或项目请求", gaps[0]));
    return result("missed", "已查公共箱转发和各业务员通道，未找到对应询盘的转发原件或接手往返。");
  }
  const operations = group.filter((s) => s.kind === "public" && (s.facts.ask || s.facts.business));
  const ask = operations.find((s) => s.facts.ask);
  if (operations.length) {
    const anchor = ask || operations[0];
    evidence.push(mark(ask ? "公共箱收到采购或项目请求" : "公共箱来信，采购意图待辨别", anchor));
    const weak = unresolved.find((f) => operations.some((s) => s.thread === f.thread && s.proof.at <= f.proof.at));
    if (weak) {
      evidence.push({ label: "同主题转发缺少可识别的原发件人", proof: weak.proof });
      return result("uncertain", "找到同主题转发，原客户身份尚未对上。");
    }
    const outgoing = group.find(
      (s) =>
        s.kind === "out" &&
        s.facts.substantial &&
        operations.some((o) => matchingThread(s, o) && o.proof.at <= s.proof.at),
    );
    if (outgoing) {
      evidence.push(mark("业务员曾向该客户发信", outgoing));
      return result("uncertain", "有同主题业务员发信，缺少可核对的接手往返。");
    }
    if (ask) return result("uncertain", "该主题有业务经办记录，接手关系尚待核对。");
    return result("uncertain", "公共箱有业务来信，尚缺明确采购请求。");
  }
  evidence.push(mark(group[0].kind === "receipt" ? "平台订单回执" : "客户业务往来", group[0]));
  return result("history", "已找到业务邮件，暂缺运营转发或双向接手依据。");
}

function setField(row: ReviewRow, field: Field, value: string | null | undefined, basis: string, ...items: Signal[]) {
  if (value) row.fields[field] = { value, basis, proofs: items.map((s) => s.proof) };
}

function summarizeCorrespondence(
  group: Signal[],
  targets: string[],
  directory: DirectoryFacts,
  channels: Channels,
  unresolved: UnmatchedForward[],
  at: Date,
  key: string,
): ReviewRow | null {
  group.sort(newest);
  const incoming = group.filter((s) => ["public", "in", "forward"].includes(s.kind));
  const pairs = salesPairs(group);
  if (
    !pairs.size &&
    !group.some(
      (s) =>
        s.kind === "forward" ||
        s.kind === "receipt" ||
        s.facts.act ||
        ((s.kind === "in" || s.kind === "public") && (s.facts.ask || s.facts.business)),
    )
  )
    return null;
  const gaps = missedPublicThreads(group, unresolved, pairs.size > 0 || group.some((s) => s.kind === "forward"));
  const ownership = summarizeAssignment(group, unresolved, pairs, gaps);
  const peers = distinct(group.map((s) => s.peer)).sort();
  const files = targets.flatMap((id) => {
    const file = directory.filesById.get(id);
    if (!file) return [];
    const { company, contact, country, equipment, follow, deal, owner, summary } = file;
    return [{ id, company, contact, country, equipment, follow, deal, owner, summary }];
  });
  const row: ReviewRow = {
    key: digest(key).slice(0, 24),
    peers,
    last: group[0].proof.at,
    messages: new Set(group.map((s) => s.key)).size,
    files,
    ...ownership,
    ownerId: ownership.lanes.length === 1 ? (channels.owners.get(ownership.lanes[0]) ?? null) : null,
    missedThreads: gaps.map((s) => ({ request: s.facts.summary, proof: s.proof })),
    fields: {},
    companyVerified: false,
  };
  if (files.length > 1 && row.high) {
    row.high = false;
    row.basis += " 此邮箱关联多个客户档案，归属只定位到该邮箱的往来。";
  }
  const signed = incoming
    .filter((s) => s.facts.company)
    .map((s) => ({
      value: s.facts.company!,
      basis: s.kind === "forward" ? "转发原信中的公司自述或署名" : "客户公司自述或署名",
      proofs: [s.proof],
    }));
  const reviewed = peers.flatMap((p) => directory.known.get(p) ?? []);
  const names = new Map<string, Finding>();
  const disputed = peers.some((p) => directory.disputed.has(p));
  for (const f of [...reviewed, ...signed]) {
    const name = companyValue(f.value);
    if (name && !names.has(companyKey(name))) names.set(companyKey(name), { ...f, value: name });
  }
  const nameConflict = names.size > 1 || (disputed && reviewed.length === 0) || files.length > 1;
  if (!nameConflict && names.size === 1) {
    row.fields.company = [...names.values()][0];
    row.companyVerified = true;
  }
  for (const field of ["contact", "country", "equipment", "summary"] as const) {
    const item = incoming.find((s) => s.facts[field]);
    if (item)
      setField(
        row,
        field,
        item.facts[field],
        {
          contact: "客户署名或发件人姓名",
          country: "客户自述、填写字段或署名地址",
          equipment: "询盘或业务来信中的设备名称",
          summary: "采购请求摘录",
        }[field],
        item,
      );
  }
  const deals = group.filter((s) => s.facts.act);
  const won = deals.find((s) => s.facts.act!.kind !== "明确丢单");
  const lost = deals.find((s) => s.facts.act!.kind === "明确丢单");
  if (won && lost) setField(row, "deal", "成交与丢单凭据并存", "同一客户存在不同项目结果，需按原件区分。", won, lost);
  else if (won || lost) {
    const item = (won || lost)!;
    setField(row, "deal", won ? "已成交" : "丢单", item.facts.act!.kind + " · " + item.facts.act!.excerpt, item);
  }
  if (lost && !won) setField(row, "follow", "已丢", "客户明确选择其他供应商", lost);
  else if (row.assignment === "missed")
    row.fields.follow = {
      value: "待交接",
      basis: "公共箱来信尚缺转发与接手记录",
      proofs: [row.evidence[0].proof],
    };
  else if (pairs.size) {
    const latest = Array.from(pairs.values())
      .flat()
      .flatMap((p) => [p.incoming, p.outgoing])
      .sort(newest)[0];
    const quiet = +at - Date.parse(latest.proof.at) > 90 * 86400000;
    setField(
      row,
      "follow",
      quiet ? "沉默" : "跟进中",
      quiet ? "距最近可核对的业务往返已超过 90 天" : "最近 90 天内有业务往返",
      latest,
    );
  }
  return row;
}

function groupCorrespondence(
  items: Signal[],
  directory: DirectoryFacts,
  channels: Channels,
  unresolved: UnmatchedForward[],
  at: Date,
) {
  const ids = new Map<string, Set<string>>();
  for (const s of items) {
    const files = ids.get(s.peer) ?? new Set(directory.targets.get(s.peer) ?? []);
    for (const id of s.fileIds ?? []) if (directory.filesById.has(id)) files.add(id);
    ids.set(s.peer, files);
  }
  const groups = new Map<string, Signal[]>();
  for (const s of items) {
    const files = ids.get(s.peer)!;
    const key = files.size === 1 ? "file:" + [...files][0] : "peer:" + s.peer;
    const group = groups.get(key) ?? [];
    group.push(s);
    groups.set(key, group);
  }
  const rows: ReviewRow[] = [];
  for (const [key, group] of groups) {
    const row = summarizeCorrespondence(group, [...ids.get(group[0].peer)!], directory, channels, unresolved, at, key);
    if (row) rows.push(row);
  }
  return rows.sort((a, b) => b.last.localeCompare(a.last) || a.key.localeCompare(b.key));
}

export type Passage = { part: "authored"; text: string };

type ProjectContext = {
  boxes: ReviewBox[];
  channels: Channels;
  directory: DirectoryFacts;
  manual: Map<string, WebEntity>;
  baseline: Record<string, number>;
};

function fallback(peer: string, ctx: ProjectContext): ReviewRow {
  const files = [...(ctx.directory.targets.get(peer) ?? [])].flatMap((x) => ctx.directory.filesById.get(x) ?? []);
  return {
    key: peer,
    peers: [peer],
    last: "",
    messages: 0,
    files,
    assignment: "uncertain",
    lanes: [],
    ownerId: null,
    high: false,
    basis: "",
    missedThreads: [],
    evidence: [],
    fields: {},
    companyVerified: false,
  };
}

function conclude(
  peers: string[],
  packets: Occurrence[],
  ctx: ProjectContext,
  web: Map<string, WebEntity>,
  now: number,
) {
  const reps = salesChannelPolicy(ctx.channels.lanes);
  const authors: AuthorProof[] = packets.flatMap((p) => (p.piece.author ? [p.piece.author] : []));
  const {
    admissions,
    related: items,
    channelProofs,
  } = intakeSignals(packets, new Set(peers.filter((p) => ctx.directory.targets.has(p))));
  const intake = leadDetails(admissions, items, now),
    hasBusiness = !!intake;
  const leads = new Set(admissions.map((a) => a.signal.peer));
  peers = [...peers.filter((p) => leads.has(p)), ...peers.filter((p) => !leads.has(p))];
  const rows = groupCorrespondence(items, ctx.directory, ctx.channels, [], new Date(now));
  const row = rows[0] ? { ...rows[0], fields: { ...rows[0].fields } } : fallback(peers[0], ctx);
  row.peers = peers;
  row.files = [...new Map(peers.flatMap((p) => fallback(p, ctx).files).map((f) => [f.id, f])).values()];
  // A real inquiry preserved in a historical channel is evidence of history, even if
  // an older saved forward has no operator note sufficient to prove an active assignment.
  const pastSignals = [...admissions.map((a) => a.signal), ...channelProofs].filter((s) => reps.historical.has(s.lane));
  const historical = pastSignals.map((s) => s.lane);
  row.lanes = [
    ...new Set([
      ...rows.flatMap((r) => r.lanes),
      ...historical,
      ...items.filter((s) => s.kind === "forward" || reps.historical.has(s.lane)).map((s) => s.lane),
    ]),
  ];
  if (row.lanes.length > 1) row.assignment = "conflict";
  const known = peers.flatMap((p) => ctx.directory.known.get(p) ?? []);
  const names = new Set(known.map((k) => companyKey(k.value)));
  const org = resolveOrganization(
    row,
    authors,
    web,
    ownerIdentity(ctx.boxes),
    row.files.map((f) => f.company ?? ""),
    names.size === 1 && peers.every((p) => ctx.directory.known.has(p)) ? known[0] : undefined,
  );
  const leadFiles = [...new Map([...leads].flatMap((p) => fallback(p, ctx).files).map((f) => [f.id, f])).values()];
  const owners = [...new Set(leadFiles.flatMap((f) => (f.owner ? [f.owner] : [])))];
  const requests = admissions.filter((a) => a.inquiry).map((a) => a.signal);
  const historicalOccurrences = pastSignals.map((s) => s.proof);
  const business = businessConclusion(
    { ...row, files: leadFiles },
    items,
    reps,
    owners,
    (f) => !!f?.proofs.length,
    now,
    org,
    requests,
    historicalOccurrences,
  );
  const deals = [...new Set(leadFiles.map((f) => recordedDeal(f.deal)).filter(Boolean))];
  const commercial = deals.length > 1 ? "多份登记状态待核对" : (deals[0] ?? "成交状态待核实");
  const recordedFollow = new Set(leadFiles.map((f) => f.follow).filter(Boolean));
  const newestAct = items.filter((s) => s.facts.act).at(-1)?.facts.act;
  const quiet = business.last && now - Date.parse(business.last.at) > 90 * 86400000;
  const stage = !intake
    ? "其他往来"
    : commercial === "丢单" || (commercial !== "已成交" && newestAct?.kind === "明确丢单")
      ? "已丢"
      : business.handler === "待交接" || business.handler === "负责人待核实" || business.handler.startsWith("已转给 ")
        ? "待交接"
        : recordedFollow.size === 1 && recordedFollow.has("已丢") && commercial !== "已成交"
          ? "已丢"
          : quiet
            ? "沉默"
            : "跟进中";
  const contacts = [
    ...new Set(
      [business.contact, ...items.map((s) => s.facts.contact)].filter(
        (x): x is string => !!x && x !== org.name && !/secretariat|秘书处|采购部/i.test(x),
      ),
    ),
  ];
  const missing = [
    !org.name ? "机构归属" : "",
    !contacts.length ? "个人联系人" : "",
    !business.equipment && !business.need && org.type !== "协会" ? "设备与需求" : "",
    ["待交接", "负责人待核实"].includes(business.handler) ? "在岗经办人" : "",
    ...org.conflicts,
  ].filter(Boolean);
  const originals = items
    .filter((s) => ["in", "public"].includes(s.kind) && s.facts.substantial && s.facts.authoredExcerpt)
    .sort((a, b) => b.proof.at.localeCompare(a.proof.at));
  const sample = [...new Set(originals.map((s) => s.facts.authoredExcerpt.slice(0, 150)))]
    .slice(0, 2)
    .map((text) => ({ part: "authored" as const, text }));
  const latest =
    business.last?.at ??
    intake?.proof.at ??
    packets.reduce((v, r) => (r.piece.proof.at > v ? r.piece.proof.at : v), "");
  const baseline = admissions.some((a) => a.signal.proof.refs.some((r) => Number(r.id) <= ctx.baseline[r.source]));
  return {
    organization: org,
    business,
    peers,
    contacts,
    missing,
    hasBusiness,
    intake,
    baseline,
    commercial,
    stage,
    updated: new Date(now).toISOString(),
    latest,
    messages: new Set(packets.map((p) => p.key)).size,
    copies: new Set(packets.map((p) => p.piece.proof.refs[0]).map((r) => r.source + "/" + r.id)).size,
    sample,
  } satisfies Dossier;
}

function historicalWebEvidence(db: DatabaseSync, bucket: string, now: number) {
  const hasTable = db.prepare("SELECT 1 present FROM sqlite_master WHERE type='table' AND name='sites'").get();
  if (!hasTable) return null;
  const row = db.prepare("SELECT status,checked,due,entity FROM sites WHERE domain=?").get(bucket);
  if (!row || row.status !== "found" || Number(row.checked) > now || Number(row.due) <= now || !row.entity) return null;
  try {
    return JSON.parse(String(row.entity)) as WebEntity;
  } catch {
    return null;
  }
}

export function projectBucket(db: DatabaseSync, bucket: string, ctx: ProjectContext, now: number) {
  const web = new Map(ctx.manual),
    cached = historicalWebEvidence(db, bucket, now);
  if (cached && !web.has(bucket)) web.set(bucket, cached);
  const byPeer = new Map<string, Occurrence[]>();
  const records = db
    .prepare(
      "SELECT e.peer,e.mkey,e.data FROM evidence e WHERE e.bucket=? AND " + visibleEvidence + " ORDER BY e.at,e.id",
    )
    .all(bucket);
  for (const r of records) {
    const peer = String(r.peer),
      list = byPeer.get(peer) ?? [];
    list.push({ peer, key: String(r.mkey), piece: JSON.parse(String(r.data)) });
    byPeer.set(peer, list);
  }
  const grouped = new Map<string, { people: string[]; packets: Occurrence[]; single: Dossier }>();
  for (const [peer, packets] of byPeer) {
    const single = conclude([peer], packets, ctx, web, now),
      org = single.organization;
    // A common mailbox service, a domain alone or a spelling resemblance cannot merge two customers.
    // A reviewed original and a unique registered address identify this contact's own correspondence.
    const registration = ctx.directory.reviewedLinks?.get(peer);
    const key = registration ? "registration:" + registration : org.name && !org.conflicts.length ? "org:" + companyKey(org.name) : "peer:" + peer;
    const g = grouped.get(key) ?? { people: [], packets: [], single };
    g.people.push(peer);
    g.packets.push(...packets);
    grouped.set(key, g);
  }
  const previous = new Map(
    db
      .prepare("SELECT m.peer,d.id FROM dossiers d JOIN membership m ON m.dossier=d.id WHERE d.bucket=? ORDER BY d.id")
      .all(bucket)
      .map((r) => [String(r.peer), String(r.id)]),
  );
  const canonical = (key: string) => digest(bucket + "\n" + key).slice(0, 32);
  const reserved = new Set([...grouped.keys()].map(canonical)),
    used = new Set<string>();
  db.prepare("DELETE FROM dossiers WHERE bucket=?").run(bucket);
  for (const [key, g] of grouped) {
    const d = g.people.length === 1 ? g.single : conclude(g.people, g.packets, ctx, web, now);
    const expected = canonical(key),
      old = g.people.map((peer) => previous.get(peer)).filter((id): id is string => !!id);
    const id = old.includes(expected) ? expected : (old.find((id) => !used.has(id) && !reserved.has(id)) ?? expected);
    used.add(id);
    db.prepare("INSERT INTO dossiers VALUES(?,?,?,?,?,?,?)").run(
      id,
      bucket,
      d.organization.name ?? "",
      !d.hasBusiness ? "context_only" : d.missing.length ? "needs_evidence" : "rules_ready",
      d.latest,
      d.updated,
      JSON.stringify(d),
    );
    for (const peer of d.peers) db.prepare("INSERT INTO membership VALUES(?,?)").run(id, peer);
  }
}

export function drain(db: DatabaseSync, ctx: ProjectContext, limit: number, now = Date.now()) {
  let done = 0,
    failed = 0;
  for (let n = 0; n < limit; n++) {
    const work = atomic(db, () => {
      const row = db
        .prepare("SELECT bucket FROM work WHERE status IN ('pending','failed') AND due<=? ORDER BY bucket LIMIT 1")
        .get(now);
      if (!row) return false;
      const bucket = String(row.bucket);
      db.exec("SAVEPOINT project");
      try {
        projectBucket(db, bucket, ctx, now);
        db.exec("RELEASE project");
        db.prepare("UPDATE work SET status='completed',error='' WHERE bucket=?").run(bucket);
        done++;
      } catch {
        db.exec("ROLLBACK TO project;RELEASE project");
        db.prepare("UPDATE work SET status='failed',error='projection_failed',due=? WHERE bucket=?").run(
          now + 600000,
          bucket,
        );
        failed++;
      }
      return true;
    });
    if (!work) break;
  }
  return { done, failed };
}
