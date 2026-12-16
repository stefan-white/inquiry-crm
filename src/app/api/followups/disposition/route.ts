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
import { readFollowupWork } from "@/lib/customer-mail/followup-work";
import { dispositionLabels } from "@/lib/customer-mail/disposition-options";
import { recordDisposition } from "@/lib/customer-mail/dispositions";

const input = z.object({
  channel: z.enum(["direct", "platform"]).optional(),
  id: z.string().min(1).max(1000),
  action: z.enum(
    Object.keys(dispositionLabels) as [
      keyof typeof dispositionLabels,
      ...(keyof typeof dispositionLabels)[],
    ],
  ),
  note: z.string().trim().max(500),
  revision: z.number().int().nonnegative(),
  queue: z.string().max(24),
  q: z.string().max(100),
  period: z.string().max(4).optional(),
  status: z.string().max(50).optional(),
  handler: z.string().max(255),
  page: z.number().int().min(1).max(100000),
});

async function handlePOST(request: NextRequest) {
  const origin = request.headers.get("origin");
  if (
    origin &&
    origin !== request.nextUrl.origin &&
    origin !== request.nextUrl.protocol + "//" + request.headers.get("host")
  )
    return forbidden();
  if (!request.headers.get("content-type")?.startsWith("application/json"))
    return fail("需要 JSON 请求", 415);
  const user = await getUserFromRequest(request);
  if (!user) return unauthorized();
  const context = await getTeamUserContext(user);
  if (!context?.isCompanyManager) return forbidden();
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail("处理记录无效");
  const { id, action, note, revision, queue, q, handler, page } = parsed.data;
  const data = await readFollowupWork(context, {
    channel: parsed.data.channel,
    queue,
    q,
    handler,
    page: String(page),
    period: parsed.data.period, status: parsed.data.status,
  });
  const item = data.items.find((i) => i.id === id && i.transfers !== undefined);
  if (!item) return fail("清单已更新，请刷新后重新选择", 409);
  try {
    await recordDisposition(context.userId, item, action, note, revision);
    return success();
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/^(处理记录已更新|已找到转发原件)/.test(message))
      return fail(message, 409);
    if (message.startsWith("请核对询盘")) return fail(message);
    return fail("保存失败，请稍后重试", 500);
  }
}

export const POST = auditWecomWrite(handlePOST);
