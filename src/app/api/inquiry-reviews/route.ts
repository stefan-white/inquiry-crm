import { auditWecomWrite } from "@/lib/wecom-operation";
import { NextRequest } from "next/server";
import { z } from "zod";
import { fail, forbidden, getUserFromRequest, success, unauthorized } from "@/lib/api-utils";
import { getTeamUserContext } from "@/lib/team-permissions";
import { operationsAccess } from "@/lib/customer-mail/query";
import { InquiryReviewConflict, readInquiryReviews, recordMailReview } from "@/lib/customer-mail/reviewed-inquiries";

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const input = z.object({
  mkey: hash,
  seal: hash,
  action: z.enum(["include", "exclude"]),
  note: z.string().trim().max(240),
});

// Operations confirms or rejects an AI verdict. The manual rule then wins permanently.
async function handlePOST(request: NextRequest) {
  const origin = request.headers.get("origin");
  if (origin && origin !== request.nextUrl.origin && origin !== request.nextUrl.protocol + "//" + request.headers.get("host"))
    return forbidden();
  if (!request.headers.get("content-type")?.startsWith("application/json")) return fail("需要 JSON 请求", 415);
  const user = await getUserFromRequest(request);
  if (!user) return unauthorized();
  const context = await getTeamUserContext(user);
  if (!context || !(await operationsAccess(context))) return forbidden();
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail("核对记录无效");
  const { mkey, seal, action } = parsed.data;
  const reviews = await readInquiryReviews(context.userId);
  const decision = reviews.ai.get(seal);
  if (!decision || decision.mkey !== mkey) return fail("这封邮件已核对或已更新，请刷新后重试", 409);
  const note =
    parsed.data.note ||
    (action === "include" ? decision.need || decision.title || "" : "运营确认不是询盘");
  if (!note) return fail("请填写客户需求");
  try {
    await recordMailReview({ owner: String(context.userId), mkey, seal, action, note });
    return success();
  } catch (error) {
    if (error instanceof InquiryReviewConflict) return fail(error.message, 409);
    return fail("保存失败，请稍后重试", 500);
  }
}

export const POST = auditWecomWrite(handlePOST);
