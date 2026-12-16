import { auditWecomWrite } from "@/lib/wecom-operation";
import { NextRequest } from "next/server";
import { z } from "zod";
import {
  fail,
  forbidden,
  getUserFromRequest,
  success,
  unauthorized,
} from "@/lib/api-utils";
import { getTeamUserContext } from "@/lib/team-permissions";
import {
  readFollowupWork,
  queueNames,
} from "@/lib/customer-mail/followup-work";
import { reviewItem } from "@/lib/customer-mail/deep-review";

const input = z.object({
  channel: z.enum(["direct", "platform"]).optional(),
  id: z.string().min(1).max(1000),
  queue: z.enum(
    Object.keys(queueNames) as [
      keyof typeof queueNames,
      ...(keyof typeof queueNames)[],
    ],
  ),
  q: z.string().max(100),
  period: z.string().max(4).optional(),
  status: z.string().max(50).optional(),
  handler: z.string().max(255),
  page: z.number().int().min(1).max(100000),
  refresh: z.boolean(),
});
async function handlePOST(request: NextRequest) {
  const origin = request.headers.get("origin");
  if (origin && origin !== request.nextUrl.origin && origin !== request.nextUrl.protocol + "//" + request.headers.get("host")) return forbidden();
  if (!request.headers.get("content-type")?.startsWith("application/json"))
    return fail("需要 JSON 请求", 415);
  const user = await getUserFromRequest(request);
  if (!user) return unauthorized();
  const context = await getTeamUserContext(user);
  if (!context?.isCompanyManager) return forbidden();
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail("审查对象无效");
  const { id, queue, q, handler, page, refresh } = parsed.data;
  const data = await readFollowupWork(context, {
    channel: parsed.data.channel,
    queue,
    q,
    handler,
    page: String(page),
    period: parsed.data.period, status: parsed.data.status,
  });
  const item = data.items.find((t) => t.id === id);
  if (!item) return fail("清单已更新，请刷新后重新选择", 404);
  try {
    return success(await reviewItem(item, context.userId, refresh));
  } catch (e) {
    const message = e instanceof Error ? e.message : "";
    return fail(
      /^(OpenAI 请求失败|当前环境未配置|指定模型未完成)/.test(message)
        ? message
        : "未能完成审查，请稍后重试",
      502,
    );
  }
}

export const POST = auditWecomWrite(handlePOST);
