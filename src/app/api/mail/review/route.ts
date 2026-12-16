import type { NextRequest } from "next/server";
import { fail, forbidden, getTeamFromRequest, success, unauthorized } from "@/lib/api-utils";
import { modelConfig } from "@/lib/ai-model";
import { readMailEvidence } from "@/lib/customer-mail/original-evidence";
import { mailCacheKey, mailResultCache } from "@/lib/customer-mail/mail-ai-cache";
import { assessMail } from "@/lib/customer-mail/mail-review";
import { reviewContext } from "@/lib/customer-mail/review-context";
import { translationRequest } from "@/lib/customer-mail/translation";
import { prisma } from "@/lib/prisma";
import { auditWecomWrite } from "@/lib/wecom-operation";

const input = translationRequest.omit({ part: true });
const cache = mailResultCache<Awaited<ReturnType<typeof assessMail>>>();
const active = new Set<bigint>();
const recent = new Map<bigint, number[]>();

async function review(request: NextRequest) {
  const origin = request.headers.get("origin");
  if (origin && origin !== request.nextUrl.origin && origin !== request.nextUrl.protocol + "//" + request.headers.get("host"))
    return forbidden();
  if (!request.headers.get("content-type")?.startsWith("application/json")) return fail("需要 JSON 请求", 415);
  const ctx = await getTeamFromRequest(request);
  if (!ctx) return unauthorized();
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail("邮件参数无效，请刷新页面");
  const { source, id, account, generation } = parsed.data;
  const { userId } = ctx;
  if (active.has(userId)) return fail("已有邮件正在审查，请稍后重试", 429);
  active.add(userId);
  try {
    const mail = await prisma.$transaction(tx => readMailEvidence(tx, { source, id, accountId: account, generation, userId }));
    if (!mail?.body?.trim()) return fail("找不到可审查的原件，请刷新页面", 404);
    if (!modelConfig("mail_review")) return fail("当前环境未配置 AI 审查服务", 503);
    const key = mailCacheKey(String(userId), [source, String(id), String(account), generation],
      [mail.subject, mail.body, mail.sender, mail.folder, mail.at]);
    let data = cache.get(key);
    if (!data) {
      const now = Date.now();
      const calls = (recent.get(userId) || []).filter(time => now - time < 60000);
      if (calls.length >= 8) return fail("审查请求较多，请稍后重试", 429);
      recent.set(userId, [...calls, now]);
      data = await assessMail(mail.subject || "", mail.body, mail.folder, mail.at);
      cache.set(key, data);
    }
    const context = await reviewContext(ctx, mail, account, generation, data);
    const { action, customer, product, clarify, priority, evidence, truncated } = data;
    const response = success({ action, customer, product, clarify, priority, evidence, truncated, ...context });
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  } catch {
    return fail("本次审查未完成，请稍后重试", 502);
  } finally {
    active.delete(userId);
  }
}

export const POST = auditWecomWrite(review);
