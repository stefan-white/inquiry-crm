import { auditWecomWrite } from "@/lib/wecom-operation";
import { errorCategory } from "@/lib/safe-log";
import {websiteId} from "@/lib/website-leads";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  success,
  fail,
  unauthorized,
  getTeamFromRequest,
  getPagination,
} from "@/lib/api-utils";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { createCustomerActivity } from "@/lib/customers/timeline";
import {
  mergeCustomerWhere,
  getCustomerAccessWhere,
} from "@/lib/team-permissions";

const CreateSchema = z.object({
  customerId: z.string().min(1),
  followupAt: z.string().min(1),
  followupMethod: z.string().optional(),
  content: z.string().optional(),
  customerFeedback: z.string().optional(),
  followupResult: z.string().optional(),
  nextFollowupAt: z.string().optional(),
  remark: z.string().optional(),
});

export async function GET(request: NextRequest) {
  const ctx = await getTeamFromRequest(request);
  if (!ctx) return unauthorized();

  const { page, pageSize, skip } = getPagination(request);
  const sp = request.nextUrl.searchParams;
  const customerId = sp.get("customerId");
  if(sp.has("customerId") && (sp.getAll("customerId").length!==1 || !websiteId.safeParse(customerId).success))return fail("客户编号无效",400);
  const keyword = sp.get("keyword");
  const followupMethod = sp.get("followupMethod");

  const where: Prisma.FollowupRecordWhereInput = { deletedAt: null };

  if (customerId) {
    const accessWhere = await getCustomerAccessWhere(ctx);
    const customer = await prisma.customer.findFirst({
      where: mergeCustomerWhere({ id: BigInt(customerId) }, accessWhere),
      select: { id: true },
    });
    if (!customer) return fail("客户不存在", 404);
    where.customerId = customer.id;
  } else if (!ctx.isCompanyManager) {
    const accessWhere = await getCustomerAccessWhere(ctx);
    const customers = await prisma.customer.findMany({
      where: accessWhere,
      select: { id: true },
    });
    where.customerId = {
      in: customers.length > 0 ? customers.map((customer) => customer.id) : [BigInt(0)],
    };
  }
  if (keyword) where.content = { contains: keyword };
  if (followupMethod) where.followupMethod = followupMethod;

  const [records, total] = await Promise.all([
    prisma.followupRecord.findMany({
      where,
      skip,
      take: pageSize,
      orderBy: { followupAt: "desc" },
    }),
    prisma.followupRecord.count({ where }),
  ]);

  const customerIds = [...new Set(records.map((r) => r.customerId))];
  const customers =
    customerIds.length > 0
      ? await prisma.customer.findMany({
          where: { id: { in: customerIds }, deletedAt: null },
          select: { id: true, customerName: true },
        })
      : [];
  const customerMap = new Map(
    customers.map((c) => [c.id.toString(), c.customerName])
  );

  return success({
    list: records.map((r) => ({
      ...r,
      id: r.id.toString(),
      userId: r.userId.toString(),
      customerId: r.customerId.toString(),
      customerName: customerMap.get(r.customerId.toString()) || "未知客户",
    })),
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
    const parsed = CreateSchema.safeParse(body);
    if (!parsed.success) {
      return fail(parsed.error.issues[0].message);
    }

    const data = parsed.data;
    const userId = ctx.userId;
    const customerId = BigInt(data.customerId);

    const accessWhere = await getCustomerAccessWhere(ctx);
    const customer = await prisma.customer.findFirst({
      where: mergeCustomerWhere({ id: customerId }, accessWhere),
    });
    if (!customer) return fail("客户不存在", 404);

    const followupAt = new Date(data.followupAt);
    const nextFollowupAt = data.nextFollowupAt
      ? new Date(data.nextFollowupAt)
      : undefined;

    const summary = data.content
      ? `跟进：${data.content.slice(0, 160)}`
      : `新增${data.followupMethod || ""}跟进`;
    const customerUpdate: Record<string, unknown> = {
      lastFollowupAt: followupAt,
      lastActivityAt: followupAt,
      activitySummary: summary,
      followupCount: { increment: 1 },
      isOverdue: 0,
    };
    if (nextFollowupAt) {
      customerUpdate.nextFollowupAt = nextFollowupAt;
    }
    if (data.followupResult === "已成交") {
      customerUpdate.status = "成交";
    }

    const record = await prisma.$transaction(async (tx) => {
      const saved = await tx.followupRecord.create({
        data: {
          userId,
          customerId,
          followupAt,
          followupMethod: data.followupMethod,
          content: data.content,
          customerFeedback: data.customerFeedback,
          followupResult: data.followupResult,
          nextFollowupAt,
          remark: data.remark,
        },
      });

      await tx.customer.update({
        where: { id: customerId },
        data: customerUpdate,
      });
      if (data.followupResult !== "已成交" && customer.status === "新客户") {
        await tx.customer.updateMany({
          where: { id: customerId, status: "新客户" },
          data: { status: "跟进中" },
        });
      }

      await tx.customerContact.updateMany({
        where: {
          customerId,
          isPrimary: 1,
          deletedAt: null,
        },
        data: {
          lastFollowupAt: followupAt,
        },
      });

      await createCustomerActivity(tx, {
        userId,
        customerId,
        activityType: "followup",
        title: `客户跟进${data.followupMethod ? ` · ${data.followupMethod}` : ""}`,
        content: [data.content, data.customerFeedback, data.remark]
          .filter(Boolean)
          .join("\n") || null,
        relatedType: "followup",
        relatedId: saved.id,
        occurredAt: followupAt,
      }, { updateCustomerSummary: false });

      return saved;
    });

    return success({ id: record.id.toString() });
  } catch (error) {
    console.error("Create followup error:", errorCategory(error));
    return fail("创建跟进记录失败", 500);
  }
}

export const POST = auditWecomWrite(handlePOST);
