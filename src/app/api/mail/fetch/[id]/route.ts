import { auditWecomWrite } from "@/lib/wecom-operation";
import { errorCategory } from "@/lib/safe-log";
import { after, NextRequest } from "next/server";
import { z } from "zod";
import {
  fail,
  getUserFromRequest,
  success,
  unauthorized,
} from "@/lib/api-utils";
import { deleteMailSyncJob, retryMailSyncJob, startMailSyncJob } from "@/lib/imap/sync";

const RetrySchema = z.object({
  action: z.literal("retry"),
});

export const maxDuration = 300;

async function handlePOST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getUserFromRequest(request);
  if (!user) return unauthorized();

  try {
    const { id } = await context.params;
    const body = await request.json();
    const parsed = RetrySchema.safeParse(body);
    if (!parsed.success) {
      return fail("无效操作");
    }

    const result = await retryMailSyncJob({
      userId: BigInt(user.userId),
      jobId: BigInt(id),
    });

    if (!result.reused) after(() => startMailSyncJob(BigInt(result.job.id)));
    return success(result, result.reused ? "已有同步任务在进行中" : "同步任务已重新启动");
  } catch (error) {
    console.error("Retry mail sync job error:", errorCategory(error));
    return fail(error instanceof Error ? error.message : "重试同步任务失败", 400);
  }
}

async function handleDELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getUserFromRequest(request);
  if (!user) return unauthorized();

  try {
    const { id } = await context.params;

    await deleteMailSyncJob({
      userId: BigInt(user.userId),
      jobId: BigInt(id),
    });

    return success(null, "同步任务已删除");
  } catch (error) {
    console.error("Delete mail sync job error:", errorCategory(error));
    return fail(error instanceof Error ? error.message : "删除同步任务失败", 400);
  }
}

export const POST = auditWecomWrite(handlePOST);
export const DELETE = auditWecomWrite(handleDELETE);
