const errorCodes = new Set(["P2002", "P2025", "ER_LOCK_DEADLOCK", "ER_LOCK_WAIT_TIMEOUT", "ECONNREFUSED",
  "ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN", "ABORT_ERR"]);

export function errorCategory(error: unknown) {
  if (!error || typeof error !== "object") return "operation_failed";
  const code = "code" in error ? error.code : undefined;
  if (typeof code === "string" && errorCodes.has(code)) return code;
  return "operation_failed";
}

export function logSyncMetrics(event: "mail.date-drift" | "mail.fetch-start" | "mail.fetch-end",
  values: { uid?: number; driftMs?: number; sinceUid?: number; processed?: number; fetched?: number; maxSeenUid?: number }) {
  const allowed = ["uid", "driftMs", "sinceUid", "processed", "fetched", "maxSeenUid"];
  const metrics = Object.fromEntries(Object.entries(values).filter(([key, value]) =>
    allowed.includes(key) && typeof value === "number" && Number.isSafeInteger(value) && value >= 0));
  if (event === "mail.date-drift") console.warn(event, metrics);
  else console.info(event, metrics);
}

const briefingStages = new Set(["morning","hourly","hourly-read-or-save","worker-start","watch","watch-run",
  "询盘去重","邮件往来","采集检查","收件索引","渠道核对","收件原件","归档原件","询盘分析","运营交接",
  "AI 摘要","首联任务","采购行动","分析队列","分诊状态","转发登记","早报写入","早报读取"]);
const briefingCodes = new Set([...errorCodes,"Error","TypeError","SyntaxError","AbortError","TimeoutError","ZodError",
  "EACCES","EPERM","EIO","ENOENT","ENOSPC","MODULE_NOT_FOUND","ERR_MODULE_NOT_FOUND","ModelHttpError",
  "PrismaClientKnownRequestError","PrismaClientInitializationError","PrismaClientValidationError"]);
export function reportError(stage: string, error: unknown, day?: string) {
  const e = error as { name?: string; code?: string; status?: number; message?: string; providerCode?: string };
  const code = [e?.code, e?.name].find(v => typeof v === "string" && briefingCodes.has(v));
  const reason = ["已有早报校验失败", "模型配置无效", "早报依据编号无效", "生成未完成", "运营用户不可用", "返回模型与请求不一致"]
    .find(v => v === e?.message);
  const event = {
    at: new Date().toISOString(), stage: briefingStages.has(stage) ? stage : "unknown", day: day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : undefined, code: code || "Error",
    status: typeof e?.status === "number" ? e.status : undefined,
    provider: ["rate_limit_exceeded","insufficient_quota","server_error","invalid_api_key","model_not_found"].includes(e?.providerCode ?? "") ? e.providerCode : undefined,
    reason: e?.message?.includes("Cannot find module 'server-only'") ? "server-only" : reason,
  };
  console.error("CRM_BRIEF_FAILURE", JSON.stringify(event));
  return event;
}
