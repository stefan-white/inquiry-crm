import { auditWecomWrite } from "@/lib/wecom-operation";
import { errorCategory } from "@/lib/safe-log";
import { canAssignCustomer } from "@/lib/customer-mail/identity";
import { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import {
  fail,
  forbidden,
  getTeamFromRequest,
  success,
  unauthorized,
} from "@/lib/api-utils";
import { contactStates, createCustomerActivity } from "@/lib/customers/timeline";
import { readCustomer, readCustomerMeta, serializeCustomer } from "@/lib/customers/service";
import {
  getCustomerAccessWhere,
  mergeCustomerWhere,
  ownedCustomerWhere,
  parseOptionalBigInt,
} from "@/lib/team-permissions";

const UpdateSchema = z.object({
  customerName: z.string().min(1).max(128).optional(),
  companyName: z.string().max(255).optional().nullable(),
  contactName: z.string().max(128).optional().nullable(),
  email: z.string().max(128).optional().nullable(),
  phone: z.string().max(64).optional().nullable(),
  whatsapp: z.string().max(64).optional().nullable(),
  website: z.string().max(255).optional().nullable(),
  country: z.string().max(64).optional().nullable(),
  city: z.string().max(64).optional().nullable(),
  sourceChannel: z.string().max(32).optional().nullable(),
  customerSource: z.string().max(64).optional().nullable(),
  interestedProduct: z.string().max(255).optional().nullable(),
  status: z.string().max(32).optional(),
  followupStatus: z.string().max(32).optional().nullable(),
  nextAction: z.string().trim().max(255).optional().nullable(),
  level: z.string().max(16).optional().nullable(),
  category: z.string().max(64).optional().nullable(),
  remark: z.string().optional().nullable(),
  nextFollowupAt: z.string().optional().nullable(),
  ownerId: z.string().regex(/^[1-9]\d{0,18}$/).optional().nullable(),
  expectedOwnerId: z.string().regex(/^[1-9]\d{0,18}$/).optional(),
  collaboratorIds: z.array(z.string().min(1)).max(20).optional(),
});

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const context = await getTeamFromRequest(request);
  if (!context) return unauthorized();
  const { id } = await params;
  if (!/^\d+$/.test(id) || id === "0") return fail("客户编号无效", 400);
  const customer = await readCustomer(prisma, BigInt(id), await getCustomerAccessWhere(context));
  if (!customer) {
    const alias = await prisma.customerAlias.findUnique({ where: { formerId: BigInt(id) } });
    if (alias && (await readCustomer(prisma, alias.customerId, await getCustomerAccessWhere(context)))) {
      return success({ canonicalId: alias.customerId.toString() });
    }
    return fail("客户不存在", 404);
  }
  const [meta, states] = await Promise.all([
    readCustomerMeta(prisma, customer.id, customer.ownerId || customer.userId),
    contactStates([customer]),
  ]);
  return success({ ...serializeCustomer(customer), ...meta, contactDates: states.get(customer.id) });
}

async function handlePUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const context = await getTeamFromRequest(request);
  if (!context) return unauthorized();
  const { id } = await params;
  if (!/^\d+$/.test(id) || id === "0") return fail("客户编号无效", 400);
  const customerId = BigInt(id);
  const customer = await readCustomer(prisma, customerId, await getCustomerAccessWhere(context));
  if (!customer) return fail("客户不存在", 404);

  try {
    const parsed = UpdateSchema.safeParse(await request.json());
    if (!parsed.success) return fail(parsed.error.issues[0].message);
    const data = parsed.data;
    if ((data.ownerId !== undefined || data.collaboratorIds !== undefined) && !context.isCompanyManager) {
      return forbidden("只有主账号或管理员可以调整客户归属");
    }

    const requestedOwnerId = parseOptionalBigInt(data.ownerId);
    const ownerId = requestedOwnerId || customer.ownerId || customer.userId;
    const changeOwner = requestedOwnerId && requestedOwnerId !== (customer.ownerId ?? customer.userId);
    if (changeOwner) {
      const owner = await prisma.user.findFirst({
        where: { id: requestedOwnerId, role: "user", status: 1, deletedAt: null },
        select: { id: true, email: true },
      });
      if (!owner || !canAssignCustomer(owner.email)) return fail("该账号不可接收新分配", 400);
    }

    const collaboratorIds = data.collaboratorIds === undefined
      ? null
      : [...new Set(data.collaboratorIds
          .map(parseOptionalBigInt)
          .filter((value): value is bigint => value !== null && value !== ownerId)
          .map(String))].map(BigInt);
    const validCollaborators = collaboratorIds?.length
      ? await prisma.user.findMany({
          where: { id: { in: collaboratorIds }, role: "user", status: 1, deletedAt: null },
          select: { id: true },
        })
      : [];
    if (collaboratorIds && validCollaborators.length !== collaboratorIds.length) {
      return fail("包含无效协作人", 400);
    }

    const updateData: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(data)) {
      if (key === "expectedOwnerId" || key === "ownerId" || key === "collaboratorIds" || value === undefined) continue;
      updateData[key] = key === "nextFollowupAt" && value ? new Date(value as string) : value;
    }
    if (changeOwner) updateData.ownerId = requestedOwnerId;

    const updated = await prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<{owner:bigint}[]>`SELECT COALESCE(owner_id,user_id) owner FROM customers WHERE id=${customerId} FOR UPDATE`;
      if (requestedOwnerId && locked && String(locked.owner) !== (data.expectedOwnerId ?? String(customer.ownerId ?? customer.userId))) throw Error("stale_owner");
      const access = await getCustomerAccessWhere(context, tx);
      if (!(await tx.customer.count({ where: mergeCustomerWhere({ id: customerId }, access) }))) return null;
      if (changeOwner) {
        const active = await tx.user.findFirst({where:{id:requestedOwnerId!,role:"user",status:1,deletedAt:null},select:{email:true}});
        if (!active || !canAssignCustomer(active.email)) throw Error("stale_owner");
        await tx.dossierHandoff.updateMany({where:{customerId,supersededAt:null},data:{supersededAt:new Date()}});
      }
      const saved = await tx.customer.update({ where: { id: customerId }, data: updateData });

      if (["contactName", "email", "phone", "whatsapp"].some((key) => Object.hasOwn(data, key))) {
        const primary = await tx.customerContact.findFirst({
          where: { customerId, isPrimary: 1, deletedAt: null },
          orderBy: { updatedAt: "desc" },
        });
        const contactData = {
          name: saved.contactName || saved.email || saved.phone || "主联系人",
          email: saved.email,
          phone: saved.phone,
          whatsapp: saved.whatsapp,
        };
        if (primary) await tx.customerContact.update({ where: { id: primary.id }, data: contactData });
        else if (saved.contactName || saved.email || saved.phone || saved.whatsapp) {
          await tx.customerContact.create({ data: { ...contactData, customerId, userId: ownerId, isPrimary: 1 } });
        }
      }

      if (collaboratorIds) {
        await tx.customerCollaborator.deleteMany({ where: { customerId } });
        if (validCollaborators.length) {
          await tx.customerCollaborator.createMany({
            data: validCollaborators.map((item) => ({ customerId, userId: item.id, createdBy: context.userId })),
            skipDuplicates: true,
          });
        }
      }

      await createCustomerActivity(tx, {
        userId: context.userId,
        customerId,
        activityType: "customer",
        title: data.ownerId !== undefined || data.collaboratorIds !== undefined ? "更新客户归属与协作人" : "更新客户资料",
      });
      return saved;
    });
    if (!updated) return fail("客户不存在", 404);
    return success({
      ...serializeCustomer(updated),
      ...(await readCustomerMeta(prisma, updated.id, updated.ownerId || updated.userId)),
    });
  } catch (error) {
    if (error instanceof Error && error.message==="stale_owner") return fail("客户归属或人员状态已变化，请刷新核对",409);
    console.error("Update customer error:", errorCategory(error));
    return fail("更新失败", 500);
  }
}

async function handleDELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const context = await getTeamFromRequest(request);
  if (!context) return unauthorized();
  const { id } = await params;
  if (!/^\d+$/.test(id) || id === "0") return fail("客户编号无效", 400);
  const result = await prisma.customer.updateMany({
    where: { id: BigInt(id), deletedAt: null, ...(context.isCompanyManager ? {} : ownedCustomerWhere(context.userId)) },
    data: { deletedAt: new Date() },
  });
  return result.count ? success(null, "删除成功") : fail("客户不存在或无权删除", 404);
}

export const PUT = auditWecomWrite(handlePUT);
export const DELETE = auditWecomWrite(handleDELETE);
