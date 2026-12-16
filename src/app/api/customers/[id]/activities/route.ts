import { auditWecomWrite } from "@/lib/wecom-operation";
import { errorCategory } from "@/lib/safe-log";
import { matchedSalesMail } from "@/lib/customers/sales-mail";
import { NextRequest } from "next/server";
import { z } from "zod";
import { activityOriginals, createCustomerActivity, serializeCustomerActivity } from "@/lib/customers/timeline";
import {
  fail,
  getPagination,
  getUserFromRequest,
  getTeamFromRequest,
  success,
  unauthorized,
} from "@/lib/api-utils";
import { prisma } from "@/lib/prisma";
import { readCustomer } from "@/lib/customers/service";
import {
  getCustomerAccessWhere,
  mergeCustomerWhere,
  getTeamUserContext,
} from "@/lib/team-permissions";

const ActivitySchema = z.object({
  title: z.string().min(1).max(255),
  content: z.string().optional().nullable(),
  activityType: z.string().max(32).optional(),
  occurredAt: z.string().optional(),
});

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getUserFromRequest(request);
  if (!user) return unauthorized();
  const { id } = await params;
  if (!/^[1-9]\d{0,18}$/.test(id)) return fail("客户编号无效", 400);
  const { page, pageSize, skip } = getPagination(request);
  const channel = request.nextUrl.searchParams.get("channel");
  return prisma.$transaction(async tx => {
    // Read customer access, team role, mailbox bindings and the page of evidence from one snapshot.
    const ctx = await getTeamUserContext(user, tx);
    if (!ctx) return unauthorized();
    const customer = await tx.customer.findFirst({
      where: mergeCustomerWhere({ id: BigInt(id) }, await getCustomerAccessWhere(ctx, tx)),
      select: { id: true },
    });
    if (!customer) return fail("客户不存在", 404);
    if (channel === "matched") {
      const matched = await matchedSalesMail(tx, customer.id, ctx.userId, ctx.isCompanyManager, skip, pageSize);
      return success({ ...matched, page, pageSize });
    }
    const where = {
      customerId: customer.id,
      ...((channel === "mail" || channel === "archive") && { mailKey: { not: null } }),
      ...(channel === "archive" && { relatedType: "mail_archive" }),
    };
    const list = await tx.customerActivity.findMany({
      where, skip, take: pageSize, orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
    });
    const total = await tx.customerActivity.count({ where });
    const originals = await activityOriginals(ctx.userId, list, tx);
    return success({
      list: list.map(row => ({ ...serializeCustomerActivity(row), originalHref: originals.get(row.id) ?? null })),
      total, page, pageSize,
    });
  }, { isolationLevel: "RepeatableRead" });
}

async function handlePOST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx = await getTeamFromRequest(request);
  if (!ctx) return unauthorized();

  const userId = ctx.userId;
  const { id } = await params;
  if (!/^[1-9]\d{0,18}$/.test(id)) return fail("客户编号无效", 400);
  const customer = await readCustomer(prisma, BigInt(id), await getCustomerAccessWhere(ctx));
  if (!customer) return fail("客户不存在", 404);

  try {
    const body = await request.json();
    const parsed = ActivitySchema.safeParse(body);
    if (!parsed.success) return fail(parsed.error.issues[0].message);

    const activity = await createCustomerActivity(prisma, {
      userId,
      customerId: customer.id,
      activityType: parsed.data.activityType || "note",
      title: parsed.data.title,
      content: parsed.data.content || null,
      occurredAt: parsed.data.occurredAt
        ? new Date(parsed.data.occurredAt)
        : new Date(),
    });

    return success(serializeCustomerActivity(activity));
  } catch (error) {
    console.error("Create customer activity error:", errorCategory(error));
    return fail("创建客户动态失败", 500);
  }
}

export const POST = auditWecomWrite(handlePOST);
