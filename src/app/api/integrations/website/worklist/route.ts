import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { websiteWorklist } from "@/lib/website-worklist";
import { authorizeWebsite, websiteReply, websiteFailure } from "@/lib/website-lead-http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: NextRequest) {
  try { return websiteReply(await websiteWorklist(prisma, authorizeWebsite(request), request.nextUrl.searchParams)); }
  catch (error) { return websiteFailure(error); }
}
