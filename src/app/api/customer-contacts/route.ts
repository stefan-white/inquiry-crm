import { auditWecomWrite } from "@/lib/wecom-operation";
import { errorCategory } from "@/lib/safe-log";
import { NextRequest } from "next/server";
import { ContactSchema } from "@/lib/customers/contact-input";
import { primaryMirror } from "@/lib/primary-contact";
import { createCustomerActivity } from "@/lib/customers/timeline";
import { serializeContact } from "@/lib/customers/service";
import {
  fail,
  getPagination,
  getTeamFromRequest,
  success,
  unauthorized,
} from "@/lib/api-utils";
import { prisma } from "@/lib/prisma";
import {
  mergeCustomerWhere,
  getCustomerAccessWhere,
  type TeamUserContext,
} from "@/lib/team-permissions";

async function getCustomer(customerId: bigint, ctx: TeamUserContext) {
  const accessWhere = await getCustomerAccessWhere(ctx);
  return prisma.customer.findFirst({
    where: mergeCustomerWhere({ id: customerId }, accessWhere),
    select: {
      id: true,
      userId: true,
      ownerId: true,
      customerName: true,
    },
  });
}

export async function GET(request: NextRequest) {
  const ctx = await getTeamFromRequest(request);
  if (!ctx) return unauthorized();

  const customerIdParam = request.nextUrl.searchParams.get("customerId");
  if (!customerIdParam) return fail("缺少客户 ID");

  const customerId = BigInt(customerIdParam);
  const customer = await getCustomer(customerId, ctx);
  if (!customer) return fail("客户不存在", 404);

  const { page, pageSize, skip } = getPagination(request);
  const where = {
    customerId,
    deletedAt: null,
  };

  const [list, total] = await Promise.all([
    prisma.customerContact.findMany({
      where,
      skip,
      take: pageSize,
      orderBy: [{ isPrimary: "desc" }, { updatedAt: "desc" }],
    }),
    prisma.customerContact.count({ where }),
  ]);

  return success({
    list: list.map(serializeContact),
    total,
    page,
    pageSize,
  });
}

async function handlePOST(request: NextRequest) {
  const ctx = await getTeamFromRequest(request);
  if (!ctx) return unauthorized();

  try {
    const body = await request.json();
    const parsed = ContactSchema.safeParse(body);
    if (!parsed.success) return fail(parsed.error.issues[0].message);

    const userId = ctx.userId;
    const customerId = BigInt(parsed.data.customerId);
    const customer = await getCustomer(customerId, ctx);
    if (!customer) return fail("客户不存在", 404);

    const contact = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM customers WHERE id=${customerId} FOR UPDATE`;
      if (!await tx.customer.count({where:{id:customerId, AND:[await getCustomerAccessWhere(ctx,tx)]}})) return null;
      if (parsed.data.isPrimary) {
        await tx.customerContact.updateMany({
          where: { customerId, deletedAt: null },
          data: { isPrimary: 0 },
        });
      }

      const saved = await tx.customerContact.create({
        data: {
          userId,
          customerId,
          name: parsed.data.name,
          email: parsed.data.email || null,
          phone: parsed.data.phone || null,
          whatsapp: parsed.data.whatsapp || null,
          position: parsed.data.position || null,
          department: parsed.data.department || null,
          decisionRole: parsed.data.decisionRole || null,
          workStatus: parsed.data.workStatus || null,
          isPrimary: parsed.data.isPrimary ? 1 : 0,
        },
      });

      if (parsed.data.isPrimary) {
        await tx.customer.update({
          where: { id: customerId },
          data: primaryMirror(saved),
        });
      }

      await createCustomerActivity(tx, {
        userId,
        customerId,
        contactId: saved.id,
        activityType: "contact",
        title: `新增联系人：${saved.name}`,
        relatedType: "contact",
        relatedId: saved.id,
      });

      return saved;
    });

    return contact ? success(serializeContact(contact)) : fail("客户不存在",404);
  } catch (error) {
    console.error("Create customer contact error:", errorCategory(error));
    return fail("创建联系人失败", 500);
  }
}

export const POST = auditWecomWrite(handlePOST);
