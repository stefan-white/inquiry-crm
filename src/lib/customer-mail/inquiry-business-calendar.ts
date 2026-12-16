import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { getCustomerAccessWhere, type TeamUserContext } from "@/lib/team-permissions";
import { dailyWindow, shanghaiDay } from "./inquiry-calendar";
import { readMatterEmailEvidence } from "./matter-email-evidence";
import { excludedForwardMatters, readFirstContactMailSupplements } from "./first-contact";
import { forwardCalendar } from "./forward-calendar";

const matterSelect = {
  id: true, title: true, assigneeId: true, customerId: true, counterparty: true,
  project: { select: { id: true, title: true } },
} satisfies Prisma.SalesMatterSelect;

export async function readInquiryBusinessCalendar(
  context: TeamUserContext, mode: "communication" | "due", options: { date?: string; year?: string; page?: string; dayOnly?: boolean },
) {
  const now = new Date();
  const due = mode === "due";
  const window = dailyWindow(options.date, now, options.year, due);
  const dayStart = new Date(`${window.selected}T00:00:00+08:00`);
  const span = options.dayOnly ? { gte: dayStart, lt: new Date(+dayStart + 86_400_000) } : { gte: window.start, lt: window.end };
  const [access, excluded, hiddenCustomers, forwarded] = await Promise.all([
    getCustomerAccessWhere(context), excludedForwardMatters(),
    prisma.customer.findMany({
      where: { OR: [{ deletedAt: { not: null } }, { publicSeaStatus: { not: "private" } }] },
      select: { id: true },
    }),
    forwardCalendar(context),
  ]);
  const matter: Prisma.SalesMatterWhereInput = {
    id: { notIn: excluded },
    AND: [
      { OR: [{ customerId: null }, { customerId: { notIn: hiddenCustomers.map(customer => customer.id) } }] },
      context.isCompanyManager ? {} : due
        ? { OR: [{ assigneeId: context.userId }, { proposedId: context.userId }] }
        : { assigneeId: context.userId },
    ],
  };
  const actionScope = { matter, ...(context.isCompanyManager ? {} : {
    OR: [{ completedById: null }, { matter: { assigneeId: context.userId } }],
  }) } satisfies Prisma.SalesMatterActionWhereInput;
  const communicationScope = {
    matter, kind: { in: ["first", "follow", "confirm_mail_receipt", "confirm_mail_resend"] },
  } satisfies Prisma.SalesMatterActivityWhereInput;
  const legacyScope = {
    ...matter, activities: { none: { kind: "first" } },
    legacyTask: { is: { contactedAt: { not: null }, doneAt: { not: null }, doneBy: { not: null }, note: { not: null } } },
  } satisfies Prisma.SalesMatterWhereInput;
  const [actions, communication, legacy, firstAction, firstCommunication, firstLegacy, mailMatters, pendingSupplements] = await Promise.all([
    due ? prisma.salesMatterAction.findMany({
      where: { ...actionScope, dueAt: span }, select: {
        id: true, kind: true, title: true, waitFor: true, dueAt: true, responsibleId: true,
        completedById: true, completedBy: { select: { deliveryEvidenceKey: true } }, matter: { select: matterSelect },
      },
    }) : [],
    due ? [] : prisma.salesMatterActivity.findMany({
      where: { ...communicationScope, occurredAt: span }, select: {
        id: true, kind: true, note: true, occurredAt: true, channel: true, actorId: true, mailFeedbackKey: true,
        matter: { select: matterSelect },
      },
    }),
    due ? [] : prisma.salesMatter.findMany({
      where: { AND: [legacyScope, { legacyTask: { is: { contactedAt: span } } }] },
      select: { ...matterSelect, legacyTask: { select: {
        id: true, contactedAt: true, doneBy: true, note: true, contactMethod: true,
      } } },
    }),
    due && !options.dayOnly ? prisma.salesMatterAction.findFirst({
      where: actionScope, orderBy: { dueAt: "asc" }, select: { dueAt: true },
    }) : null,
    due || options.dayOnly ? null : prisma.salesMatterActivity.findFirst({
      where: communicationScope, orderBy: { occurredAt: "asc" }, select: { occurredAt: true },
    }),
    due || options.dayOnly ? null : prisma.salesMatter.findFirst({
      where: legacyScope, orderBy: { legacyTask: { contactedAt: "asc" } },
      select: { legacyTask: { select: { contactedAt: true } } },
    }),
    due ? [] : prisma.salesMatter.findMany({
      where: { ...matter, legacyTaskId: { not: null } }, select: { ...matterSelect, legacyTaskId: true },
    }),
    due || !context.isCompanyManager ? [] : readFirstContactMailSupplements({ viewerId: context.userId, ownedOnly: true }),
  ]);
  const mail = await readMatterEmailEvidence(context.userId, mailMatters);
  const mailMatterById = new Map(mailMatters.map(item => [item.id, item]));
  const mailIdentity = (matterId: bigint, key: string) => `${matterId}/${key}`;
  const confirmedMail = new Set(communication.flatMap(row => row.mailFeedbackKey ? [mailIdentity(row.matter.id, row.mailFeedbackKey)] : []));
  const mailSource = new Map(mail.flatMap(row => row.href ? [[mailIdentity(row.matterId, row.evidenceKey), row.href] as const] : []));
  const communicationLabels: Record<string, string> = {
    first: "登记首联", follow: "登记后续沟通", confirm_mail_receipt: "客户明确收讫", confirm_mail_resend: "客户反馈需重发",
  };
  const taskEvents = [...forwarded].flatMap(([taskId, progress]) => {
    const event = (kind: string, at: Date, group: string, label: string, sourceHref: string | null) => ({
      id: kind + "/" + taskId, taskId, at, matter: null, responsible: null, group, label, sourceHref,
      note: [progress.subject, kind === "response" && progress.response,
        "当前进度 · " + progress.next].filter(Boolean).join(" · "), person: progress.person,
    });
    if (due) {
      if (progress.appointment) return [event("appointment", progress.appointment, "跟进预约",
        progress.followed ? "已登记跟进" : "待跟进", progress.source)];
      return progress.deadline ? [event("response", progress.deadline, "首联响应", progress.deadlineKind, progress.source)] : [];
    }
    const events = progress.replyAt ? [event("reply", progress.replyAt, "邮件", "已核实对客邮件回复", progress.replyHref)] : [];
    // The manual contact form records minutes. A matched email at that minute
    // is one communication; follow-up save time alone is not a contact time.
    const sameMail = progress.method === "邮件" && progress.replyAt && progress.registeredAt &&
      Math.floor(+progress.replyAt / 60000) === Math.floor(+progress.registeredAt / 60000);
    if (progress.registeredAt && !sameMail)
      events.push(event("contact", progress.registeredAt, progress.method || "未标渠道", "已登记首联", null));
    return events;
  });
  const entries = [
    ...taskEvents.filter(row => span.gte <= row.at && row.at < span.lt),
    ...actions.map(row => ({
      id: `action/${row.id}`, at: row.dueAt, matter: row.matter,
      group: row.kind, label: row.title, note: row.completedBy?.deliveryEvidenceKey ? "已完成 · 已核实发件" :
        row.completedById ? "已完成" : `待完成 · 等待${row.waitFor}`,
      responsible: row.responsibleId ?? row.matter.assigneeId, sourceHref: null,
    })),
    ...communication.map(row => ({
      id: `activity/${row.id}`, at: row.occurredAt, matter: row.matter, group: row.channel || "未标渠道",
      label: communicationLabels[row.kind], note: row.note, responsible: row.actorId,
      sourceHref: row.mailFeedbackKey ? mailSource.get(mailIdentity(row.matter.id, row.mailFeedbackKey)) ?? null : null,
    })),
    ...legacy.flatMap(row => row.legacyTask?.contactedAt && row.legacyTask.doneBy ? [{
      id: `legacy/${row.legacyTask.id}`, at: row.legacyTask.contactedAt, matter: row,
      group: row.legacyTask.contactMethod || "未标渠道",
      label: "历史首联", note: row.legacyTask.note ?? "", responsible: row.legacyTask.doneBy, sourceHref: null,
    }] : []),
    ...mail.flatMap(row => {
      const matter = mailMatterById.get(row.matterId);
      return matter && row.at >= span.gte && row.at < span.lt && !confirmedMail.has(mailIdentity(row.matterId, row.evidenceKey)) ? [{
        id: `mail/${row.archiveId}`, at: row.at, matter, group: "邮件",
        label: row.supplement ? "采购补充邮件" : row.direction === "customer" ? "客户来信" :
          row.direction === "bounce" ? "退信通知" : row.attachmentResend ? "退信后重发（按原文核对）" :
          row.deliveryFailed ? "对客发件已退回" : "对客邮件回复",
        note: row.supplement ? "同一采购的已核实补充邮件" : row.viaForward ? "运营转发后的对客往来" : "同一原信的可核对邮件往来",
        responsible: matter.assigneeId, sourceHref: row.href,
      }] : [];
    }),
    ...pendingSupplements.flatMap(row => row.matterId === null && row.at >= span.gte && row.at < span.lt ? [{
      id: `supplement/${row.archiveId}`, at: row.at, matter: null, taskId: row.taskId, group: "邮件",
      label: "采购补充邮件", note: row.subject, responsible: null, sourceHref: `/dashboard/mail/archive?id=${row.archiveId}`,
    }] : []),
  ].sort((left, right) => (due ? +left.at - +right.at : +right.at - +left.at) || left.id.localeCompare(right.id));
  const days = window.days.map(day => ({ day, count: 0 }));
  const byDay = new Map(days.map(day => [day.day, day]));
  const dated = entries.map(row => {
    const day = shanghaiDay(row.at);
    const count = byDay.get(day);
    if (count) count.count++;
    return { ...row, day };
  });
  const date = (!options.dayOnly && window.pickLatest && days.findLast(day => day.count)?.day) || window.selected;
  const selected = dated.filter(row => row.day === date);
  const groups = Map.groupBy(selected, row => row.group);
  const pages = Math.max(1, Math.ceil(selected.length / 20));
  const page = Math.min(pages, Math.max(1, parseInt(options.page ?? "", 10) || 1));
  const visible = selected.slice((page - 1) * 20, page * 20);
  const ids = [...new Set(visible.flatMap(row => row.matter?.customerId ? [row.matter.customerId] : []))];
  const [customers, people] = await Promise.all([
    prisma.customer.findMany({
      where: { AND: [access, { id: { in: ids } }] }, select: { id: true, companyName: true, customerName: true },
    }),
    prisma.user.findMany({
      where: { id: { in: visible.flatMap(row => row.responsible === null ? [] : [row.responsible]) } }, select: { id: true, nickname: true, username: true },
    }),
  ]);
  const namedCustomers = new Map(customers.map(customer => [customer.id, customer.companyName || customer.customerName]));
  const namedPeople = new Map(people.map(person => [person.id, person.nickname || person.username]));
  const endYear = Number(window.latest.slice(0, 4));
  const oldestYear = Math.min(Number(window.today.slice(0, 4)), Number(date.slice(0, 4)), ...
    [firstAction?.dueAt, firstCommunication?.occurredAt, firstLegacy?.legacyTask?.contactedAt, mail.at(-1)?.at, pendingSupplements[0]?.at,
      ...taskEvents.map(row => row.at)]
      .flatMap(at => at ? [Number(shanghaiDay(at).slice(0, 4))] : []));
  return {
    date, days, page, pages, total: selected.length, year: window.year, today: window.today, latest: window.latest,
    years: Array.from({ length: endYear - Math.max(2000, oldestYear) + 1 }, (_, index) => String(endYear - index)),
    groups: [...groups.entries()].map(([name, rows]) => ({ name, count: rows.length })),
    rows: visible.map(row => {
      const customer = row.matter?.customerId ? namedCustomers.get(row.matter.customerId) : null;
      return {
        id: row.id, at: row.at, group: row.group, label: row.label, note: row.note, matterId: row.matter?.id,
        taskId: "taskId" in row ? row.taskId : null, matter: row.matter?.title, customer: customer ?? row.matter?.counterparty,
        project: customer ? row.matter?.project : null,
        person: "person" in row ? row.person : row.responsible === null ? null : namedPeople.get(row.responsible),
        sourceHref: row.sourceHref,
      };
    }),
  };
}
