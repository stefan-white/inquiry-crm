import { NextRequest } from "next/server";
import { Prisma } from "@/generated/prisma/client";
import {
  fail,
  getPagination,
  getTeamFromRequest,
  success,
  unauthorized,
} from "@/lib/api-utils";
import { prisma } from "@/lib/prisma";
import { websiteId } from "@/lib/website-leads";
import { getOwnedLeadWhere } from "@/lib/team-permissions";

import { websiteAssessment } from "@/lib/website-ai";

function mergeLeadWhere(
  ...whereList: Array<Prisma.LeadWhereInput | undefined>
): Prisma.LeadWhereInput {
  const items = whereList.filter(Boolean) as Prisma.LeadWhereInput[];
  if (items.length === 0) return {};
  if (items.length === 1) return items[0];
  return { AND: items };
}

export async function GET(request: NextRequest) {
  const context = await getTeamFromRequest(request);
  if (!context) return unauthorized();

  const params = request.nextUrl.searchParams;
  const focusedIds = params.getAll("websiteLeadId");
  if (
    focusedIds.length > 1 ||
    (focusedIds.length === 1 && !websiteId.safeParse(focusedIds[0]).success)
  ) {
    return fail("网站询盘编号无效", 400);
  }

  const { page, pageSize, skip } = getPagination(request);
  const keyword = (params.get("keyword") || "").trim().slice(0, 100);
  const status = (params.get("status") || "").trim();
  const filter: Prisma.LeadWhereInput = {
    sourceType: "website",
    ...(focusedIds[0] ? { id: BigInt(focusedIds[0]) } : {}),
    ...(status ? { status } : {}),
    ...(keyword
      ? {
          OR: [
            ...(websiteId.safeParse(keyword).success ? [{id:BigInt(keyword)}] : []),
            { leadNo: { contains: keyword } },
            { title: { contains: keyword } },
            { companyName: { contains: keyword } },
            { contactName: { contains: keyword } },
            { email: { contains: keyword } },
          ],
        }
      : {}),
  };
  const where = mergeLeadWhere(getOwnedLeadWhere(context), filter);
  const [list, total] = await Promise.all([
    prisma.lead.findMany({
      where,
      skip,
      take: pageSize,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    }),
    prisma.lead.count({ where }),
  ]);

  const receiverIds = [
    ...new Set(list.map((lead) => (lead.receiverId || lead.userId).toString())),
  ].map(BigInt);
  const receivers = receiverIds.length
    ? await prisma.user.findMany({
        where: { id: { in: receiverIds }, deletedAt: null },
        select: { id: true, username: true, nickname: true },
      })
    : [];
  const receiverById = new Map(
    receivers.map((receiver) => [receiver.id.toString(), receiver])
  );

  const pilotSources = await prisma.websiteLeadSource.findMany({
    where:{siteKey:"primary.example.invalid",leadId:{in:list.map(l => l.id)}}, select:{leadId:true,ownerId:true}
  });
  const tasks = context.isCompanyManager && list.length ? await prisma.firstContactTask.findMany({
    where: { sourceUserId: context.userId, websiteLeadId: { in: list.map(lead => lead.id) } },
    select: { websiteLeadId: true, id: true },
  }) : [];
  const taskByLead = new Map(tasks.map(task => [task.websiteLeadId, String(task.id)]));
  const pilotOwners = new Map(pilotSources.map(s => [s.leadId,s.ownerId]));
  return success({
    list: list.map((lead) => {
      const receiver = receiverById.get((lead.receiverId || lead.userId).toString());
      const canAssess = pilotOwners.get(lead.id) === lead.userId && (context.userId === lead.userId || context.userId === lead.receiverId);
      const assessment = canAssess && lead.aiReviewStatus === "completed" ? websiteAssessment.safeParse(lead.aiReviewRaw) : null;
      return {
        taskId: taskByLead.get(lead.id) ?? null,
        canAssess, assessment: assessment?.success ? assessment.data : null,
        aiStatus: canAssess ? lead.aiReviewStatus : null,
        id: lead.id.toString(),
        leadNo: lead.leadNo,
        title: lead.title,
        companyName: lead.companyName,
        contactName: lead.contactName,
        email: lead.email,
        phone: lead.phone,
        country: lead.country,
        interestedProduct: lead.interestedProduct,
        status: lead.status,
        customerId: lead.customerId?.toString() ?? null,
        remark: lead.remark,
        createdAt: lead.createdAt.toISOString(),
        receiver: receiver
          ? {
              id: receiver.id.toString(),
              name: receiver.nickname || receiver.username,
            }
          : null,
      };
    }),
    total,
    page,
    pageSize,
  });
}
