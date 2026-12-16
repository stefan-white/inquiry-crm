import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { localFolder } from "./store";
import { shanghaiDay } from "./inquiry-calendar";

export type Usage = {
  version: 1;
  day: string;
  requests: number;
  ok: number;
  failed: number;
  input: number;
  output: number;
  failures: Record<string, number>;
  failureCounts: Record<string, number>;
  retryAfter?: number;
  consecutiveFailures?: number;
};
export const usageDir = () => join(localFolder(), "inquiry-ai");
export const usagePath = (day: string) => join(usageDir(), day + ".json");

export async function readUsage(day: string): Promise<Usage> {
  const empty: Usage = { version: 1, day, requests: 0, ok: 0, failed: 0, input: 0, output: 0, failures: {}, failureCounts: {} };
  const st = await lstat(usagePath(day)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!st) return empty;
  if (!st.isFile() || st.mode & 0o077) throw Error("AI 用量记录需要私有文件权限");
  return { ...empty, ...JSON.parse(await readFile(usagePath(day), "utf8")) };
}

// A Shanghai date change resets the counters but must not shorten an outage pause.
export async function readTriageUsage(now: Date) {
  const day = shanghaiDay(now);
  const usage = await readUsage(day);
  const midnight = Date.parse(day + "T00:00:00+08:00");
  if (!usage.requests && +now < midnight + 3_600_000) {
    const yesterday = await readUsage(shanghaiDay(new Date(midnight - 1)));
    if (yesterday.retryAfter && yesterday.retryAfter > +now) {
      usage.retryAfter = yesterday.retryAfter;
      usage.consecutiveFailures = yesterday.consecutiveFailures;
    }
  }
  return usage;
}

const labels = {
  timeout: "连接超时",
  network: "网络连接失败",
  response: "模型响应格式或内容无效",
  persistence: "判定结果写入失败",
  interrupted: "处理中或调用未确认",
  unknown: "原因未记录",
} as const;

export function analysisFailureLabel(key: string) {
  if (Object.hasOwn(labels, key)) return labels[key as keyof typeof labels];
  if (!/^http_[1-5]\d\d$/.test(key)) return labels.unknown;
  const status = Number(key.slice(5));
  if (status === 401 || status === 403) return "认证或权限失败";
  if (status === 429) return "额度或限流";
  if (status === 408 || status === 504) return "请求超时";
  return status >= 500 ? "模型服务异常" : "模型 HTTP 请求失败";
}

// Status and fixed labels only. Never return a candidate seal, provider text, or arbitrary ledger key.
export function summarizeUsage(usage: Usage) {
  const { day, requests, ok, failed, input, output } = usage;
  const reasons: { category: string; httpStatus?: number; count: number }[] = [];
  let unknown = failed;
  for (const [key, count] of Object.entries(usage.failureCounts ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
    if (!Number.isSafeInteger(count) || count <= 0) continue;
    const status = /^http_[1-5]\d\d$/.test(key) ? Number(key.slice(5)) : null;
    if (status !== null) {
      reasons.push({ category: analysisFailureLabel(key), httpStatus:status, count });
    } else if (key !== "unknown" && Object.hasOwn(labels, key)) {
      reasons.push({ category: labels[key as keyof typeof labels], count });
    } else continue;
    unknown -= count;
  }
  if (unknown > 0) reasons.push({ category: labels.unknown, count: unknown });
  return { day, requests, ok, failed, input, output, reasons };
}


// Stop the batch on a transport failure. The collector polls every 30s even during outages.
export function deferTriage(usage: Usage, category: string, now: number) {
  if (!["network", "timeout", "http_401", "http_403", "http_408", "http_429"].includes(category)
      && !/^http_5/.test(category)) return;
  usage.consecutiveFailures = (usage.consecutiveFailures ?? 0) + 1;
  usage.retryAfter = now + Math.min(60, 5 * 2 ** (usage.consecutiveFailures - 1)) * 60_000;
}
