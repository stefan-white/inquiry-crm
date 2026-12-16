import type { NextRequest } from "next/server";
import { fail, forbidden, getUserFromRequest, unauthorized } from "@/lib/api-utils";
import { modelConfig } from "@/lib/ai-model";
import { readMailEvidence } from "@/lib/customer-mail/original-evidence";
import { mailCacheKey, mailResultCache } from "@/lib/customer-mail/mail-ai-cache";
import { parallelSections, translateSections, translationParts, translationRequest } from "@/lib/customer-mail/translation";
import { prisma } from "@/lib/prisma";
import { auditWecomWrite } from "@/lib/wecom-operation";

const translations = mailResultCache<string>();
const active = new Set<string>();
const recent = new Map<string, number[]>();

async function handlePOST(request: NextRequest) {
  const origin = request.headers.get("origin");
  if (origin && origin !== request.nextUrl.origin && origin !== request.nextUrl.protocol + "//" + request.headers.get("host"))
    return forbidden();
  if (!request.headers.get("content-type")?.startsWith("application/json")) return fail("需要 JSON 请求", 415);
  const user = await getUserFromRequest(request);
  if (!user) return unauthorized();
  const parsed = translationRequest.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail("邮件参数无效，请刷新页面");
  const { source, id, account, generation, part } = parsed.data;
  const { userId } = user;
  if (active.has(userId)) return fail("已有邮件正在翻译，请稍后重试", 429);
  active.add(userId);
  let streaming = false;
  try {
    const mail = await prisma.$transaction(tx => readMailEvidence(tx, {
      source, id, accountId: account, generation, userId: BigInt(userId),
    }));
    if (!mail?.body?.trim()) return fail("找不到可翻译的邮件正文，请刷新页面", 404);
    if (!modelConfig("mail_translation")) return fail("当前环境未配置邮件翻译服务", 503);
    const parts = translationParts(mail.body);
    if (!parts[part]) return fail("邮件内容已变化，请刷新页面", 409);
    const title = part === 0 ? mail.subject?.trim() || null : null;
    const key = mailCacheKey(userId, [source, id.toString(), account.toString(), generation, part], [title, mail.body]);
    const cached = translations.get(key);
    const sections = parallelSections(parts[part]);
    const now = Date.now();
    const calls = (recent.get(userId) || []).filter(time => now - time < 60000);
    if (!cached && calls.length + sections.length > 12) return fail("翻译请求较多，请稍后重试", 429);
    if (!cached) recent.set(userId, [...calls, ...sections.map(() => now)]);
    const abort = new AbortController();
    const signal = AbortSignal.any([request.signal, abort.signal]);
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (event: object) => controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
        try {
          if (cached) send({ delta: cached });
          else {
            const text = await translateSections(title, sections, signal, delta => send({ delta }));
            if (!signal.aborted) translations.set(key, text);
          }
          send({ done: true });
        } catch {
          if (!signal.aborted) send({ error: true });
        } finally {
          active.delete(userId);
          if (!abort.signal.aborted) controller.close();
        }
      },
      cancel() { abort.abort(); },
    });
    const response = new Response(stream, { headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "private, no-store, no-transform",
      "X-Accel-Buffering": "no",
      "X-Translation-Parts": String(parts.length),
      "X-Translation-Subject": title ? "1" : "0",
    } });
    streaming = true;
    return response;
  } catch {
    return fail("暂时无法完成翻译，请稍后重试", 502);
  } finally {
    if (!streaming) active.delete(userId);
  }
}

export const POST = auditWecomWrite(handlePOST);
