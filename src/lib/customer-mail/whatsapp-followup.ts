import { prisma } from "@/lib/prisma";
import { Prisma } from "@/generated/prisma/client";
import { getCustomerAccessWhere, getTeamUserContext, type TeamUserContext } from "@/lib/team-permissions";
import type { UserPayload } from "@/lib/auth";
import { whatsAppReview } from "./whatsapp";
import { advanceWhatsApp, reviewStamp, WhatsAppConflict, type WorkflowCommand } from "./whatsapp-workflow";

export async function whatsAppWorklist(ctx: TeamUserContext, customerId?: bigint) {
  const leads = await prisma.lead.findMany({
    where: { sourceType: "whatsapp", deletedAt: null, ...(customerId ? { customerId } : {}),
      remark: { contains: "review-v1" } },
    orderBy: { id: "asc" },
    select: { id: true, title: true, customerId: true, userId: true, leadNo: true, remark: true },
  });
  const customers = await prisma.customer.findMany({ where: await getCustomerAccessWhere(ctx),
    select: { id: true, ownerId: true } });
  const accessible = new Map(customers.map(row => [String(row.id), row]));
  const users = await prisma.user.findMany({ where: { deletedAt: null, status: 1, role: "user" },
    select: { id: true, nickname: true, username: true, teamRole: true } });
  const names = new Map(users.map(row => [String(row.id), row.nickname || row.username]));
  const items = leads.flatMap(lead => {
    let raw: unknown;
    try { raw = JSON.parse(lead.remark || "null"); } catch { return []; }
    const parsed = whatsAppReview.safeParse(raw);
    if (!parsed.success || !parsed.data.phaseOne) return [];
    const review = parsed.data.phaseOne;
    const isSourceOwner = lead.userId === ctx.userId;
    const nominated = review.handoff.targetId === String(ctx.userId);
    if (!ctx.isCompanyManager && !isSourceOwner && !nominated) return [];
    return [{ id: String(lead.id), key: lead.leadNo, title: lead.title, customerId: lead.customerId?.toString() ?? null,
      customerHref: lead.customerId && accessible.has(String(lead.customerId)) ? "/dashboard/customers/" + lead.customerId : null,
      ownerName: accessible.get(String(lead.customerId))?.ownerId
        ? names.get(String(accessible.get(String(lead.customerId))?.ownerId)) || "原负责人" : "未开放档案权限",
      need: parsed.data.need, review, stamp: reviewStamp(lead.remark!),
      stale: Date.now() - new Date(review.sourceThrough).getTime() > 24 * 60 * 60 * 1000,
      targetName: names.get(review.handoff.targetId || "") || review.suggestedName,
      canRequest: ctx.isCompanyManager,
      canRespond: nominated && review.handoff.state === "requested",
      canProgress: nominated && review.handoff.state === "accepted",
      proofs: isSourceOwner ? parsed.data.proofs : [],
    }];
  });
  return { items, users: ctx.isCompanyManager ? users.filter(row => row.teamRole === "sales")
    .map(row => ({ id: String(row.id), name: row.nickname || row.username })) : [] };
}
export type WhatsAppWorklist = Awaited<ReturnType<typeof whatsAppWorklist>>;

export async function changeWhatsAppFollowup(user: UserPayload, leadId: bigint, command: WorkflowCommand) {
  return prisma.$transaction(async tx => {
    const ctx = await getTeamUserContext(user, tx);
    if (!ctx) throw new WhatsAppConflict("当前账号不可用");
    const lead = await tx.lead.findFirst({ where: { id: leadId, sourceType: "whatsapp", deletedAt: null } });
    if (!lead?.remark) throw new WhatsAppConflict("记录不可用");
    const parsed = whatsAppReview.safeParse(JSON.parse(lead.remark));
    if (!parsed.success || !parsed.data.phaseOne) throw new WhatsAppConflict("该记录未纳入本期审核");
    const current = parsed.data.phaseOne;
    if (!ctx.isCompanyManager && current.handoff.targetId !== String(ctx.userId)) throw new WhatsAppConflict("无权处理此记录");
    if (reviewStamp(lead.remark) !== command.stamp) throw new WhatsAppConflict("记录已变化，请刷新后核对");
    let customerId = lead.customerId;
    let next = current;
    if (command.action === "link") {
      if (!ctx.isCompanyManager || lead.customerId) throw new WhatsAppConflict("仅管理员可为待关联线索确认身份");
      const customer = await tx.customer.findFirst({ where: { AND: [{ id: BigInt(command.customerId) }, await getCustomerAccessWhere(ctx, tx)] }, select: { id: true } });
      if (!customer) throw new WhatsAppConflict("目标客户不可用");
      const duplicate = await tx.lead.findFirst({ where: { customerId: customer.id, sourceType: "whatsapp", deletedAt: null } });
      if (duplicate) throw new WhatsAppConflict("该档案已有 WhatsApp 线索，请先核对身份，不能自动合并");
      customerId = customer.id;
      next = { ...current, revision: current.revision + 1,
        identity: "人工确认关联：" + command.note };
    } else {
      if (command.action === "request") {
        const target = await tx.user.findFirst({ where: { id: BigInt(command.targetId), status: 1,
          deletedAt: null, role: "user", teamRole: "sales" }, select: { id: true } });
        if (!target) throw new WhatsAppConflict("请选择在岗业务员");
      }
      next = advanceWhatsApp(current, command, { id: String(ctx.userId), manager: ctx.isCompanyManager });
    }
    const review = { ...parsed.data, phaseOne: next };
    const saved = await tx.lead.updateMany({ where: { id: lead.id, remark: lead.remark, updatedAt: lead.updatedAt, deletedAt: null },
      data: { remark: JSON.stringify(review), customerId } });
    if (saved.count !== 1) throw new WhatsAppConflict("记录已变化，请刷新后核对");
    if (customerId) {
      await tx.customerActivity.create({ data: { userId: ctx.userId, customerId,
        activityType: "whatsapp_workflow", relatedType: "whatsapp_review", relatedId: lead.id,
        title: "WhatsApp 接手流程 · " + command.action,
        content: JSON.stringify({ revision: next.revision, actorId: String(ctx.userId), command, before: current.handoff, after: next.handoff }),
      } });
      if (command.action === "progress" && command.contactAt) {
        await tx.customerActivity.create({ data: { userId: ctx.userId, customerId,
          activityType: "whatsapp_sales_contact", relatedType: "whatsapp", relatedId: lead.id,
          title: "已记录实际联系 · " + command.channel, content: command.note + "\n依据：" + command.proof,
          occurredAt: new Date(command.contactAt) } });
      }
    }
    return { revision: next.revision };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}
