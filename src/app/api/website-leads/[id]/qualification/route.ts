import { auditWecomWrite } from "@/lib/wecom-operation";
import { NextRequest } from "next/server";
import { getUserFromRequest } from "@/lib/api-utils";
import { prisma } from "@/lib/prisma";
import { WebsiteLeadError } from "@/lib/website-lead-ingest";
import { websiteId, WebsiteQualificationSchema, readWebsiteLeadReview, reviewWebsiteLead } from "@/lib/website-leads";
import { authorizeWebsiteHumanOrigin, websiteFailure, websiteJson, websiteReply } from "@/lib/website-lead-http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await getUserFromRequest(request);
    if (!user || !websiteId.safeParse(user.userId).success) throw new WebsiteLeadError("human_authentication_required", 401);
    const { id } = await context.params;
    if (!websiteId.safeParse(id).success) throw new WebsiteLeadError("invalid_id", 400);
    const params = request.nextUrl.searchParams;
    if ([...params.keys()].some(key => key !== "operationKey")) throw new WebsiteLeadError("invalid_parameters", 400);
    if (params.getAll("operationKey").length > 1) throw new WebsiteLeadError("duplicate_parameters", 400);
    const operationKey = params.has("operationKey") ? params.get("operationKey")! : undefined;
    if (operationKey !== undefined && !WebsiteQualificationSchema.shape.operationKey.safeParse(operationKey).success) throw new WebsiteLeadError("invalid_parameters", 400);
    return websiteReply(await readWebsiteLeadReview(prisma, BigInt(id), BigInt(user.userId), operationKey));
  } catch (error) { return websiteFailure(error); }
}
async function handlePOST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    // A website integration token cannot authenticate a human reviewer.
    const user = await getUserFromRequest(request);
    if (!user || !websiteId.safeParse(user.userId).success) throw new WebsiteLeadError("human_authentication_required", 401);
    authorizeWebsiteHumanOrigin(request);
    const { id } = await context.params;
    if (!websiteId.safeParse(id).success) throw new WebsiteLeadError("invalid_id", 400);
    const parsed = WebsiteQualificationSchema.safeParse(await websiteJson(request));
    if (!parsed.success) throw new WebsiteLeadError("invalid_payload", 400);
    return websiteReply(await reviewWebsiteLead(prisma, BigInt(id), BigInt(user.userId), parsed.data));
  } catch (error) { return websiteFailure(error); }
}

export const POST = auditWecomWrite(handlePOST);
