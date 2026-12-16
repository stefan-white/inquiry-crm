import { auditWecomWrite } from "@/lib/wecom-operation";
import { errorCategory } from "@/lib/safe-log";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { success, fail, unauthorized, getUserFromRequest } from "@/lib/api-utils";
import { provisionMailbox } from "@/lib/imap/accounts";

export async function GET(request: NextRequest) {
  const user = await getUserFromRequest(request);
  if (!user) return unauthorized();

  try {
    const accounts = await prisma.mailAccount.findMany({
      where: {
        userId: BigInt(user.userId),
        deletedAt: null,
      },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        email: true,
        imapHost: true,
        imapPort: true,
        imapSecure: true,
        status: true,
        lastSyncAt: true,
        createdAt: true,
      },
    });

    return success(
      accounts.map((a) => ({
        ...a,
        id: a.id.toString(),
        imapSecure: a.imapSecure === 1,
      }))
    );
  } catch (error) {
    console.error("Fetch mail accounts error:", errorCategory(error));
    return fail("获取邮箱列表失败", 500);
  }
}

async function handlePOST(request: NextRequest) {
  const user = await getUserFromRequest(request);
  if (!user) return unauthorized();

  return provisionMailbox(request,BigInt(user.userId));
}

export const POST = auditWecomWrite(handlePOST);
