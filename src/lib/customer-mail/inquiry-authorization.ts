import { createHash } from "node:crypto";
import { closeSync, constants, lstatSync, mkdirSync, openSync, readFileSync, realpathSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const count = z.number().int().positive().max(1_000_000);
export const inquiryAuthorization = z.object({
  version: z.literal(1),
  id: z.string().regex(/^[a-f0-9]{32}$/),
  authorizationReference: z.string().trim().min(1),
  approvedAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  scopeDigest: digest,
  mode: z.enum(["routine", "historical", "platform"]),
  candidateDigests: z.array(digest),
  perRun: count,
  dailyLimit: count,
  totalRequests: count,
  maxInputBytes: count,
  maxOutputTokens: count,
  maxReservedTokens: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
}).strict();
export type InquiryAuthorization = z.infer<typeof inquiryAuthorization>;
export const inquiryDigest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function validateInquiryAuthorization(value: unknown, request: {
  scopeDigest: string; mode: InquiryAuthorization["mode"]; perRun: number; dailyLimit: number; now: Date;
}) {
  const authorization = inquiryAuthorization.parse(value);
  if (!Number.isSafeInteger(request.perRun) || request.perRun < 0 ||
      !Number.isSafeInteger(request.dailyLimit) || request.dailyLimit < 0 ||
      !Number.isFinite(+request.now) ||
      authorization.scopeDigest !== request.scopeDigest || authorization.mode !== request.mode ||
      request.perRun > authorization.perRun || request.dailyLimit > authorization.dailyLimit ||
      Date.parse(authorization.approvedAt) > +request.now || Date.parse(authorization.expiresAt) <= +request.now ||
      Date.parse(authorization.expiresAt) - Date.parse(authorization.approvedAt) > 31 * 86400000 ||
      (request.mode !== "routine" && !authorization.candidateDigests.length))
    throw Error("AI 批次授权与当前范围或额度不符");
  return authorization;
}

export function readInquiryAuthorization() {
  const file = process.env.CRM_INQUIRY_AI_AUTHORIZATION;
  if (!file) throw Error("AI 批次缺少授权回执");
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.mode & 0o077 ||
      (process.getuid && stat.uid !== process.getuid())) throw Error("AI 授权回执需要私有文件权限");
  return JSON.parse(readFileSync(file, "utf8")) as unknown;
}

export function reserveInquiryRequest(authorization: InquiryAuthorization, request: {
  candidateDigest: string; inputBytes: number; maxOutputTokens: number; day: string; now: Date;
}, directory = join(userInfo().homedir, ".inquiry-crm/operations/model-budgets")) {
  if (!Number.isSafeInteger(request.inputBytes) || request.inputBytes < 0 ||
      !Number.isSafeInteger(request.maxOutputTokens) || request.maxOutputTokens <= 0 ||
      request.inputBytes > authorization.maxInputBytes || request.maxOutputTokens > authorization.maxOutputTokens ||
      Date.parse(authorization.expiresAt) <= +request.now ||
      request.day !== new Date(+request.now + 8 * 3600000).toISOString().slice(0, 10) ||
      (authorization.mode !== "routine" && !authorization.candidateDigests.includes(request.candidateDigest)))
    throw Error("AI 输入不在授权范围内");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || stat.mode & 0o077 || stat.isSymbolicLink() || realpathSync(directory) !== directory ||
      (process.getuid && stat.uid !== process.getuid()))
    throw Error("AI 用量目录不安全");
  const file = join(directory, authorization.id + ".sqlite");
  closeSync(openSync(file, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600));
  const fileStat = lstatSync(file);
  if (!fileStat.isFile() || fileStat.mode & 0o077 || (process.getuid && fileStat.uid !== process.getuid()))
    throw Error("AI 用量文件不安全");
  const database = new DatabaseSync(file);
  try {
    database.exec("PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS budget (id INTEGER PRIMARY KEY CHECK(id=1), grant_hash TEXT NOT NULL, day TEXT NOT NULL, daily INTEGER NOT NULL, total INTEGER NOT NULL, reserved INTEGER NOT NULL); BEGIN IMMEDIATE");
    const prior = database.prepare("SELECT * FROM budget WHERE id=1").get() as {
      grant_hash: string; day: string; daily: number; total: number; reserved: number;
    } | undefined;
    const grantHash = inquiryDigest(authorization);
    const daily = prior?.day === request.day ? prior.daily : 0;
    const total = prior?.total ?? 0;
    const reserved = (prior?.reserved ?? 0) + request.inputBytes + 4096 + request.maxOutputTokens;
    if (!Number.isSafeInteger(reserved) ||
        (prior && (prior.grant_hash !== grantHash || request.day < prior.day)) || daily >= authorization.dailyLimit ||
        total >= authorization.totalRequests || reserved > authorization.maxReservedTokens)
      throw Error("AI 授权额度已用尽或回执发生变化");
    database.prepare("INSERT INTO budget VALUES (1,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET day=excluded.day,daily=excluded.daily,total=excluded.total,reserved=excluded.reserved")
      .run(grantHash, request.day, daily + 1, total + 1, reserved);
    database.exec("COMMIT");
  } finally {
    database.close();
  }
}
