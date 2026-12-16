import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { getCustomerAccessWhere, type TeamUserContext } from "@/lib/team-permissions";
import { excludedForwardMatters, readCustomerDeadlines, readHistoricalContact, readMatterEmailAnchors } from "@/lib/customer-mail/first-contact";
import { readVerifiedReplies } from "@/lib/customer-mail/first-contact-replies";
import { responseTiming, responseWorkCalendar } from "@/lib/customer-mail/response-work-calendar";
import { canAssignCustomer } from "@/lib/customer-mail/identity";
import { matchCustomerAddresses } from "@/lib/customers/address-book";
import { createRegisteredCustomer } from "@/lib/customers/create";
import { readMatterEmailEvidence } from "@/lib/customer-mail/matter-email-evidence";
import { projectLocationFields, projectLocations, readProjectLocations } from "@/lib/customers/project-locations";
import { marketCode, marketName } from "@/lib/customers/markets";
import { deliveryRevision, matchesDeliveryCommitment } from "@/lib/customer-mail/matter-deliveries";

const identifier = z.string().regex(/^[1-9]\d{0,19}$/).refine(value => BigInt(value) <= BigInt("18446744073709551615"));
const text = (max: number) => z.string().trim().min(1).max(max);
const time = z.iso.datetime({ offset: true });
const action = z.object({
  kind: z.enum(["客户要求", "对客承诺", "内部任务", "复查"]),
  title: text(140),
  waitFor: z.enum(["我方", "客户", "内部技术"]),
  dueAt: time,
  evidence: text(500).optional(),
  responsibleId: identifier.optional(),
}).strict().refine(value => value.kind !== "对客承诺" || !!value.evidence, "请填写对客承诺依据");
const contact = {
  at: time,
  channel: z.enum(["邮件", "电话", "WhatsApp", "微信", "面谈", "其他"]),
  note: text(1000),
  evidence: text(500),
  next: action.optional(),
};
const verification = { source: text(140), basis: text(500) };
const locationVersion = (locations: Prisma.JsonValue, reviewedAt: Date | null) =>
  createHash("sha256").update(JSON.stringify([locations, reviewedAt])).digest("hex");
export const matterCommand = z.discriminatedUnion("type", [
  z.object({ type: z.literal("accept") }).strict(),
  z.object({ type: z.literal("first"), ...contact }).strict(),
  z.object({ type: z.literal("follow"), ...contact, completes: identifier.optional() }).strict(),
  z.object({ type: z.literal("action"), next: action }).strict(),
  z.object({
    type: z.literal("confirm_mail_action"), key: z.string().regex(/^[0-9a-f]{64}$/), title: text(140), dueAt: time,
  }).strict(),
  z.object({ type: z.literal("confirm_mail_delivery"), key: z.string().regex(/^[0-9a-f]{64}$/), actionId: identifier }).strict(),
  z.object({ type: z.literal("confirm_mail_feedback"), key: z.string().regex(/^[0-9a-f]{64}$/), dueAt: time.optional() }).strict(),
  z.object({ type: z.literal("link"), customerId: identifier, basis: text(500) }).strict(),
  z.object({ type: z.literal("project_create"), title: text(140), basis: text(500), locations: projectLocations }).strict(),
  z.object({ type: z.literal("project_link"), projectId: identifier, basis: text(500) }).strict(),
  z.object({
    type: z.literal("project_locations"), projectId: identifier, version: z.string().regex(/^[0-9a-f]{64}$/),
    countries: z.array(text(64)).max(12), basis: text(500),
  }).strict(),
  z.object({
    type: z.literal("project_sale"), projectId: identifier, source: z.enum(["已签合同", "已接受的采购订单", "到账凭据"]),
    basis: text(500), at: time,
  }).strict(),
  z.object({ type: z.literal("review_complete"), customerId: identifier, ...verification }).strict(),
  z.object({
    type: z.literal("create_customer"), companyName: text(128),
    email: z.string().trim().pipe(z.email().max(128)).transform(value => value.toLowerCase()),
    contactName: text(128).optional(), country: text(64).optional(), ...verification,
  }).strict(),
  z.object({
    type: z.literal("correct_customer"), previousCustomerId: identifier, customerId: identifier,
    reason: text(500), basis: text(500),
  }).strict(),
  z.object({ type: z.literal("review_return"), reason: text(500) }).strict(),
  z.object({ type: z.literal("review_submit"), basis: text(500) }).strict(),
  z.object({ type: z.literal("review_exclude"), customerId: identifier, basis: text(500) }).strict(),
  z.object({ type: z.literal("review_restore"), exclusionId: identifier, basis: text(500) }).strict(),
  z.object({ type: z.literal("transfer"), targetId: identifier, reason: text(500) }).strict(),
  z.object({ type: z.literal("takeover") }).strict(),
  z.object({ type: z.literal("decline"), reason: text(500) }).strict(),
]);
export const matterRequest = z.object({
  id: identifier, revision: z.number().int().nonnegative().max(4294967294), command: matterCommand,
}).strict();
export const matterAssignment = z.object({
  type: z.literal("assign"), customerId: identifier, sourceLeadId: identifier, assigneeId: identifier,
  title: text(140), summary: text(1000),
}).strict();
const intakeFields = { title: text(140), summary: text(1000) };
export const matterIntake = z.object({
  type: z.literal("intake"), ...intakeFields, counterparty: text(140),
  contactEmail: z.email().max(128).transform(value => value.toLowerCase()).optional(),
  receivedAt: time, ...contact,
}).strict();
export const matterHistory = z.object({
  type: z.literal("history"), taskId: identifier, basis: text(500),
  target: z.discriminatedUnion("mode", [
    z.object({ mode: z.literal("new"), ...intakeFields }).strict(),
    z.object({ mode: z.literal("existing"), id: identifier, revision: z.number().int().nonnegative().max(4294967294),
      follow: z.union([z.literal("separate"), identifier]).optional() }).strict(),
  ]),
}).strict();
type Command = z.infer<typeof matterCommand>;

class MatterError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

const users = { role: "user", status: 1, deletedAt: null } as const;
const scope = (context: TeamUserContext): Prisma.SalesMatterWhereInput => context.isCompanyManager ? {} : {
  OR: [{ assigneeId: context.userId }, { proposedId: context.userId }],
};
const minute = (at: Date) => Math.floor(+at / 60000);
const minuteWindow = (at: Date) => ({ gte: new Date(minute(at) * 60000), lt: new Date((minute(at) + 1) * 60000) });

async function lockSalesRecorder(tx: Prisma.TransactionClient, context: TeamUserContext) {
  if (context.teamRole !== "sales") throw new MatterError(403, "请由业务员办理");
  const [user] = await tx.$queryRaw<{ id: bigint }[]>`
    SELECT id FROM users WHERE id=${context.userId} AND role='user' AND team_role='sales'
      AND status=1 AND deleted_at IS NULL FOR UPDATE`;
  if (!user) throw new MatterError(403, "业务员账号不可用");
}

function findMatchingDirectMatter(db: Pick<Prisma.TransactionClient, "salesMatter">, assigneeId: bigint,
  history: NonNullable<Awaited<ReturnType<typeof readHistoricalContact>>>) {
  const contactEmail = history.peer.trim().toLowerCase();
  return db.salesMatter.findMany({
    where: {
      assigneeId, OR: [{ contactEmail }, ...(history.websiteLeadId ? [{ sourceLeadId: history.websiteLeadId }] : [])],
      activities: { some: {
        kind: "first", occurredAt: minuteWindow(history.contactedAt),
        channel: history.contactMethod, actorId: history.doneBy, note: history.note,
      } },
    },
    select: { id: true },
    take: 2,
  });
}

export async function assignSalesMatter(context: TeamUserContext, input: z.infer<typeof matterAssignment>) {
  if (!context.isCompanyManager) return { status: 403, message: "请由运营指派采购事项" };
  const customerId = BigInt(input.customerId);
  const sourceLeadId = BigInt(input.sourceLeadId);
  const assigneeId = BigInt(input.assigneeId);
  try {
    return await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM leads WHERE id=${sourceLeadId} FOR UPDATE`;
      if (await tx.firstContactTask.findUnique({ where: { websiteLeadId: sourceLeadId }, select: { id: true } }))
        return { status: 409, message: "这条询盘已有首联任务，请从原首联任务接续" };
      const [customer, lead, assignee] = await Promise.all([
        tx.customer.findFirst({ where: { id: customerId, publicSeaStatus: "private", deletedAt: null }, select: { id: true } }),
        tx.lead.findFirst({ where: { id: sourceLeadId, customerId, sourceType: "website", deletedAt: null }, select: { createdAt: true } }),
        tx.user.findFirst({ where: { id: assigneeId, ...users, teamRole: "sales" }, select: { id: true, nickname: true, username: true } }),
      ]);
      if (!customer || !lead || !assignee) return { status: 400, message: "请选择已归档到本客户的官网询盘和在岗业务员" };
      const matter = await tx.salesMatter.create({
        data: {
          customerId, sourceLeadId, assigneeId, title: input.title, summary: input.summary, receivedAt: lead.createdAt,
          activities: { create: { actorId: context.userId, kind: "assigned", occurredAt: new Date(), note: `运营指派给 ${assignee.nickname || assignee.username}。` } },
        },
        select: { id: true },
      });
      return { status: 200, message: "已指派", id: String(matter.id) };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")
      return { status: 409, message: "这条官网询盘已指派，请打开已有事项" };
    throw error;
  }
}

export async function recordDirectMatter(context: TeamUserContext, input: z.infer<typeof matterIntake>) {
  if (context.teamRole !== "sales") return { status: 403, message: "请由业务员登记直收事项" };
  if (input.next?.responsibleId) return { status: 400, message: "待核事项的行动由登记业务员办理" };
  const contactedAt = new Date(input.at), receivedAt = new Date(input.receivedAt);
  if (contactedAt < receivedAt || contactedAt > new Date() || (input.next && new Date(input.next.dueAt) <= contactedAt))
    return { status: 400, message: "请核对收件、实际首联和下一行动的时间顺序" };
  const intakeKey = createHash("sha256").update(JSON.stringify([
    String(context.userId), input.title, input.contactEmail ?? input.counterparty, contactedAt.toISOString(), input.channel, input.evidence,
  ])).digest("hex");
  try {
    return await prisma.$transaction(async tx => {
      await lockSalesRecorder(tx, context);
      const prior = await tx.salesMatter.findFirst({
        where: { assigneeId: context.userId, OR: [{ intakeKey }, ...(input.contactEmail ? [{
          title: input.title, contactEmail: input.contactEmail,
          legacyTask: { is: { contactedAt: minuteWindow(contactedAt), contactMethod: input.channel, note: input.note, doneBy: context.userId } },
        }] : [])] },
        select: { id: true },
      });
      if (prior) return { status: 200, id: String(prior.id), message: "已打开原登记" };
      const row = await tx.salesMatter.create({
        data: {
          title: input.title, summary: input.summary, counterparty: input.counterparty, contactEmail: input.contactEmail,
          assigneeId: context.userId, intakeKey, receivedAt, firstContactAt: contactedAt,
          activities: { create: {
            actorId: context.userId, kind: "first", occurredAt: contactedAt,
            channel: input.channel, evidence: input.evidence, note: input.note,
          } },
          ...(input.next && { actions: { create: {
            title: input.next.title, kind: input.next.kind, waitFor: input.next.waitFor, commitmentEvidence: input.next.evidence,
            dueAt: new Date(input.next.dueAt), originalDueAt: new Date(input.next.dueAt), openedAt: contactedAt,
          } } }),
        },
        select: { id: true },
      });
      return { status: 200, id: String(row.id), message: "已登记，客户身份待核" };
    });
  } catch (error) {
    if (error instanceof MatterError) return { status: error.status, message: error.message };
    if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034"].includes(error.code))
      return { status: 409, message: "已有相同登记，请核对事项工作台" };
    throw error;
  }
}

export async function getMatterHistory(context: TeamUserContext, value?: string) {
  const id = identifier.safeParse(value);
  if (!id.success) return null;
  const task = await readHistoricalContact(context, BigInt(id.data));
  if (!task || await prisma.salesMatter.findUnique({ where: { legacyTaskId: task.id }, select: { id: true } })) return null;
  const matches = await findMatchingDirectMatter(prisma, context.userId, task);
  return {
    id: id.data, peer: task.peer, at: task.contactedAt.toISOString(), note: task.note, channel: task.contactMethod,
    suggestedMatterId: matches.length === 1 ? String(matches[0].id) : null,
    follow: task.followupNote && task.followedAt ? { note: task.followupNote, at: task.followedAt.toISOString() } : null,
  };
}

export async function attachHistoricalContact(context: TeamUserContext, input: z.infer<typeof matterHistory>) {
  try {
    return await prisma.$transaction(async tx => {
      await lockSalesRecorder(tx, context);
      const previous = await readHistoricalContact(context, BigInt(input.taskId), tx);
      if (!previous) throw new MatterError(404, "此历史首联不可查看或缺少实际沟通记录");
      if (+previous.contactedAt > Date.now() || minute(previous.contactedAt) < minute(previous.receivedAt)
        || previous.contactedAt > previous.doneAt)
        throw new MatterError(409, "历史首联时间需核实");
      const existingLink = await tx.salesMatter.findUnique({ where: { legacyTaskId: previous.id }, select: { id: true, assigneeId: true } });
      if (existingLink) {
        if (existingLink.assigneeId !== context.userId ||
          (input.target.mode === "existing" && existingLink.id !== BigInt(input.target.id)))
          throw new MatterError(409, "此首联已接续到其他事项");
        return { status: 200, id: String(existingLink.id), message: "已打开原接续事项" };
      }
      const target = input.target;
      const event = { actorId: context.userId, kind: "history", occurredAt: new Date(), note: input.basis };
      const historicalNext = previous.nextAt && previous.nextStep && !previous.followedAt
        ? { title: previous.nextStep.slice(0, 140), kind: "复查", waitFor: "我方", dueAt: previous.nextAt,
          originalDueAt: previous.nextAt, openedAt: previous.contactedAt }
        : null;
      if (target.mode === "new") {
        if (previous.websiteLeadId && await tx.salesMatter.findUnique({ where: { sourceLeadId: previous.websiteLeadId }, select: { id: true } }))
          throw new MatterError(409, "该官网询盘已有采购事项，请选择已有事项");
        if ((await findMatchingDirectMatter(tx, context.userId, previous)).length)
          throw new MatterError(409, "这次首联已有登记，请选择已有事项接续");
        const row = await tx.salesMatter.create({ data: {
          title: target.title, summary: target.summary, counterparty: previous.peer.slice(0, 140),
          contactEmail: z.email().safeParse(previous.peer.trim()).success ? previous.peer.trim().toLowerCase().slice(0, 128) : null,
          sourceLeadId: previous.websiteLeadId, legacyTaskId: previous.id,
          assigneeId: context.userId, receivedAt: previous.receivedAt, acceptedAt: previous.acceptedAt,
          firstContactAt: previous.contactedAt, activities: { create: event },
          ...(historicalNext && { actions: { create: historicalNext } }),
        }, select: { id: true } });
        return { status: 200, id: String(row.id), message: "已接续历史首联" };
      }
      const matter = await tx.salesMatter.findFirst({
        where: { id: BigInt(target.id), assigneeId: context.userId, proposedId: null },
        include: { activities: true, actions: true },
      });
      if (!matter) throw new MatterError(404, "当前事项不可接续");
      if (matter.legacyTaskId || matter.revision !== target.revision) throw new MatterError(409, "事项已更新，请刷新后核对");
      if (previous.linkedCustomerId && matter.customerId && previous.linkedCustomerId !== matter.customerId)
        throw new MatterError(409, "两条记录关联的客户不一致");
      const sameSource = previous.websiteLeadId !== null && matter.sourceLeadId === previous.websiteLeadId;
      if (previous.websiteLeadId && matter.sourceLeadId && !sameSource)
        throw new MatterError(409, "两条事项对应不同官网询盘，请核对采购需求");
      if (!sameSource && (!matter.contactEmail || matter.contactEmail !== previous.peer.trim().toLowerCase()))
        throw new MatterError(409, "请核对历史记录和当前事项的客户邮箱");
      const first = matter.activities.find(activity => activity.kind === "first");
      if (first && (minute(first.occurredAt) !== minute(previous.contactedAt) || first.channel !== previous.contactMethod || first.actorId !== previous.doneBy))
        throw new MatterError(409, "两条首联的时间、渠道或执行人不同，需先核实");
      const hasHistoricalFollow = Boolean(previous.followedAt && previous.followupNote);
      const follows = matter.activities.filter(activity => activity.kind === "follow");
      const matchedFollow = follows.find(activity => String(activity.id) === target.follow);
      if (hasHistoricalFollow && follows.length && !matchedFollow && target.follow !== "separate")
        throw new MatterError(400, "请选择历史跟进对应的沟通记录，或确认是另一次跟进");
      if (target.follow && target.follow !== "separate" && (!hasHistoricalFollow || !matchedFollow))
        throw new MatterError(400, "所选跟进记录不可用");
      const changed = await tx.salesMatter.updateMany({
        where: { id: matter.id, revision: target.revision },
        data: { legacyTaskId: previous.id, sourceLeadId: matter.sourceLeadId ?? previous.websiteLeadId,
          legacyFollowActivityId: matchedFollow?.id, revision: { increment: 1 },
          firstContactAt: matter.firstContactAt ?? previous.contactedAt, acceptedAt: matter.acceptedAt ?? previous.acceptedAt },
      });
      if (!changed.count) throw new MatterError(409, "事项已更新，请刷新后核对");
      await tx.salesMatterActivity.create({ data: { ...event, matterId: matter.id } });
      if (historicalNext && !matter.actions.some(item => item.title === historicalNext.title && +item.dueAt === +historicalNext.dueAt))
        await tx.salesMatterAction.create({ data: { ...historicalNext, matterId: matter.id } });
      return { status: 200, id: target.id, message: "已接续历史首联" };
    });
  } catch (error) {
    if (error instanceof MatterError) return { status: error.status, message: error.message };
    if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034"].includes(error.code))
      return { status: 409, message: "事项正在更新，请刷新后核对" };
    throw error;
  }
}

export async function readSalesMatters(context: TeamUserContext, customerId?: bigint, ids?: bigint[]) {
  const excluded = await excludedForwardMatters();
  const rows = await prisma.salesMatter.findMany({
    where: { ...scope(context), customerId, id: { in: ids, notIn: excluded } }, orderBy: { receivedAt: "desc" },
    include: {
      activities: { orderBy: [{ occurredAt: "desc" }, { id: "desc" }] },
      actions: { orderBy: [{ dueAt: "asc" }, { id: "asc" }] },
      legacyTask: true,
    },
  });
  const customerIds = [...new Set(rows.flatMap(row => [
    ...(row.customerId === null ? [] : [row.customerId]),
    ...row.activities.flatMap(item => {
      if (item.previousCustomerId !== null && item.nextCustomerId !== null)
        return [item.previousCustomerId, item.nextCustomerId];
      const id = item.kind === "review_exclude" && item.evidence?.match(/^客户档案 #([1-9]\d*)$/)?.[1];
      return id ? [BigInt(id)] : [];
    }),
  ]))];
  const mailMatters = rows.filter(row => context.isCompanyManager || row.assigneeId === context.userId);
  const tasks = new Map(mailMatters.flatMap(row => row.legacyTaskId ? [[row.legacyTaskId, row.assigneeId] as const] : []));
  const [customers, allowed, sources, anchors, deadlines] = await Promise.all([
    prisma.customer.findMany({
      where: { id: { in: customerIds }, deletedAt: null, publicSeaStatus: "private" },
      select: { id: true, customerName: true, ownerId: true, userId: true },
    }),
    getCustomerAccessWhere(context),
    context.isCompanyManager && customerId ? prisma.lead.findMany({
      where: { customerId, sourceType: "website", deletedAt: null },
      select: { id: true, title: true },
      orderBy: { createdAt: "desc" },
    }) : [],
    readMatterEmailAnchors([...tasks.keys()]),
    readCustomerDeadlines([...tasks.keys()]),
  ]);
  const [readable, people, correspondence, replies] = await Promise.all([
    prisma.customer.findMany({ where: { AND: [allowed, { id: { in: customerIds } }] }, select: { id: true } }),
    prisma.user.findMany({
      where: { role: "user", OR: [{ status: 1, deletedAt: null, teamRole: "sales" },
        { id: { in: [...customers.map(customer => customer.ownerId ?? customer.userId), ...rows.flatMap(row => [row.assigneeId, ...(row.proposedId ? [row.proposedId] : []),
          ...(row.legacyTask?.doneBy ? [row.legacyTask.doneBy] : []),
          ...row.activities.map(item => item.actorId), ...row.actions.flatMap(item => item.responsibleId ? [item.responsibleId] : [])])] } }] },
      select: { id: true, nickname: true, username: true, teamRole: true, status: true, deletedAt: true },
    }),
    readMatterEmailEvidence(context.userId, mailMatters, anchors, { deliveries: true, feedback: true }),
    readVerifiedReplies(context.userId, anchors.map(anchor => ({ ...anchor, id: anchor.taskId,
      originalSender: anchor.sender, assigneeId: tasks.get(anchor.taskId) ?? null,
    })), { directOnly: true }),
  ]);
  const anchorsByTask = new Map(anchors.map(anchor => [anchor.taskId, anchor]));
  const calendar = responseWorkCalendar(process.env.CRM_RESPONSE_WORK_CALENDAR);
  const now = Date.now();
  const mailByMatter = Map.groupBy(correspondence, row => row.matterId);
  const linkedSources = new Set(rows.flatMap(row => row.sourceLeadId ? [row.sourceLeadId] : []));
  const canReadCustomer = new Set(readable.map(item => item.id));
  const projects = canReadCustomer.size ? await prisma.procurementProject.findMany({
    where: { customerId: { in: [...canReadCustomer] } },
    orderBy: [{ title: "asc" }, { id: "asc" }],
    select: { ...projectLocationFields, customerId: true, title: true, sale: true },
  }) : [];
  const confirmerIds = [...new Set(projects.flatMap(project => project.sale ? [project.sale.confirmedBy] : []))];
  const displayedProjects = new Set(mailMatters.map(matter => matter.projectId));
  const [confirmers, locationViews] = await Promise.all([
    confirmerIds.length ? prisma.user.findMany({
      where: { id: { in: confirmerIds } }, select: { id: true, nickname: true, username: true },
    }) : [],
    readProjectLocations(context.userId, projects.filter(project => displayedProjects.has(project.id)), excluded),
  ]);
  const projectsByCustomer = new Map<bigint, typeof projects>();
  for (const project of projects) {
    const list = projectsByCustomer.get(project.customerId) ?? [];
    list.push(project);
    projectsByCustomer.set(project.customerId, list);
  }
  const customersById = new Map(customers.map(customer => [customer.id, customer]));
  const names = new Map([...people, ...confirmers].map(person => [person.id, person.nickname || person.username]));
  const name = (id: bigint) => names.get(id) || "历史账号";
  return {
    assignment: context.isCompanyManager && customerId ? {
      customerId: String(customerId),
      sources: sources.filter(source => !linkedSources.has(source.id)).map(source => ({ id: String(source.id), title: source.title })),
    } : null,
    people: people.filter(person => person.teamRole === "sales" && person.status === 1 && !person.deletedAt && person.id !== context.userId)
      .map(person => ({ id: String(person.id), name: name(person.id) })),
    matters: rows.flatMap(row => {
      const customer = row.customerId === null ? undefined : customersById.get(row.customerId);
      if (!customer && row.customerId !== null) return [];
      const pending = !context.isCompanyManager && row.assigneeId !== context.userId;
      const ownProjects = row.customerId !== null && !pending ? projectsByCustomer.get(row.customerId) ?? [] : [];
      const assignedProject = ownProjects.find(project => project.id === row.projectId);
      const location = assignedProject ? locationViews.get(assignedProject.id) : undefined;
      const activityById = new Map(row.activities.map(activity => [activity.id, activity]));
      const legacy = row.legacyTask;
      const review = row.activities.filter(item => item.kind === "review_return" || item.kind === "review_submit" || item.kind === "review_exclude")
        .sort((left, right) => left.id > right.id ? -1 : left.id < right.id ? 1 : 0)[0];
      const exclusions = new Map<string, typeof row.activities[number]>();
      for (const item of [...row.activities].sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0)) {
        if (!item.evidence?.match(/^客户档案 #[1-9]\d*$/)) continue;
        if (item.kind === "review_exclude") exclusions.set(item.evidence, item);
        if (item.kind === "review_restore") exclusions.delete(item.evidence);
      }
      const events: { id: string; kind: string; actor: string; note: string; channel: string | null; evidence: string | null;
        at: string | null; recordedAt: string; customerChange?: { from: string; to: string } }[] =
        row.activities.map(item => {
          const from = item.previousCustomerId === null ? undefined : customersById.get(item.previousCustomerId);
          const to = item.nextCustomerId === null ? undefined : customersById.get(item.nextCustomerId);
          const customerChange = from && to && canReadCustomer.has(from.id) && canReadCustomer.has(to.id)
            ? { from: `${from.customerName} #${from.id}`, to: `${to.customerName} #${to.id}` } : undefined;
          const excludedId = ["review_exclude", "review_restore"].includes(item.kind) && item.evidence?.match(/^客户档案 #([1-9]\d*)$/)?.[1];
          const hidden = excludedId && !canReadCustomer.has(BigInt(excludedId));
          const privateCorrection = item.kind === "correct_customer" && !customerChange;
          return {
            id: String(item.id), kind: item.kind, actor: name(item.actorId), channel: item.channel,
            note: privateCorrection ? "运营已更正客户关联。" : hidden ? "已排除一个无权查看的客户档案，请继续核对客户身份。" : item.note,
            evidence: privateCorrection || hidden ? null : item.evidence,
            at: item.occurredAt.toISOString(), recordedAt: item.recordedAt.toISOString(), customerChange,
          };
        });
      if (legacy?.doneAt && legacy.contactedAt && legacy.doneBy && legacy.note && !events.some(item => item.kind === "first")) {
        events.push({ id: `first-${legacy.id}`, kind: "first", actor: name(legacy.doneBy), note: legacy.note, channel: legacy.contactMethod,
          evidence: `原首联任务 #${legacy.id}`, at: legacy.contactedAt.toISOString(), recordedAt: legacy.doneAt.toISOString() });
      }
      if (legacy?.followedAt && legacy.followupNote && !row.legacyFollowActivityId) {
        events.push({ id: `follow-${legacy.id}`, kind: "follow", actor: "历史登记", note: legacy.followupNote, channel: null,
          evidence: `原首联任务 #${legacy.id}`, at: null, recordedAt: legacy.followedAt.toISOString() });
      }
      events.sort((left, right) => (right.at ?? right.recordedAt).localeCompare(left.at ?? left.recordedAt));
      const mail = mailByMatter.get(row.id) ?? [];
      const acceptedMailActions = new Set(row.actions.flatMap(action => action.mailEvidenceKey ? [action.mailEvidenceKey] : []));
      const recordedDeliveries = new Set(row.activities.flatMap(activity => activity.deliveryEvidenceKey ? [activity.deliveryEvidenceKey] : []));
      const recordedFeedback = new Map(row.activities.flatMap(activity => activity.mailFeedbackKey
        ? [[activity.mailFeedbackKey, activity] as const] : []));
      const feedbackByFile = Map.groupBy([...recordedFeedback.values()], item => item.feedbackDeliveryKey);
      const accessibleDeliveries = new Map(mail.flatMap(item => (item.deliveredFiles ?? []).flatMap(file =>
        file.href ? [[file.key, { href: file.href, name: file.name }] as const] : [],
      )));
      const taskId = pending ? null : row.legacyTaskId;
      const received = taskId ? anchorsByTask.get(taskId)?.businessReceivedAt : null;
      const customerDeadline = taskId ? deadlines.get(taskId) : null;
      const reply = taskId ? replies.get(taskId) : null;
      const firstInThread = mail.findLast(item => item.direction === "sales" && !item.deliveryFailed)?.at;
      const firstEmailAt = reply?.state === "sent" && (!firstInThread || reply.at < firstInThread) ? reply.at : firstInThread;
      const timing = received ? responseTiming(received, customerDeadline?.deadlineAt ?? null, calendar) : null;
      const remindAt = timing?.remindAt ?? customerDeadline?.deadlineAt;
      const responsePending = !row.firstContactAt && !legacy?.doneAt && !firstEmailAt;
      return [{
        id: String(row.id), revision: row.revision, title: row.title, summary: row.summary,
        customer: customer?.customerName ?? row.counterparty ?? "客户待核",
        customerHref: customer && canReadCustomer.has(customer.id) ? `/dashboard/customers/${customer.id}` : null,
        project: assignedProject ? {
          id: String(assignedProject.id), title: assignedProject.title, locations: location?.locations ?? [],
          locationConflict: location?.conflict ?? false, locationSources: location?.sources ?? [],
          formCountries: context.isCompanyManager ? location?.formCountries ?? [] : [],
          locationVersion: context.isCompanyManager ? locationVersion(assignedProject.locations, assignedProject.locationsReviewedAt) : null,
          sale: assignedProject.sale ? {
            source: assignedProject.sale.source, reference: assignedProject.sale.reference,
            concludedAt: assignedProject.sale.concludedAt.toISOString(), confirmedAt: assignedProject.sale.confirmedAt.toISOString(),
            confirmedBy: name(assignedProject.sale.confirmedBy),
          } : null,
        } : null,
        projectOptions: ownProjects.filter(project => project.id !== row.projectId)
          .map(project => ({ id: String(project.id), title: project.title })),
        customerCorrectionFrom: context.isCompanyManager && customer ? String(customer.id) : null,
        counterparty: pending ? null : row.counterparty,
        contactEmail: pending ? null : row.contactEmail,
        owner: customer ? name(customer.ownerId ?? customer.userId) : null, assignee: name(row.assigneeId),
        unverified: row.customerId === null, legacyTaskId: pending || !legacy ? null : String(legacy.id),
        reviewState: row.customerId !== null ? null : review?.kind === "review_return" ? "returned"
          : review?.kind === "review_exclude" && exclusions.size ? "excluded" : review?.kind === "review_exclude" ? "restored" : review ? "submitted" : null,
        reviewNote: pending || review?.kind === "review_exclude" ? null : row.customerId === null ? review?.note ?? null : null,
        excludedCount: pending ? 0 : exclusions.size,
        exclusions: context.isCompanyManager && !pending ? [...exclusions.values()].flatMap(item => {
          const excludedId = item.evidence?.match(/^客户档案 #([1-9]\d*)$/)?.[1];
          const excludedCustomer = customers.find(candidate => String(candidate.id) === excludedId);
          return excludedCustomer && canReadCustomer.has(excludedCustomer.id)
            ? [{ id: String(item.id), name: excludedCustomer.customerName, note: item.note }] : [];
        }) : [],
        legacyHref: legacy && (context.isCompanyManager ? legacy.sourceUserId === context.userId : legacy.assigneeId === context.userId)
          ? `/dashboard/followups/first-contact?task=${legacy.id}` : null,
        mine: context.teamRole === "sales" && row.assigneeId === context.userId,
        incoming: context.teamRole === "sales" && row.proposedId === context.userId,
        proposed: row.proposedId ? name(row.proposedId) : null, reason: row.transferReason,
        acceptedAt: row.acceptedAt?.toISOString(), firstAt: row.firstContactAt?.toISOString(),
        firstEmailAt: firstEmailAt?.toISOString() ?? null,
        response: received && timing ? {
          received: received.toISOString(), deadline: timing.deadline.toISOString(),
          workReminder: timing.workReminder?.toISOString(), pending: responsePending,
          due: responsePending && !!remindAt && +remindAt <= now,
          customerDeadline: customerDeadline ? {
            at: customerDeadline.deadlineAt.toISOString(), evidence: customerDeadline.evidence, priority: timing.priorityCustomer,
          } : null,
          coverage: firstEmailAt ? null : mail.some(item => item.deliveryFailed) ? "failed" :
            reply?.state === "untracked" ? "untracked" : reply?.state === "not_found" ? "not_found" : null,
        } : null,
        emailEvents: mail.map(item => ({
          id: String(item.archiveId), direction: item.direction, at: item.at.toISOString(),
          viaForward: item.viaForward, deliveryFailed: item.deliveryFailed, attachmentResend: item.attachmentResend,
          href: item.href, signal: item.signal, evidenceKey: item.evidenceKey, actionRecorded: acceptedMailActions.has(item.evidenceKey),
          requests: requestKeys(item).map(request => ({ ...request, recorded: acceptedMailActions.has(request.key) })),
          deliveredFileCount: item.deliveredFiles?.length ?? 0,
          feedback: recordedFeedback.has(item.evidenceKey) ? {
            kind: recordedFeedback.get(item.evidenceKey)?.kind === "confirm_mail_receipt" ? "receipt" as const : "resend" as const,
            confirmed: true, file: null,
          } : item.href && item.feedback?.file.href && recordedDeliveries.has(item.feedback.file.key) ? {
            kind: item.feedback.kind, confirmed: false, file: item.feedback.file.name,
          } : null,
          deliveredFiles: (item.deliveredFiles ?? []).flatMap(file => file.href ? [{
            key: file.key, href: file.href, name: file.name, kind: file.kind, recorded: recordedDeliveries.has(file.key),
            eligibleActions: row.customerId && row.assigneeId === context.userId ? row.actions.flatMap(action =>
              matchesDeliveryCommitment(action, file, item.at, context.userId)
                ? [{ id: String(action.id), title: action.title }] : [],
            ) : [],
          }] : []),
        })),
        actions: row.actions.filter(item => !pending || !item.completedById).map(item => {
          const completion = item.completedById ? activityById.get(item.completedById) : undefined;
          const key = completion?.deliveryEvidenceKey;
          const latestFeedback = key ? (feedbackByFile.get(key) ?? []).toSorted((left, right) =>
            +right.occurredAt - +left.occurredAt || (right.id > left.id ? 1 : -1))[0] : null;
          return {
            id: String(item.id), title: item.title, kind: item.kind, waitFor: item.waitFor, dueAt: item.dueAt.toISOString(),
            originalDueAt: item.originalDueAt.toISOString(), evidence: pending ? null : item.commitmentEvidence,
            owner: name(item.responsibleId ?? completion?.actorId ?? row.assigneeId),
            done: !!item.completedById,
            verifiedDelivery: key && completion ? {
              at: completion.occurredAt.toISOString(), file: accessibleDeliveries.get(key) ?? null,
              feedback: latestFeedback ? {
                kind: latestFeedback.kind === "confirm_mail_receipt" ? "receipt" as const : "resend" as const,
                at: latestFeedback.occurredAt.toISOString(),
              } : null,
            } : null,
          };
        }),
        events: pending ? [] : events,
      }];
    }),
  };
}

export type SalesMatterView = Awaited<ReturnType<typeof readSalesMatters>>;

function requestKeys(item: Awaited<ReturnType<typeof readMatterEmailEvidence>>[number]) {
  if (!item.href) return [];
  return item.requests.map(request => ({
    title: request.title,
    key: createHash("sha256").update(JSON.stringify([item.evidenceKey, request.code])).digest("hex"),
  }));
}

export async function changeSalesMatter(context: TeamUserContext, request: z.infer<typeof matterRequest>) {
  try {
    await prisma.$transaction(async tx => {
      const id = BigInt(request.id);
      const actorId = context.userId;
      const command: Command = request.command;
      const matter = await tx.salesMatter.findFirst({ where: { id, ...scope(context) } });
      if (!matter) throw new MatterError(404, "事项不可用");
      if ((await excludedForwardMatters(tx, id)).length)
        throw new MatterError(409, "该邮件已有人工排除记录，请核对运营判定");
      if (command.type === "correct_customer" && !context.isCompanyManager)
        throw new MatterError(403, "请由运营更正客户关联");
      if ((command.type === "review_complete" || command.type === "create_customer") && !context.isCompanyManager)
        throw new MatterError(403, "请由运营完成客户核验");
      if (command.type === "project_sale" && !context.isCompanyManager)
        throw new MatterError(403, "请由运营核实项目成交");
      if (command.type === "project_locations" && !context.isCompanyManager)
        throw new MatterError(403, "请由运营核实项目落地国家");
      const reviewing = context.isCompanyManager && (command.type === "link" || command.type === "review_return" ||
        command.type === "review_exclude" || command.type === "review_restore" || command.type === "correct_customer" ||
        command.type === "review_complete" || command.type === "create_customer" ||
        command.type === "project_create" || command.type === "project_link" || command.type === "project_sale" ||
        command.type === "project_locations");
      const actor = await tx.user.findFirst({
        where: { id: actorId, ...users, teamRole: reviewing ? context.teamRole : "sales" },
        select: { id: true },
      });
      const incoming = command.type === "takeover" || command.type === "decline";
      if (!actor || (!reviewing && (incoming ? matter.proposedId : matter.assigneeId) !== actorId))
        throw new MatterError(403, "请由本事项当前经办或指定接任人办理");
      if (command.type !== "correct_customer" && matter.customerId !== null && !await tx.customer.findFirst({
        where: { id: matter.customerId, deletedAt: null, publicSeaStatus: "private" }, select: { id: true },
      })) throw new MatterError(404, "客户档案不可用");
      if (matter.revision !== request.revision) throw new MatterError(409, "事项已更新，请刷新后再操作");
      const currentTime = new Date();
      const update: Prisma.SalesMatterUncheckedUpdateManyInput = { revision: { increment: 1 } };
      let event: Prisma.SalesMatterActivityUncheckedCreateInput = {
        matterId: id, actorId, kind: command.type, occurredAt: currentTime, note: "",
      };
      const latestReview = ["link", "review_return", "review_submit", "review_exclude", "review_restore", "review_complete"].includes(command.type)
        ? await tx.salesMatterActivity.findFirst({
          where: { matterId: id, kind: { in: ["review_return", "review_submit"] } }, orderBy: { id: "desc" },
          select: { kind: true },
        }) : null;
      if (command.type === "project_locations") {
        if (!matter.customerId || matter.projectId !== BigInt(command.projectId))
          throw new MatterError(409, "事项所属项目已变化，请刷新后核对");
        const customer = await tx.customer.findFirst({
          where: { AND: [await getCustomerAccessWhere(context, tx), { id: matter.customerId, publicSeaStatus: "private" }] },
          select: { id: true },
        });
        if (!customer) throw new MatterError(404, "项目所属客户不可用");
        const codes = new Set(command.countries.map(marketCode));
        if (codes.has(null)) throw new MatterError(400, "请填写可识别的国家或地区");
        if (codes.size !== command.countries.length) throw new MatterError(400, "项目落地国家有重复");
        const locations = [...codes].flatMap(code => code ? [{ country: marketName(code), basis: command.basis }] : []);
        const [project] = await tx.$queryRaw<{ locations: string; reviewedAt: Date | null }[]>`
          SELECT CAST(locations AS CHAR) locations,locations_reviewed_at reviewedAt FROM procurement_projects
          WHERE id=${matter.projectId} AND customer_id=${customer.id} FOR UPDATE`;
        if (!project) throw new MatterError(404, "项目不可用");
        const existingLocations: Prisma.JsonValue = JSON.parse(project.locations);
        if (locationVersion(existingLocations, project.reviewedAt) !== command.version)
          throw new MatterError(409, "项目落地国家已更新，请刷新后核对");
        await tx.procurementProject.update({
          where: { id: matter.projectId }, data: { locations, locationsReviewedAt: currentTime },
        });
        const previous = projectLocations.safeParse(existingLocations);
        const before = previous.success ? previous.data.map(row => row.country).join("、").slice(0, 400) : "";
        const after = locations.map(row => row.country).join("、");
        event.note = `项目 #${matter.projectId} 上次人工登记的落地国家为「${before || "暂无登记"}」，本次核实为「${after || "待核"}」。`;
        event.evidence = command.basis;
      } else if (command.type === "project_sale") {
        if (!matter.customerId || matter.projectId !== BigInt(command.projectId))
          throw new MatterError(409, "事项所属项目已变化，请刷新后核对");
        const customer = await tx.customer.findFirst({
          where: { AND: [await getCustomerAccessWhere(context, tx), { id: matter.customerId, publicSeaStatus: "private" }] },
          select: { id: true },
        });
        if (!customer) throw new MatterError(404, "项目所属客户不可用");
        const concludedAt = new Date(command.at);
        if (concludedAt > currentTime) throw new MatterError(400, "实际成交时间不能晚于现在");
        if (await tx.procurementProjectSale.findUnique({ where: { projectId: matter.projectId }, select: { projectId: true } }))
          throw new MatterError(409, "项目已登记成交依据，请查看项目记录");
        await tx.procurementProjectSale.create({
          data: { projectId: matter.projectId, source: command.source, reference: command.basis, concludedAt, confirmedBy: actorId },
        });
        event.note = `运营已核实项目 #${matter.projectId} 成交`;
      } else if (command.type === "project_create" || command.type === "project_link") {
        if (!matter.customerId || matter.proposedId)
          throw new MatterError(409, "请先核实客户档案，并完成当前改派");
        const customer = await tx.customer.findFirst({
          where: { AND: [await getCustomerAccessWhere(context, tx), { id: matter.customerId, publicSeaStatus: "private" }] },
          select: { id: true },
        });
        if (!customer) throw new MatterError(404, "项目所属客户不可用");
        const project = command.type === "project_create" ? await tx.procurementProject.create({
          data: { customerId: customer.id, title: command.title, locations: command.locations,
            locationsReviewedAt: command.locations.length ? currentTime : null, createdBy: actorId },
          select: { id: true },
        }) : await tx.procurementProject.findFirst({
          where: { id: BigInt(command.projectId), customerId: customer.id }, select: { id: true },
        });
        if (!project) throw new MatterError(404, "请选择该客户的项目");
        if (project.id === matter.projectId) throw new MatterError(409, "该事项已归入此项目");
        update.projectId = project.id;
        event.note = matter.projectId === null ? `采购事项归入项目 #${project.id}` :
          `重新核对所属项目，从 #${matter.projectId} 更正为 #${project.id}`;
        event.evidence = command.basis;
      } else if (command.type === "create_customer") {
        if (matter.customerId !== null || matter.proposedId)
          throw new MatterError(409, "事项已关联客户或正在改派");
        if (matter.sourceLeadId) {
          const [source] = await tx.$queryRaw<{ customerId: bigint | null }[]>`
            SELECT customer_id AS customerId FROM leads WHERE id=${matter.sourceLeadId} FOR UPDATE`;
          if (!source || source.customerId !== null)
            throw new MatterError(409, "请先核对原询盘并复用已归档的客户");
        }
        const assignee = await tx.user.findFirst({
          where: { id: matter.assigneeId, ...users, teamRole: "sales" }, select: { email: true },
        });
        if (!assignee || !canAssignCustomer(assignee.email))
          throw new MatterError(409, "当前事项经办人无法接收新客户");
        const [sameCompany, addressMatches] = await Promise.all([
          tx.customer.findFirst({
            where: { deletedAt: null, OR: [
              { customerName: command.companyName }, { companyName: command.companyName },
            ] }, select: { id: true },
          }),
          matchCustomerAddresses(tx, [command.email], null),
        ]);
        if (sameCompany || addressMatches.length)
          throw new MatterError(409, "邮箱或公司名称已匹配现有档案，请先核对并复用现有客户");
        const customer = await createRegisteredCustomer(tx, {
          customerName: command.companyName, companyName: command.companyName, email: command.email,
          contactName: command.contactName, country: command.country, sourceChannel: "采购事项核验",
        }, matter.assigneeId, actorId);
        update.customerId = customer.id;
        event.nextCustomerId = customer.id;
        event.note = `核验后建档并关联客户 #${customer.id}。证据来源：${command.source}`;
        event.evidence = command.basis;
      } else if (command.type === "link" || command.type === "correct_customer" || command.type === "review_complete") {
        const customerId = BigInt(command.customerId);
        if (command.type === "correct_customer") {
          if (matter.customerId !== BigInt(command.previousCustomerId))
            throw new MatterError(409, "当前关联档案已变化，请刷新后核对");
          if (matter.customerId === customerId) throw new MatterError(400, "请选择不同的客户档案");
        } else {
          if (matter.customerId || matter.proposedId) throw new MatterError(409, "事项已关联客户或正在改派");
          if (command.type === "review_complete") {
            if (latestReview?.kind !== "review_return") throw new MatterError(409, "当前事项没有待处理的补证要求");
          } else if (latestReview?.kind === "review_return") {
            throw new MatterError(409, "请等业务员补证，或由运营提供独立依据完成核验");
          }
          if (latestReview && !context.isCompanyManager) throw new MatterError(403, "补充后请由运营核对并关联客户");
        }
        if (command.type === "correct_customer") {
          const available = await tx.$queryRaw<{ id: bigint }[]>`
            SELECT id FROM customers WHERE id IN (${BigInt(command.previousCustomerId)}, ${customerId})
              AND deleted_at IS NULL AND public_sea_status='private' ORDER BY id FOR UPDATE`;
          if (available.length !== 2) throw new MatterError(404, "原客户或目标客户档案不可用");
        }
        const exclusion = await tx.salesMatterActivity.findFirst({
          where: { matterId: id, kind: { in: ["review_exclude", "review_restore"] }, evidence: `客户档案 #${customerId}` },
          orderBy: { id: "desc" }, select: { kind: true },
        });
        if (exclusion?.kind === "review_exclude") throw new MatterError(409, "该客户档案已核实不匹配，不能关联此事项");
        const customer = await tx.customer.findFirst({
          where: { AND: [await getCustomerAccessWhere(context, tx), { id: customerId, publicSeaStatus: "private" }] },
          select: { id: true },
        });
        if (!customer) throw new MatterError(404, "请选择你有权查看的现有客户");
        const source = matter.sourceLeadId && (await tx.$queryRaw<{ customerId: bigint | null }[]>`
          SELECT customer_id AS customerId FROM leads WHERE id=${matter.sourceLeadId} FOR UPDATE`)[0];
        if (source && source.customerId && source.customerId !== customerId)
          throw new MatterError(409, command.type === "correct_customer" ? "原询盘已关联其他客户，请先核对原询盘归属" : "所选客户与原询盘已核实的档案不一致");
        update.customerId = customerId;
        if (command.type === "correct_customer") {
          update.projectId = null;
          event.previousCustomerId = matter.customerId;
          event.nextCustomerId = customerId;
          event.note = command.reason;
          event.evidence = command.basis;
        } else if (command.type === "review_complete") {
          event.nextCustomerId = customerId;
          event.note = `运营已补充独立依据并关联客户 #${customerId}，本轮补证已完成。证据来源：${command.source}`;
          event.evidence = command.basis;
        } else {
          event.note = command.basis;
        }
      } else if (command.type === "review_return") {
        if (!context.isCompanyManager) throw new MatterError(403, "请由运营退回待核事项");
        if (matter.customerId !== null || matter.proposedId || latestReview?.kind === "review_return")
          throw new MatterError(409, "当前事项不能退回补充依据");
        event.note = command.reason;
      } else if (command.type === "review_submit") {
        if (matter.customerId !== null || matter.proposedId || latestReview?.kind !== "review_return")
          throw new MatterError(409, "当前事项无需重新提交");
        event.note = command.basis;
      } else if (command.type === "review_exclude") {
        if (!context.isCompanyManager) throw new MatterError(403, "请由运营核对客户身份");
        if (matter.customerId !== null || matter.proposedId || latestReview?.kind === "review_return")
          throw new MatterError(409, "请先完成当前事项的依据补充");
        const customerId = BigInt(command.customerId);
        const customer = await tx.customer.findFirst({
          where: { AND: [await getCustomerAccessWhere(context, tx), { id: customerId, publicSeaStatus: "private" }] },
          select: { id: true, customerName: true },
        });
        if (!customer) throw new MatterError(404, "请选择你有权查看的现有客户");
        const evidence = `客户档案 #${customerId}`;
        const previous = await tx.salesMatterActivity.findFirst({
          where: { matterId: id, kind: { in: ["review_exclude", "review_restore"] }, evidence },
          orderBy: { id: "desc" }, select: { kind: true },
        });
        if (previous?.kind === "review_exclude") throw new MatterError(409, "该客户已排除，请继续核对其他客户");
        event.note = `排除 ${customer.customerName}：${command.basis}`;
        event.evidence = evidence;
      } else if (command.type === "review_restore") {
        if (!context.isCompanyManager) throw new MatterError(403, "请由运营重新核实");
        if (matter.customerId !== null || matter.proposedId || latestReview?.kind === "review_return")
          throw new MatterError(409, "当前事项不能撤销排除");
        const exclusion = await tx.salesMatterActivity.findFirst({
          where: { id: BigInt(command.exclusionId), matterId: id, kind: "review_exclude" },
          select: { id: true, evidence: true },
        });
        const excludedId = exclusion?.evidence?.match(/^客户档案 #([1-9]\d*)$/)?.[1];
        if (!exclusion || !excludedId) throw new MatterError(404, "排除记录不可用");
        const customer = await tx.customer.findFirst({
          where: { AND: [await getCustomerAccessWhere(context, tx), { id: BigInt(excludedId), publicSeaStatus: "private" }] },
          select: { id: true, customerName: true },
        });
        if (!customer) throw new MatterError(404, "客户档案不可用");
        const latest = await tx.salesMatterActivity.findFirst({
          where: { matterId: id, evidence: exclusion.evidence, kind: { in: ["review_exclude", "review_restore"] } },
          orderBy: { id: "desc" }, select: { id: true },
        });
        if (latest?.id !== exclusion.id) throw new MatterError(409, "排除记录已变化，请刷新后核对");
        event.note = `重新核实 ${customer.customerName}，撤销排除记录 #${exclusion.id}：${command.basis}`;
        event.evidence = exclusion.evidence;
      } else if (command.type === "accept") {
        if (matter.acceptedAt || matter.firstContactAt) throw new MatterError(409, "当前事项无需确认接手");
        update.acceptedAt = currentTime;
        event.note = "确认接手本次需求，客户长期负责人独立保留。";
      } else if (command.type === "transfer") {
        if (!matter.customerId || (!matter.acceptedAt && !matter.firstContactAt) || matter.proposedId)
          throw new MatterError(409, "请先关联客户并接手，且一次只能有一笔待确认改派");
        const target = await tx.user.findFirst({ where: { ...users, id: BigInt(command.targetId), teamRole: "sales" } });
        if (!target || target.id === actorId) throw new MatterError(400, "请选择另一名在岗业务员");
        update.proposedId = target.id;
        update.transferReason = command.reason;
        event.note = `申请交给 ${target.nickname || target.username}。${command.reason}。接任前由原经办继续负责。`;
      } else if (command.type === "takeover" || command.type === "decline") {
        update.proposedId = null;
        update.transferReason = null;
        if (command.type === "takeover") {
          update.assigneeId = actorId;
          update.acceptedAt = currentTime;
          event.note = "接任已确认，未办责任随事项交接，原首联与期限继续保留。";
        } else {
          event.note = `退回改派：${command.reason}。原经办继续负责。`;
        }
      } else if (command.type === "first" || command.type === "follow") {
        if (command.type === "first" ? (!matter.acceptedAt || !!matter.firstContactAt) : !matter.firstContactAt)
          throw new MatterError(409, "请按当前事项状态记录首联或后续跟进");
        const occurredAt = new Date(command.at);
        if (occurredAt > currentTime || occurredAt < matter.receivedAt ||
          (command.type === "follow" && matter.firstContactAt && occurredAt < matter.firstContactAt))
          throw new MatterError(400, "实际联系时间必须在相应询盘或首联之后，且不能晚于现在");
        if (command.type === "first") update.firstContactAt = occurredAt;
        if (command.type === "follow" && await tx.salesMatterActivity.findFirst({
          where: { matterId: id, kind: "follow", occurredAt, channel: command.channel, evidence: command.evidence },
          select: { id: true },
        })) throw new MatterError(409, "这次跟进已登记，请查看事项记录");
        event = { ...event, occurredAt, channel: command.channel, note: command.note, evidence: command.evidence };
      } else if (command.type === "confirm_mail_action") {
        if (!matter.acceptedAt && !matter.firstContactAt) throw new MatterError(409, "请先接手");
        const source = (await readMatterEmailEvidence(actorId, [matter])).find(item =>
          (item.signal && item.evidenceKey === command.key) || requestKeys(item).some(request => request.key === command.key));
        if (!source?.href) throw new MatterError(404, "这条邮件建议目前不可核对");
        const dueAt = new Date(command.dueAt);
        if (dueAt <= source.at) throw new MatterError(400, "行动期限须晚于实际邮件时间");
        if (await tx.salesMatterAction.findFirst({
          where: { matterId: id, mailEvidenceKey: command.key }, select: { id: true },
        })) throw new MatterError(409, "这项邮件要求已登记到该事项的行动中");
        const kind = source.direction === "customer" ? "客户要求" : "对客承诺";
        await tx.salesMatterAction.create({ data: {
          matterId: id, kind, title: command.title, waitFor: "我方", dueAt, originalDueAt: dueAt,
          openedAt: source.at, mailEvidenceKey: command.key, commitmentEvidence: `已人工核对往来邮件，原件登记时间 ${source.at.toISOString()}`,
        } });
        event.note = `根据往来邮件新增${kind}：${command.title}`;
      } else if (command.type === "confirm_mail_delivery") {
        if (!matter.customerId || (!matter.acceptedAt && !matter.firstContactAt))
          throw new MatterError(409, "请先接手并核实采购客户");
        const matching = (await readMatterEmailEvidence(actorId, [matter], undefined, { deliveries: true }))
          .flatMap(mail => (mail.deliveredFiles ?? []).filter(file => file.key === command.key && file.href)
            .map(file => ({ file, at: mail.at })));
        const source = matching[0];
        if (matching.length !== 1 || !source) throw new MatterError(404, "当前邮箱中无法核实此发件文件");
        const action = await tx.salesMatterAction.findFirst({ where: { id: BigInt(command.actionId), matterId: id } });
        if (!action || !matchesDeliveryCommitment(action, source.file, source.at, actorId))
          throw new MatterError(409, "请选择发件前已建立、文件类型和注明版本一致的未结对客承诺");
        event = {
          ...event, occurredAt: source.at, channel: "邮件", deliveryEvidenceKey: source.file.key, deliveryFile: source.file.name,
          note: `核实已发送${source.file.kind}文件，完成${action.kind === "重发文件" ? "待办" : "承诺"}「${action.title}」。`,
          evidence: "当前邮箱中已核实同一采购回复链的对客发件及附件。",
        };
      } else if (command.type === "confirm_mail_feedback") {
        if (!matter.customerId || (!matter.acceptedAt && !matter.firstContactAt))
          throw new MatterError(409, "请先接手并核实采购客户");
        const source = (await readMatterEmailEvidence(actorId, [matter], undefined, { feedback: true }))
          .find(mail => mail.evidenceKey === command.key);
        const feedback = source?.feedback;
        if (!source?.href || !feedback?.file.href || !await tx.salesMatterActivity.findFirst({
          where: { matterId: id, deliveryEvidenceKey: feedback.file.key }, select: { id: true },
        })) throw new MatterError(404, "当前邮箱中无法核实这封来信和对应的已核实发件");
        if (await tx.salesMatterActivity.findFirst({
          where: { matterId: id, mailFeedbackKey: command.key }, select: { id: true },
        })) throw new MatterError(409, "这封客户来信已核实");
        const resend = feedback.kind === "resend";
        event = {
          ...event, kind: resend ? "confirm_mail_resend" : "confirm_mail_receipt",
          occurredAt: source.at, channel: "邮件", mailFeedbackKey: command.key, feedbackDeliveryKey: feedback.file.key,
          note: resend ? `已核实客户对${feedback.file.kind}文件的重发反馈，新增重发待办。` : `已核实客户明确收到${feedback.file.kind}文件。`,
          evidence: "已人工核对客户来信、直接回复关系及已核实发件。",
        };
        if (resend) {
          const dueAt = command.dueAt ? new Date(command.dueAt) : null;
          if (!dueAt || dueAt <= source.at) throw new MatterError(400, "请填写晚于客户来信时间的重发期限");
          const revision = deliveryRevision(feedback.file.name);
          await tx.salesMatterAction.create({ data: {
            matterId: id, kind: "重发文件", title: `重发${feedback.file.kind}${revision ? ` · 版本 ${revision}` : ""}`,
            waitFor: "我方", dueAt, originalDueAt: dueAt, openedAt: source.at,
            commitmentEvidence: event.evidence,
          } });
        } else if (command.dueAt) {
          throw new MatterError(400, "确认客户收讫无需设置重发期限");
        }
      } else {
        if (!matter.acceptedAt && !matter.firstContactAt) throw new MatterError(409, "请先接手");
        event.note = `安排${command.next.kind}：${command.next.title}`;
      }
      const changed = await tx.salesMatter.updateMany({ where: { id, revision: request.revision }, data: update });
      if (!changed.count) throw new MatterError(409, "事项已更新，请刷新后再操作");
      const activity = await tx.salesMatterActivity.create({ data: event });
      const completedActionId = command.type === "confirm_mail_delivery" ? command.actionId :
        command.type === "follow" ? command.completes : undefined;
      if (completedActionId) {
        const completed = await tx.salesMatterAction.updateMany({
          where: { id: BigInt(completedActionId), matterId: id, completedById: null, OR: [{ responsibleId: null }, { responsibleId: actorId }] },
          data: { completedById: activity.id },
        });
        if (!completed.count) throw new MatterError(409, "所选行动已完成、不可用或属于另一位负责人");
      }
      if ("next" in command && command.next) {
        const next = command.next;
        const due = new Date(next.dueAt);
        if (due <= event.occurredAt) throw new MatterError(400, "行动期限须晚于本次记录的发生时间");
        const responsible = next.responsibleId ? BigInt(next.responsibleId) : null;
        if (responsible && (next.kind !== "内部任务" ||
          !await tx.user.findFirst({ where: { ...users, teamRole: "sales", id: responsible }, select: { id: true } })))
          throw new MatterError(400, "仅内部任务可指定另一位在岗协办");
        await tx.salesMatterAction.create({ data: {
          matterId: id, title: next.title, kind: next.kind, waitFor: next.waitFor, dueAt: due,
          originalDueAt: due, openedAt: event.occurredAt, commitmentEvidence: next.evidence, responsibleId: responsible,
        } });
      }
    }, request.command.type === "create_customer" ? { isolationLevel: Prisma.TransactionIsolationLevel.Serializable } : undefined);
    return { status: 200, message: "已保存" };
  } catch (error) {
    if (error instanceof MatterError) return { status: error.status, message: error.message };
    if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034"].includes(error.code))
      return { status: 409, message: "事项正在更新，请重试" };
    throw error;
  }
}
