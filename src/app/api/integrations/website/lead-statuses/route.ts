import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { websiteLeadFeed } from "@/lib/website-leads";
import { authorizeWebsite, websiteFailure, websiteReply } from "@/lib/website-lead-http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: NextRequest) {
  try {
    const feed = await websiteLeadFeed(prisma, authorizeWebsite(request), request.nextUrl.searchParams);
    return websiteReply({ ...feed, items: feed.items.map(item => ({ websiteLeadId: item.websiteLeadId,
      crmLeadId: item.crmLeadId, siteKey: item.siteKey, ...item.qualification,
      reason: item.qualification.outcome === "qualified" ? "project-fit-confirmed" : item.qualification.outcome === "disqualified" ? "other" : "needs-review",
      reviewReason: item.qualification.reviewedAt ? item.qualification.reason : null,
      updatedAt: item.updatedAt, deletedAt: item.deletedAt })) });
  } catch (error) { return websiteFailure(error); }
}
