// Shared structured-output client for server-side mail analysis. Only the worker and
// server routes may import it; the mini program and browser read stored results only.
import { request, Agent } from "node:https";
import { z } from "zod";

// Each provider is pinned to an official endpoint. Adding a domestic provider later means
// adding one entry here after its structured-output support has been verified.
const providers = {
  openai: {
    endpoint: "https://api.openai.com/v1/chat/completions",
    bases: ["https://api.openai.com/v1", "https://api.openai.com/v1/chat/completions"],
  },
} as const;

export type ModelUsage = { input: number; output: number };
export type ModelResult<T> = { data: T; usage: ModelUsage; model: string };

export class ModelHttpError extends Error {
  constructor(readonly status: number, readonly providerCode: string, readonly retryAfterMs: number) {
    super("模型 HTTP " + status);
    this.name = "ModelHttpError";
  }
}

export function modelHttpFailure(status: number, retryAfter: string | undefined, details: string, now = Date.now()) {
  const retry = retryAfter?.trim() ?? "";
  const delay = /^\d+(?:\.\d+)?$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - now;
  let code: unknown;
  try { code = JSON.parse(details)?.error?.code; } catch { /* Gateways may return HTML. */ }
  return new ModelHttpError(status,
    typeof code === "string" && /^[a-z_]{1,64}$/.test(code) ? code : "",
    Number.isFinite(delay) ? Math.max(0, delay) : 0);
}

// A legacy MAIL_AI_MODEL must never override the task policy or supply a fallback.
export const modelFor = {
  inquiry_triage: "gpt-6.2-sol",
  website_inquiry_assessment: "gpt-6.2-sol",
  mail_review: "gpt-6.3-astra",
  mail_translation: "gpt-6.3-astra",
  daily_brief: "gpt-6.3-astra",
  deep_review: "gpt-6.3-astra",
} as const;
type StructuredTask = Exclude<keyof typeof modelFor, "deep_review">;

export function modelConfig(task: StructuredTask = "inquiry_triage") {
  const provider = process.env.MAIL_AI_PROVIDER as keyof typeof providers | undefined;
  const entry = provider && Object.hasOwn(providers, provider) ? providers[provider] : null;
  const model = modelFor[task];
  const key = process.env.MAIL_AI_API_KEY;
  const base = (process.env.MAIL_AI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
  if (!entry || !model || !key || !(entry.bases as readonly string[]).includes(base)) return null;
  return { endpoint: entry.endpoint, model, key };
}

export async function chatJson<T>(options: {
  name: StructuredTask;
  schema: z.ZodType<T>;
  system: string;
  user: string;
  maxTokens: number;
  timeoutMs?: number;
  // Optional relaxed schema sent to the provider; the strict local schema still validates.
  wire?: z.ZodType;
}): Promise<ModelResult<T>> {
  const config = modelConfig(options.name);
  if (!config) throw Error("模型配置无效");
  const proxy = process.env.CRM_MORNING_HTTPS_PROXY;
  // Node 24's per-agent proxy avoids changing the transport of mail and website workers.
  const agent = new Agent({
    keepAlive: false,
    ...(proxy && { proxyEnv: { HTTPS_PROXY: proxy } }),
  });
  const body = JSON.stringify({
    model: config.model,
    store: false,
    reasoning_effort: "low",
    max_completion_tokens: options.maxTokens,
    response_format: {
      type: "json_schema",
      json_schema: { name: options.name, strict: true, schema: z.toJSONSchema(options.wire ?? options.schema) },
    },
    messages: [
      { role: "system", content: options.system },
      { role: "user", content: options.user },
    ],
  });
  try {
    const raw = await new Promise<string>((resolve, reject) => {
      const req = request(
        config.endpoint,
        {
          method: "POST",
          agent,
          headers: { "content-type": "application/json", authorization: "Bearer " + config.key },
          signal: AbortSignal.timeout(options.timeoutMs ?? 90000),
        },
        (res) => {
          if (res.statusCode !== 200) {
            const status = res.statusCode ?? 0;
            let details = "";
            res.setEncoding("utf8");
            res.on("data", (part) => { if (details.length < 4096) details += part.slice(0, 4096 - details.length); });
            res.on("error", reject);
            res.on("end", () => reject(modelHttpFailure(status, res.headers["retry-after"], details)));
            return;
          }
          let data = "";
          res.setEncoding("utf8");
          res.on("data", (part) => {
            data += part;
            if (data.length > 100000) req.destroy(Error("响应过长"));
          });
          res.on("error", reject);
          res.on("end", () => resolve(data));
        },
      );
      req.on("error", reject);
      req.end(body);
    });
    const parsed = JSON.parse(raw);
    if (parsed.model !== config.model && !parsed.model?.startsWith(config.model + "-"))
      throw Error("返回模型与请求不一致");
    const answer = parsed.choices?.[0];
    if (answer?.finish_reason !== "stop") throw Error("生成未完成");
    return {
      data: options.schema.parse(JSON.parse(answer.message.content)),
      usage: {
        input: Number(parsed.usage?.prompt_tokens) || 0,
        output: Number(parsed.usage?.completion_tokens) || 0,
      },
      model: parsed.model,
    };
  } finally {
    agent.destroy();
  }
}

// Masks addresses, links, phone numbers and secrets before any text leaves this machine.
export function redactForModel(value: string) {
  return value
    .replace(/https?:\/\/\S+|www\.\S+|[\w.%+-]+@[\w.-]+\.[a-z]{2,}/gi, "〔已省略〕")
    .replace(/(?:bearer\s+\S+|sk-[\w-]{10,}|(?:password|token|api[_ -]?key|密码|密钥)\s*[:=：]\s*\S+)/gi, "〔已省略〕")
    .replace(/(?:\+|00)?\d[\d\s().-]{7,}\d/g, (m) => (m.replace(/\D/g, "").length >= 8 ? "〔电话已省略〕" : m));
}

export function maskForModel(value: string, limit = 220) {
  return redactForModel(value)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, limit);
}
