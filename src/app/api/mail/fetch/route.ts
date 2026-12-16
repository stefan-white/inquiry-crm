import { auditWecomWrite } from "@/lib/wecom-operation";
import { errorCategory } from "@/lib/safe-log";
import { after, NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  success,
  fail,
  unauthorized,
  getUserFromRequest,
} from "@/lib/api-utils";
import { z } from "zod";
import { createMailSyncJob, listMailSyncJobs, startMailSyncJob } from "@/lib/imap/sync";

export const maxDuration = 300;

const FetchSchema = z.object({
  accountId: z.string().min(1),
  fullSync: z.boolean().optional(),
});

export async function GET(request: NextRequest) {
  const user = await getUserFromRequest(request);
  if (!user) return unauthorized();

  try {
    const accountId = request.nextUrl.searchParams.get("accountId");
    const limit = Number.parseInt(
      request.nextUrl.searchParams.get("limit") || "10",
      10
    );

    const jobs = await listMailSyncJobs({
      userId: BigInt(user.userId),
      accountId: accountId ? BigInt(accountId) : undefined,
      limit: Number.isNaN(limit) ? 10 : limit,
    });

    return success(jobs);
  } catch (error) {
    console.error("List mail sync jobs error:", errorCategory(error));
    return fail("获取同步任务失败", 500);
  }
}

async function handlePOST(request: NextRequest) {
  const user = await getUserFromRequest(request);
  if (!user) return unauthorized();

  try {
    const body = await request.json();
    const parsed = FetchSchema.safeParse(body);
    if (!parsed.success) {
      return fail(parsed.error.issues[0].message);
    }

    const account = await prisma.mailAccount.findFirst({
      where: {
        id: BigInt(parsed.data.accountId),
        userId: BigInt(user.userId),
        deletedAt: null,
      },
      select: {
        id: true,
      },
    });

    if (!account) return fail("邮箱账号不存在", 404);

    const result = await createMailSyncJob({
      userId: BigInt(user.userId),
      accountId: account.id,
      fullSync: parsed.data.fullSync === true,
    });

    if (!result.reused) {
      after(async () => {
        await startMailSyncJob(BigInt(result.job.id));
      });
    }

    return success(
      result,
      result.reused ? "已有同步任务在进行中" : "同步任务已启动"
    );
  } catch (error) {
    console.error("Create mail sync job error:", errorCategory(error));
    return fail(
      error instanceof Error ? error.message : "创建同步任务失败",
      500
    );
  }
}

export const POST = auditWecomWrite(handlePOST);
