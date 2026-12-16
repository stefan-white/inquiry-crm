import {
  readOperatorForwards,
  recipientName,
  type TransferProof,
} from "./operator-forwards";
import type { TeamUserContext } from "../team-permissions";
import { followupCatalog, operationsAccess, proofLink } from "./query";
import { readMorningInquiries } from "./daily";
import { channelOf, inquiryChannel, isPlatformInquiry } from "./inquiry-channel";
import { channelName, salesChannelPolicy } from "./identity";
import { shanghaiDay } from "./inquiry-calendar";
import type { UnifiedCustomerListItem } from "./types";

import { prisma } from "../prisma";
import { dossierStamp } from "./dossier-handoff";
import {
  dispositionLabels,
  dispositionQueue,
  type Disposition,
  type DispositionAction,
} from "./disposition-options";

function isFormer(label: string) {
  return [...salesChannelPolicy([]).historical].some(email => channelName(email) === label);
}

export const queueNames = {
  all: "全部询盘",
  forwarded: "已转待确认",
  missing: "可能漏转",
  decisions: "运营待办",
  completed: "运营已办",
  review: "交接待核实",
  former: "离职交接",
  due: "到期跟进",
  scheduled: "未来预约",
  unplanned: "待安排跟进",
};
export type Queue = keyof typeof queueNames;
export type WorkParams = {
  channel?: string;
  queue?: string;
  period?: string;
  status?: string;
  q?: string;
  handler?: string;
  page?: string;
};
export type WorkItem = {
  handoffId?: string;
  handoffSummary?: string;
  peer?: string;
  id: string;
  title: string;
  need: string;
  owner: string;
  ownerKey: string;
  when: string;
  originalSubject?: string;
  forwardedAt?: string;
  reason: string;
  plan: string;
  contact: string;
  appointment: string;
  href: string;
  source?: string;
  whatsappHref?: string;
  won: boolean;
  transfers?: TransferProof[];
  status?: string;
  disposition?: Disposition;
  receivedVia?: string;
  recipientKeys?: string[];
  // Set on AI "uncertain" items so operations can confirm or reject them.
  review?: { mkey: string; seal: string; suggestion: string };
};
const day = (iso?: string | null) => (iso ? shanghaiDay(new Date(iso)) : "");
const normalize = (v: string) => v.trim().toLowerCase();
const whatsAppPending = "WhatsApp 询盘，转交待核实";

export async function readFollowupWork(
  context: TeamUserContext,
  params: WorkParams,
  now = new Date(),
) {
  const manager = context.isCompanyManager;
  const channel = manager ? inquiryChannel(params.channel) : "direct";
  const scope = await operationsAccess(context);
  const today = shanghaiDay(now);
  const start = new Date(today + "T00:00:00+08:00");
  start.setTime(+start - 29 * 86400000);
  const decisions = manager
    ? await prisma.followupDisposition.findMany({
        where: { ownerId: context.userId },
      })
    : [];
  const byInquiry = new Map(decisions.map((d) => [d.inquiryKey, d]));
  const auditStart = new Date(0);
  const [entries, recent, receipts] = await Promise.all([
    followupCatalog(context, scope),
    manager ? readMorningInquiries(context, auditStart, now, { forHandoff: true, includeWhatsApp: true, includeUncertain: scope ? channel : false }) : null,
    scope ? prisma.dossierHandoff.findMany({where:{sourceUserId:context.userId,supersededAt:null},
      select:{dossierId:true,customerId:true,ownerId:true,identityStamp:true},orderBy:{id:"asc"}}) : [],
  ]);
  const allInquiries = (recent?.items || []).filter(i => i.kind !== "转发线索");
  const platformInquiries = allInquiries.filter(isPlatformInquiry);
  const platformProofs = new Set(platformInquiries.flatMap(i => [i.href, ...(i.mailHref ? [i.mailHref] : [])]));
  const channelCounts = { direct: allInquiries.length - platformInquiries.length, platform: platformInquiries.length };
  const inquiries = channel === "platform" ? platformInquiries : allInquiries.filter(i => channelOf(i) === "direct");
  const lists: Record<Queue, WorkItem[]> = {
    all: [],
    forwarded: [],
    missing: [],
    decisions: [],
    completed: [],
    review: [],
    former: [],
    due: [],
    scheduled: [],
    unplanned: [],
  };
  const assigned = new Map(receipts.map(r => [r.dossierId,r]));
  const handledRequests = new Set<string>();
  const formerHistory = new Set<string>();
  const emails = new Map<string, Set<UnifiedCustomerListItem>>();
  let wonCount = 0;
  function row(item: UnifiedCustomerListItem): WorkItem {
    return {
      id: item.key,
      peer: item.email || undefined,
      title: item.title,
      need: item.need || "",
      owner: item.handler,
      ownerKey: item.handlerKey || "",
      when: "",
      reason: "",
      plan: item.manualPlan || "",
      contact: day(item.latestAt),
      appointment: day(item.appointmentAt),
      won: item.commercial === "已成交",
      href: "/dashboard/customers/" + encodeURIComponent(item.key),
    };
  }
  for (const { item, mail } of entries.values()) {
    const base = row(item);
    if (base.won) wonCount++;
    if (manager) {
      for (const peer of [
        item.email,
        ...mail.flatMap((m) => m.dossier.peers),
      ]) {
        if (!peer) continue;
        const key = normalize(peer);
        const customers = emails.get(key) || new Set();
        customers.add(item);
        emails.set(key, customers);
      }
      let handoffs = 0;
      for (const { id, dossier } of mail) {
        const b = dossier.business;
        const request =
          b.requestProof ||
          (dossier.intake?.reason === "客户询盘" ? dossier.intake.proof : null);
        if (scope && request && b.pair?.length === 2) {
          const href = proofLink(request, scope.own);
          const [first, second] = b.pair;
          if (
            href &&
            second.at >= request.at &&
            proofLink(first, scope.own) === href
          )
            handledRequests.add(href);
        }
        if (
          !dossier.intake ||
          dossier.stage !== "待交接" ||
          item.progress === "已丢"
        )
          continue;
        handoffs++;
        const source = scope ? proofLink(dossier.intake.proof, scope.own) || undefined : undefined;
        if ((source && platformProofs.has(source) ? "platform" : "direct") !== channel) continue;
        const receipt = assigned.get(id);
        if (receipt && item.key === String(receipt.customerId) && item.handlerKey === "user:"+receipt.ownerId &&
            receipt.identityStamp === dossierStamp(dossier)) continue;
        const forward = b.handler.startsWith("已转给 ");
        if (b.historical.some(isFormer)) formerHistory.add("mail-" + id);
        const employeeId = forward
          ? [...(scope?.laneOwners || [])].find(
              ([address]) => channelName(address) === b.handler.slice(4),
            )?.[1]
          : null;
        lists[forward ? "forwarded" : "review"].push({
          ...base,
          id: "mail-" + id,
          handoffId: source ? id : undefined,
          handoffSummary: [item.contact, item.country, dossier.peers[0], item.progress,
            b.last && scope && proofLink(b.last.proof, scope.own) && day(b.last.at) + " " + b.last.label].filter(Boolean).join(" · "),
          owner: forward || !base.ownerKey ? b.handler : "登记 · " + base.owner,
          ownerKey: forward
            ? employeeId
              ? "user:" + employeeId
              : b.handler
            : base.ownerKey,
          need: dossier.intake.project || base.need,
          when: day(dossier.intake.proof.at),
          reason: b.handlerBasis,
          source,
        });
      }
      if (channel === "direct" && !handoffs && item.progress === "待交接") {
        if (item.historical.some(isFormer)) formerHistory.add(item.key);
        lists.review.push({
          ...base,
          when: base.contact,
          reason: "档案标记为待交接，请核对当前归属。",
        });
      }
    }
    if (!manager && item.kind === "crm" && item.handlerKey === "user:"+context.userId &&
        item.progress !== "已丢" && !base.won && (!base.appointment || (item.latestAt && item.appointmentAt && Date.parse(item.latestAt) >= Date.parse(item.appointmentAt)))) {
      lists.unplanned.push({...base, when:base.contact,reason:"请登记下一次跟进时间",plan:item.manualPlan || ""});
    }
    if (
      channel === "platform" || !base.appointment ||
      item.progress === "已丢" ||
      (!manager && item.handlerKey !== "user:" + context.userId)
    )
      continue;
    if (
      item.latestAt &&
      item.appointmentAt &&
      Date.parse(item.latestAt) >= Date.parse(item.appointmentAt)
    )
      continue;
    const due = base.appointment <= today;
    lists[due ? "due" : "scheduled"].push({
      ...base,
      when: base.appointment,
      reason:
        base.appointment < today ? "已过预约日" : due ? "今天到期" : "已预约",
    });
  }
  // Match the actual envelopes before crediting their merged inquiry with a transfer.
  const mail = inquiries.flatMap(i => i.whatsappHandoff?.mail ?? [i]);
  const audit = manager
    ? await readOperatorForwards(
        context.userId,
        scope?.own || [],
        scope?.laneOwners || new Map(),
        [...new Map(mail.map(i => [i.key, i])).values()],
        auditStart,
        now,
      )
    : null;
  for (const inquiry of inquiries) {
    const wa = inquiry.whatsappHandoff;
    const originals = wa?.mail ?? [inquiry];
    const matches = emails.get(normalize(inquiry.peer));
    const item = wa ? entries.get(wa.customerKey)?.item : matches?.size === 1 ? [...matches][0] : undefined;
    const base = item ? row(item) : null;
    const proofs = [...new Map(originals.flatMap(i => audit?.matches.get(i.key) || []).map(p => [p.id, p])).values()];
    const people = [...new Set(proofs.flatMap((p) => p.people))];
    const directBoxes = new Set(originals.flatMap(i => i.mailbox && audit?.active.has(i.mailbox) ? [i.mailbox] : []));
    const direct = directBoxes.size === 1 ? [...directBoxes][0] : "";
    const originalLinks = new Set(originals.map(i => i.mailHref || i.href));
    const paired = [...originalLinks].some(href => handledRequests.has(href));
    const canFlag =
      inquiry.mailbox &&
      audit?.publicBoxes.has(inquiry.mailbox) &&
      audit.coveredMonths.has(day(inquiry.at).slice(0, 7)) &&
      recent?.state === "ready";
    const recipientKeys = people.map((address) => {
      const uid = scope?.laneOwners.get(address);
      return uid ? "user:" + uid : "mail:" + address;
    });
    const unresolved = inquiry.kind === "WhatsApp"
      ? wa?.historical ? "WhatsApp 历史询盘，已说明不承接" : whatsAppPending
      : canFlag ? "未见运营转发，可能漏转" : "收件或发件归档待核实";
    const status = proofs.length
      ? people.length
        ? "已找到转发"
        : "转发对象待核实"
      : direct
        ? "业务员邮箱直收"
        : originals.some(i => audit?.uncertain.has(i.key))
          ? "转发原件待核实"
          : paired
            ? "已见业务往来，未见运营转发"
            : unresolved;
    const task: WorkItem = {
      id: inquiry.key,
      peer: inquiry.peer,
      originalSubject: inquiry.originalSubject,
      title: wa ? inquiry.title : base?.title || inquiry.title,
      need: inquiry.need,
      status,
      receivedVia: isPlatformInquiry(inquiry)
        ? [inquiry.source, inquiry.mailbox].filter(Boolean).join(" · ")
        : inquiry.mailbox || inquiry.source,
      transfers: proofs,
      recipientKeys,
      owner: people.length
        ? people.map(recipientName).join("、")
        : direct
          ? recipientName(direct)
          : "接收人待核实",
      ownerKey:
        recipientKeys[0] ||
        (direct
          ? scope?.laneOwners.has(direct)
            ? "user:" + scope.laneOwners.get(direct)
            : "mail:" + direct
          : ""),
      when: day(inquiry.at),
      reason: status,
      plan: base?.plan || "",
      contact: base?.contact || "",
      appointment: base?.appointment || "",
      href: wa?.customerHref || base?.href || inquiry.href,
      source: inquiry.mailHref || (inquiry.kind === "WhatsApp" ? originals[0]?.href : inquiry.href),
      whatsappHref: wa?.evidenceHref,
      won: base?.won || false,
    };
    const priorKeys = new Set([inquiry.key, ...originals.map(i => i.key)]);
    const records = [...priorKeys].flatMap(k => byInquiry.get(k) ?? []).sort((a, b) =>
      +b.updatedAt - +a.updatedAt || a.inquiryKey.localeCompare(b.inquiryKey));
    // A previous mail key may already carry a decision. Keep its revision and editable identity.
    for (const [index, record] of records.entries()) {
      const reviewed = index === 0 ? task : { ...task, reason: status };
      reviewed.id = record.inquiryKey;
      const action = record.action as DispositionAction;
      reviewed.disposition = {
        action,
        note: record.note,
        revision: record.revision,
        at: record.updatedAt.toISOString(),
      };
      if (action !== "automatic") {
        const reconciled =
          (action === "missed" || action === "sent") && proofs.length > 0;
        reviewed.reason = reconciled
          ? people.length
            ? "已补转，已核对原件"
            : "已见转发原件，接收人待核实"
          : dispositionLabels[action];
        const queue = dispositionQueue(action, people.length > 0);
        if (queue) lists[queue].push(reviewed);
      }
    }
    lists.all.push(task);
    const manual = task.disposition && task.disposition.action !== "automatic";
    if (!manual && status === "未见运营转发，可能漏转")
      lists.missing.push(task);
    if (!manual && status === whatsAppPending) {
      lists.review = lists.review.filter(old => old.id !== wa?.customerKey || !!old.source);
      lists.review.push(task);
    }
    if (people.length) {
      // Prefer the individual inquiry and its sent original over a projection of the same intake.
      lists.forwarded = lists.forwarded.filter(
        (old) => !old.source || !originalLinks.has(old.source),
      );
      lists.review = lists.review.filter((old) => !old.source || !originalLinks.has(old.source));
      if (!paired) {
        const latest = proofs.reduce(
          (at, proof) => (proof.people.length && proof.at > at ? proof.at : at),
          "",
        );
        lists.forwarded.push({
          ...task,
          forwardedAt: latest,
          reason: "已转交，待确认接手",
        });
      }
    }
  }
  // AI could not decide: operations confirms. These never count as inquiries.
  for (const d of recent?.uncertain ?? []) {
    const href = scope
      ? proofLink({ at: d.occurredAt, refs: [{ source: d.src, id: d.sourceId, box: d.accountId }] }, scope.own)
      : null;
    if (!href) continue;
    lists.decisions.push({
      id: "ai-uncertain/" + d.seal,
      peer: d.peer,
      title: d.title || d.company || d.peer,
      need: d.need || d.reason,
      owner: "运营待核实",
      ownerKey: "",
      when: day(d.occurredAt),
      reason: "AI 判断不确定：" + d.reason,
      plan: "",
      contact: "",
      appointment: "",
      href,
      source: href,
      won: false,
      review: { mkey: d.mkey, seal: d.seal, suggestion: d.need || d.title || "" },
    });
  }
  // Split only the remaining review rows, after matching actual transfers and dispositions.
  lists.former = lists.review.filter(task => formerHistory.has(task.id));
  lists.review = lists.review.filter(task => !formerHistory.has(task.id));
  const queues: Queue[] = manager
    ? ["all", "missing", "decisions", "forwarded", "review"]
    : [];
  if (channel === "direct") queues.push("due", "scheduled");
  if (!manager) queues.push("unplanned");
  const available = manager ? [...queues, "completed" as const, "former" as const] : queues;
  const selected = available.find((k) => k === params.queue) || queues[0];
  const q = typeof params.q === "string" ? params.q.trim().slice(0, 100) : "";
  const handler = typeof params.handler === "string" ? params.handler : "";
  const owners = new Map<string, string>();
  const counts = {} as Record<Queue, number>;
  const years = [...new Set(lists.all.map((t) => t.when.slice(0, 4)))]
    .sort()
    .reverse();
  const yearCounts: Record<string, number> = {};
  for (const task of lists.all) {
    const year = task.when.slice(0, 4);
    yearCounts[year] = (yearCounts[year] || 0) + 1;
  }
  const inquiryTotal = lists.all.length;
  const statuses = [...new Set(lists.all.map((t) => t.reason))].sort();
  const requestedPeriod =
    params.period ?? (params.queue === "recent" ? "30" : "");
  const period =
    selected === "all" &&
    (requestedPeriod === "30" || years.includes(requestedPeriod))
      ? requestedPeriod
      : "";
  const status =
    selected === "all" && statuses.includes(params.status || "")
      ? params.status || ""
      : "";
  const recentDay = day(start.toISOString());
  for (const k of available) {
    for (const task of lists[k]) {
      if (task.recipientKeys?.length) {
        task.recipientKeys.forEach((key, i) =>
          owners.set(key, task.owner.split("、")[i]),
        );
      } else if (task.ownerKey)
        owners.set(
          task.ownerKey,
          task.owner.replace(/^(?:已转给 |登记 · )/, ""),
        );
    }
    lists[k] = lists[k].filter(
      (t) =>
        (k !== "all" ||
          ((!period ||
            (period === "30"
              ? t.when >= recentDay
              : t.when.startsWith(period))) &&
            (!status || t.reason === status))) &&
        (!handler ||
          t.ownerKey === handler ||
          t.recipientKeys?.includes(handler)) &&
        normalize([t.title, t.need, t.owner, t.peer].join(" ")).includes(normalize(q)),
    );
    counts[k] = lists[k].length;
  }
  const ascending = selected === "due" || selected === "scheduled";
  const items = lists[selected].sort(
    (a, b) =>
      (ascending
        ? a.when.localeCompare(b.when)
        : (b.forwardedAt || b.when).localeCompare(a.forwardedAt || a.when)) ||
      a.id.localeCompare(b.id),
  );
  const pages = Math.max(1, Math.ceil(items.length / 20));
  const page = Math.min(
    pages,
    Math.max(1, parseInt(params.page || "", 10) || 1),
  );
  return {
    manager,
    channel,
    channelCounts,
    today,
    queues,
    selected,
    counts,
    period,
    status,
    years,
    statuses,
    yearCounts,
    inquiryTotal,
    owners: [...owners].sort((a, b) => a[1].localeCompare(b[1], "zh-CN")),
    q,
    handler,
    page,
    pages,
    items: items.slice((page - 1) * 20, page * 20),
    total: entries.size,
    wonCount,
    mailState: recent?.state,
  };
}
