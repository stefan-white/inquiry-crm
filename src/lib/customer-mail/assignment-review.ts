import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { modelFor } from "@/lib/ai-model";
import { emailAddress, externalPeer, reviewChannels } from "./identity";
import { assessmentSchema, reviewAssignment } from "./mail-review";
import { bodyText } from "./original-evidence";
import { localFolder } from "./store";

export type AssignmentRow = {
  id: bigint; sourceOwner: bigint; peer: string; basis: string; box: bigint | null; generation: number | null;
  archived: bigint | null; original: bigint | null; websiteId: bigint | null; receivedAt: Date;
  subject: string | null; content: string | null; html: string | null; sender: string | null; isReply: number | bigint | null;
};

export function prepareAssignment(row: AssignmentRow) {
  const { id, sourceOwner, peer, basis, box, generation, archived, original, websiteId, receivedAt } = row;
  const subject = row.subject || "";
  const body = bodyText(row.content, row.html)
    .replace(/data:[\w.+/-]+;base64,[a-z0-9+/=]+/gi, "〔内嵌文件已省略〕")
    .replace(/\[cid:[^\]\n]{1,300}\]/gi, " ");
  const folder = websiteId ? "网站询盘" : archived ? "archive" : "inbox";
  const sender = emailAddress(row.sender || "");
  const direct = !websiteId && Number(row.isReply) !== 1
    && sender === emailAddress(peer) && externalPeer(sender, reviewChannels([], []));
  const key = createHash("sha256").update(JSON.stringify([
    "assignment-v1", modelFor.mail_review, String(sourceOwner), String(id), peer, String(box), String(generation),
    folder, String(websiteId ?? archived ?? original), receivedAt, sender, subject, body,
  ])).digest("hex");
  return { id, sourceOwner, basis, subject, body, folder, receivedAt, key, direct };
}
export type AssignmentSource = ReturnType<typeof prepareAssignment>;
const saved = z.object({
  key: z.string().length(64), model: z.enum([modelFor.mail_review, "assistant-review"]), at: z.number(),
  attempts: z.number().int().positive(), retryAt: z.number(),
  result: assessmentSchema.extend({ truncated: z.boolean() }).nullable(),
});
export type AssignmentRecord = z.infer<typeof saved>;

function file(source: AssignmentSource) {
  const dir = join(localFolder(), "followup-reviews", "assignment", String(source.sourceOwner));
  return { dir, path: join(dir, source.id + ".json") };
}

export async function readAssignment(source: AssignmentSource) {
  try {
    const entry = saved.parse(JSON.parse(await readFile(/* turbopackIgnore: true */ file(source).path, "utf8")));
    return entry.key === source.key ? entry : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" || error instanceof SyntaxError || error instanceof z.ZodError) return null;
    throw error;
  }
}

export async function saveAssignment(source: AssignmentSource, record: AssignmentRecord) {
  const { dir, path } = file(source);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const temp = join(/* turbopackIgnore: true */ dir, "." + randomUUID());
  try {
    await writeFile(temp, JSON.stringify(saved.parse(record)), { flag: "wx", mode: 0o600 });
    await rename(temp, path);
  } finally { await rm(temp, { force: true }); }
}

type Routing = Pick<Parameters<typeof reviewAssignment>[0], "buyers" | "sellers" | "territories">;
export function assignmentAdvice(source: AssignmentSource, record: AssignmentRecord | null, routing: Routing) {
  const assessment = record?.result;
  if (!assessment || record.key !== source.key) {
    const status = !source.body.trim() ? "缺少正文，请核对原件" :
      record ? "审查暂未完成，后台将重试" : "等待后台审查";
    return { status } as const;
  }
  const { priority, action, customer, product, clarify, evidence, truncated } = assessment;
  const assignment = reviewAssignment({ ...routing, tasks: [], direct: source.direct,
    subject: source.subject, body: source.body, assessment });
  return { status: "已审查", excerpt: record.model === "assistant-review", priority, action, customer, product, clarify, evidence, truncated, assignment } as const;
}
