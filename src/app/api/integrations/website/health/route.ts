import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { authorizeWebsite, websiteFailure, websiteReply } from "@/lib/website-lead-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const ownerId = authorizeWebsite(request);
    const owner = await prisma.user.findFirst({
      where: {
        id: ownerId,
        role: "user",
        status: 1,
        deletedAt: null,
      },
      select: { id: true },
    });
    return websiteReply(owner ? { ok: true, ownerId: owner.id.toString(), capabilities: ["expected-owner-v1"] }
      : { ok: false }, owner ? 200 : 503);
  } catch (error) {
    return websiteFailure(error);
  }
}
