import { auditWecomWrite } from "@/lib/wecom-operation";
import { errorCategory } from "@/lib/safe-log";
import { clearPrimaryMirror, primaryMirror } from "@/lib/primary-contact";
import { NextRequest } from "next/server";
import { UpdateContactSchema } from "@/lib/customers/contact-input";
import { createCustomerActivity } from "@/lib/customers/timeline";
import { serializeContact } from "@/lib/customers/service";
import { fail, getTeamFromRequest, success, unauthorized } from "@/lib/api-utils";
import { prisma } from "@/lib/prisma";
import {
  mergeCustomerWhere,
  getCustomerAccessWhere,
  type TeamUserContext,
} from "@/lib/team-permissions";

async function getContact(id: string, ctx: TeamUserContext) {
  const contact = await prisma.customerContact.findFirst({
    where: {
      id: BigInt(id),
      deletedAt: null,
    },
  });
  if (!contact) return null;

  const accessWhere = await getCustomerAccessWhere(ctx);
  const customer = await prisma.customer.findFirst({
    where: mergeCustomerWhere({ id: contact.customerId }, accessWhere),
    select: { id: true },
  });

  return customer ? contact : null;
}

async function handlePUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx = await getTeamFromRequest(request);
  if (!ctx) return unauthorized();

  const userId = ctx.userId;
  const { id } = await params;
  const contact = await getContact(id, ctx);
  if (!contact) return fail("联系人不存在", 404);

  try {
    const body = await request.json();
    const parsed = UpdateContactSchema.safeParse(body);
    if (!parsed.success) return fail(parsed.error.issues[0].message);

    const updated = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM customers WHERE id=${contact.customerId} FOR UPDATE`;
      if (!await tx.customer.count({where:{id:contact.customerId, AND:[await getCustomerAccessWhere(ctx,tx)]}})) return null;
      const previous = await tx.customerContact.findFirst({where:{id:contact.id,deletedAt:null}});
      if (!previous) return null;
      if (parsed.data.isPrimary) {
        await tx.customerContact.updateMany({
          where: {
            customerId: contact.customerId,
            id: { not: contact.id },
            deletedAt: null,
          },
          data: { isPrimary: 0 },
        });
      }

      const saved = await tx.customerContact.update({
        where: { id: contact.id },
        data: {
          ...parsed.data,
          isPrimary:
            parsed.data.isPrimary === undefined
              ? undefined
              : parsed.data.isPrimary
                ? 1
                : 0,
        },
      });

      if (previous.isPrimary && !saved.isPrimary) await clearPrimaryMirror(tx,previous);
      if (saved.isPrimary === 1) {
        await tx.customer.update({
          where: { id: saved.customerId },
          data: primaryMirror(saved),
        });
      }

      await createCustomerActivity(tx, {
        userId,
        customerId: saved.customerId,
        contactId: saved.id,
        activityType: "contact",
        title: `更新联系人：${saved.name}`,
        relatedType: "contact",
        relatedId: saved.id,
      });

      return saved;
    });

    return updated ? success(serializeContact(updated)) : fail("联系人不存在",404);
  } catch (error) {
    console.error("Update customer contact error:", errorCategory(error));
    return fail("更新联系人失败", 500);
  }
}

async function handleDELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx = await getTeamFromRequest(request);
  if (!ctx) return unauthorized();

  const userId = ctx.userId;
  const { id } = await params;
  const contact = await getContact(id, ctx);
  if (!contact) return fail("联系人不存在", 404);

  const removed = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM customers WHERE id=${contact.customerId} FOR UPDATE`;
      if (!await tx.customer.count({where:{id:contact.customerId, AND:[await getCustomerAccessWhere(ctx,tx)]}})) return null;
      const previous = await tx.customerContact.findFirst({where:{id:contact.id,deletedAt:null}});
      if (!previous) return null;
    if (previous.isPrimary) await clearPrimaryMirror(tx,previous);
    await tx.customerContact.update({
      where: { id: contact.id },
      data: { deletedAt: new Date(), isPrimary: 0 },
    });
    await createCustomerActivity(tx, {
      userId,
      customerId: contact.customerId,
      contactId: contact.id,
      activityType: "contact",
      title: `删除联系人：${contact.name}`,
      relatedType: "contact",
      relatedId: contact.id,
    });
    return true;
  });

  return removed ? success(null, "删除成功") : fail("联系人不存在",404);
}

export const PUT = auditWecomWrite(handlePUT);
export const DELETE = auditWecomWrite(handleDELETE);
