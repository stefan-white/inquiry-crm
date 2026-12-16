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
import { changeFirstContact } from "@/lib/customer-mail/first-contact";
import { authorizeWebsiteHumanOrigin } from "@/lib/website-lead-http";

const id = z
  .string()
  .regex(/^[1-9]\d{0,19}$/)
  .refine((value) => value.length < 20 || value <= "18446744073709551615");
const note = z.string().trim().min(1).max(500);
const timestamp = z.iso.datetime({ offset: true });
const input = z.discriminatedUnion("action", [
  z.object({ action: z.literal("assign"), id, salesId: id, brief: note }).strict(),
  z.object({ action: z.literal("accept"), id }).strict(),
  z.object({ action: z.literal("complete"), id, note, contactedAt: timestamp,
    method: z.enum(["邮件", "电话", "WhatsApp", "微信", "面谈", "其他"]),
    nextAt: timestamp, nextStep: note }).strict(),
  z.object({ action: z.literal("follow"), id, note }).strict(),
  z.object({ action: z.literal("link_supplement"), id, archiveId: id, evidence: note }).strict(),
  z.object({ action: z.literal("customer_deadline"), id, at: timestamp, evidence: note, previous: id.nullable() }).strict(),
]);
async function handlePOST(request: NextRequest) {
  try {
    authorizeWebsiteHumanOrigin(request);
  } catch {
    return forbidden();
  }
  if (!request.headers.get("content-type")?.startsWith("application/json"))
    return fail("需要 JSON 请求", 415);
  const actor = await getUserFromRequest(request);
  if (!actor) return unauthorized();
  const command = input.safeParse(await request.json().catch(() => null));
  if (!command.success) return fail("请核对首联任务、业务员或联系记录");
  const result = await changeFirstContact(
    BigInt(actor.userId),
    BigInt(command.data.id),
    command.data,
  );
  if (result === "forbidden") return forbidden();
  if (result === "missing") return fail("首联任务不可用", 404);
  if (result === "conflict") return fail("此任务已处理，请刷新清单", 409);
  if (result === "supplementConflict") return fail("原件已有独立任务、已关联其他采购，或当前采购依据不足。请刷新后核对。", 409);
  if (result === "mapped") return fail("已接续到采购事项，请从工作台继续办理", 409);
  if (result === "ineligible") return fail("请选择在岗业务员", 400);
  if (result === "invalidTime") return fail("首联时间须在收到询盘之后且不能晚于现在，预约须晚于实际首联");
  if (result === "invalidDeadline") return fail("请核对客户明确给出的截止日期与时区");
  return success();
}

export const POST = auditWecomWrite(handlePOST);
