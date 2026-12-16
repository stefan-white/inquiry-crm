import { auditWecomWrite } from "@/lib/wecom-operation";
import { NextRequest } from "next/server";
import { getUserFromRequest } from "@/lib/api-utils";
import { prisma } from "@/lib/prisma";
import { WebsiteLeadError } from "@/lib/website-lead-ingest";
import { websiteId, WebsiteQualificationSchema } from "@/lib/website-leads";
import { WebsiteCustomerInput } from "@/lib/website-customer-input";
import { convertWebsiteCustomer, readWebsiteCustomerConversion } from "@/lib/website-customer-conversion";
import { authorizeWebsiteHumanOrigin, websiteFailure, websiteJson, websiteReply } from "@/lib/website-lead-http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
async function identity(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const user = await getUserFromRequest(request);
  if (!user || !websiteId.safeParse(user.userId).success) throw new WebsiteLeadError("human_authentication_required", 401);
  const { id } = await context.params;
  if (!websiteId.safeParse(id).success) throw new WebsiteLeadError("invalid_id", 400);
  return { leadId: BigInt(id), who: BigInt(user.userId) };
}
export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const { leadId, who } = await identity(request, context);
    const p = request.nextUrl.searchParams;
    if ([...p.keys()].some(k => !["operationKey", "search"].includes(k)) || ["operationKey", "search"].some(k => p.getAll(k).length > 1))
      throw new WebsiteLeadError("invalid_parameters", 400);
    const key = p.get("operationKey") ?? undefined, search = p.get("search")?.trim() ?? undefined;
    if (key !== undefined && !WebsiteQualificationSchema.shape.operationKey.safeParse(key).success || search !== undefined && (search.length < 2 || search.length > 128))
      throw new WebsiteLeadError("invalid_parameters", 400);
    return websiteReply(await readWebsiteCustomerConversion(prisma, leadId, who, key, search));
  } catch (error) { return websiteFailure(error); }
}
async function handlePOST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const { leadId, who } = await identity(request, context);
    authorizeWebsiteHumanOrigin(request);
    const parsed = WebsiteCustomerInput.safeParse(await websiteJson(request));
    if (!parsed.success) throw new WebsiteLeadError("invalid_payload", 400);
    return websiteReply(await convertWebsiteCustomer(prisma, leadId, who, parsed.data));
  } catch (error) { return websiteFailure(error); }
}

export const POST = auditWecomWrite(handlePOST);
