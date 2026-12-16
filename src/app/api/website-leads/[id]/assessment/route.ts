import { auditWecomWrite } from "@/lib/wecom-operation";
import { NextRequest } from "next/server";
import { getUserFromRequest } from "@/lib/api-utils";
import { getTeamUserContext } from "@/lib/team-permissions";
import { prisma } from "@/lib/prisma";
import { websiteId } from "@/lib/website-leads";
import { WebsiteLeadError } from "@/lib/website-lead-ingest";
import { authorizeWebsiteHumanOrigin, websiteFailure, websiteReply } from "@/lib/website-lead-http";
import { assessWebsiteLead } from "@/lib/website-ai";

async function handlePOST(request: NextRequest, context: {params: Promise<{id:string}>}) {
  try {
    authorizeWebsiteHumanOrigin(request);
    const user = await getUserFromRequest(request);
    const actor = user && await getTeamUserContext(user);
    if (!actor || actor.authRole !== "user") throw new WebsiteLeadError("human_authentication_required",401);
    const {id} = await context.params;
    if (!websiteId.safeParse(id).success) throw new WebsiteLeadError("invalid_id",400);
    return websiteReply({ok:true, assessment:await assessWebsiteLead(prisma,BigInt(id),actor.userId)});
  } catch (error) { return websiteFailure(error); }
}

export const POST = auditWecomWrite(handlePOST);
