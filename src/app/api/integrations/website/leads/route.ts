import { after, NextRequest } from "next/server";
import { errorCategory } from "@/lib/safe-log";
import { prisma } from "@/lib/prisma";
import { WebsiteLeadSchema, WebsiteLeadError } from "@/lib/website-lead-ingest";
import { ingestWebsiteLead, websiteLeadFeed } from "@/lib/website-leads";
import { authorizeWebsite, websiteFailure, websiteJson, websiteReply } from "@/lib/website-lead-http";
import { assessWebsiteLead } from "@/lib/website-ai";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: NextRequest) {
  try {
    const ownerId = authorizeWebsite(request);
    const parsed = WebsiteLeadSchema.safeParse(await websiteJson(request));
    if (!parsed.success) throw new WebsiteLeadError("invalid_payload", 400);
    const result = await ingestWebsiteLead(prisma, ownerId, parsed.data);
    if (result.created && "contract" in parsed.data && parsed.data.contract === "example-site/1") {
      after(async () => {
        try { await assessWebsiteLead(prisma, BigInt(result.id), ownerId); }
        catch (error) { console.warn("Website AI review", errorCategory(error)); }
      });
    }
    return websiteReply(result, result.created ? 201 : 200);
  } catch (error) { return websiteFailure(error); }
}
export async function GET(request: NextRequest) {
  try { return websiteReply(await websiteLeadFeed(prisma, authorizeWebsite(request), request.nextUrl.searchParams)); }
  catch (error) { return websiteFailure(error); }
}
