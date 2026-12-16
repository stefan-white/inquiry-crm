import { auditWecomWrite } from "@/lib/wecom-operation";
import { errorCategory } from "@/lib/safe-log";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { success, fail, unauthorized, getTeamFromRequest } from "@/lib/api-utils";
import {
  mergeCustomerWhere,
  getCustomerAccessWhere,
  type TeamUserContext,
} from "@/lib/team-permissions";
import { z } from "zod";

const UpdateSchema = z.object({
  followupAt: z.string().optional(),
  followupMethod: z.string().optional().nullable(),
  content: z.string().optional().nullable(),
  customerFeedback: z.string().optional().nullable(),
  followupResult: z.string().optional().nullable(),
  nextFollowupAt: z.string().optional().nullable(),
  remark: z.string().optional().nullable(),
});

async function canAccessRecord(id: string, ctx: TeamUserContext) {
  const record = await prisma.followupRecord.findFirst({
    where: { id: BigInt(id), deletedAt: null },
  });
  if (!record) return false;
  const accessWhere = await getCustomerAccessWhere(ctx);
  const customer = await prisma.customer.findFirst({
    where: mergeCustomerWhere({ id: record.customerId }, accessWhere),
    select: { id: true },
  });
  return !!customer;
}

async function handlePUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx = await getTeamFromRequest(request);
  if (!ctx) return unauthorized();

  const { id } = await params;
  if (!(await canAccessRecord(id, ctx))) return fail("跟进记录不存在", 404);

  try {
    const body = await request.json();
    const parsed = UpdateSchema.safeParse(body);
    if (!parsed.success) {
      return fail(parsed.error.issues[0].message);
    }

    const data = parsed.data;
    const updateData: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(data)) {
      if (value !== undefined) {
        if ((key === "followupAt" || key === "nextFollowupAt") && value) {
          updateData[key] = new Date(value);
        } else {
          updateData[key] = value;
        }
      }
    }

    const updated = await prisma.followupRecord.update({
      where: { id: BigInt(id) },
      data: updateData,
    });

    return success({
      ...updated,
      id: updated.id.toString(),
      userId: updated.userId.toString(),
      customerId: updated.customerId.toString(),
    });
  } catch (error) {
    console.error("Update followup error:", errorCategory(error));
    return fail("更新失败", 500);
  }
}

async function handleDELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx = await getTeamFromRequest(request);
  if (!ctx) return unauthorized();

  const { id } = await params;
  if (!(await canAccessRecord(id, ctx))) return fail("跟进记录不存在", 404);

  await prisma.followupRecord.update({
    where: { id: BigInt(id) },
    data: { deletedAt: new Date() },
  });

  return success(null, "删除成功");
}

export const PUT = auditWecomWrite(handlePUT);
export const DELETE = auditWecomWrite(handleDELETE);
