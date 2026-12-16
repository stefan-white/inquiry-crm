import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { localFolder, openReviewDatabase, select } from "./store";
import type { ReviewBox } from "./types";

const identifier = z.string().regex(/^[1-9]\d{0,18}$/);
const field = z.string().trim().min(1).max(600);
const proofSchema = z.object({ id: identifier, seal: z.string().regex(/^[a-f0-9]{64}$/), label: field });
const reviewSchema = z.object({
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(80),
  crmId: identifier.optional(), peer: z.email().optional(), company: field.optional(), contact: field.optional(),
  country: field.optional(), role: field, project: field, outcome: field, limits: field,
  result: z.enum(["won", "review"]), oldLabel: field.optional(), oldStatus: z.enum(["交易主体待核实", "项目名称已厘清", "同项目买方待核"]).optional(), proofs: z.array(proofSchema).min(1).max(20),
});
const ledger = z.object({ version: z.literal(1), profiles: z.array(reviewSchema).max(5000) });
export const salesFile = () => join(localFolder(), "operations", "reviewed-sales.json");
export type SalesReview = z.infer<typeof reviewSchema>;
export type VerifiedSale = Omit<SalesReview, "proofs"> & { proofs: { id: string; label: string; at: string }[] };
type SourceStamp = { id: string; box: string; uid: string; at: Date; receivedAt: Date; seal: string; sender: string };

// Include the original body, identity, date and recipients. A changed original invalidates its review.
export async function salesSourceStamps(sql: Awaited<ReturnType<typeof openReviewDatabase>>, ids: string[]) {
  if (!ids.length) return [];
  return select<SourceStamp>(sql, `SELECT CAST(a.id AS CHAR) id,CAST(a.account_id AS CHAR) box,
    CAST(a.user_id AS CHAR) uid,a.occurred_at AS at,COALESCE(a.mailbox_at,a.occurred_at) receivedAt,a.sender,
    SHA2(JSON_ARRAY(a.id,a.account_id,a.user_id,a.connection_version,a.folder_key,a.validity,a.uid,
      a.message_id,a.occurred_at,a.sender,a.recipients,a.subject,a.text,a.html),256) seal
    FROM mail_folder_messages a JOIN mail_accounts b ON b.id=a.account_id AND b.user_id=a.user_id
      AND b.archive_generation=a.connection_version AND b.deleted_at IS NULL AND b.status=1
    WHERE a.kind IN ('inbox','sent','archive','custom') AND a.id IN (${ids.map(() => "?").join(",")})`, ids);
}

export async function readVerifiedSales(boxes: ReviewBox[], connection?: Awaited<ReturnType<typeof openReviewDatabase>>): Promise<VerifiedSale[]> {
  if (!boxes.length) return [];
  const file = salesFile();
  const stat = await lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!stat) return [];
  if (!stat.isFile() || stat.mode & 0o077) throw Error("成交核对档案需要私有文件权限");
  const { profiles } = ledger.parse(JSON.parse(await readFile(file, "utf8")));
  if (new Set(profiles.map(p => p.slug)).size !== profiles.length) throw Error("成交核对标识重复");
  const sql = connection ?? await openReviewDatabase();
  try {
    if (!connection) await sql.query("SET SESSION TRANSACTION READ ONLY");
    const ids = [...new Set(profiles.flatMap(p => p.proofs.map(ref => ref.id)))];
    const sources = new Map((await salesSourceStamps(sql, ids))
      .filter(s => boxes.some(b => b.id === s.box && b.uid === s.uid)).map(s => [s.id, s]));
    return profiles.flatMap(p => {
      if (!p.proofs.every(ref => sources.get(ref.id)?.seal === ref.seal)) return [];
      return [{ ...p, proofs: p.proofs.map(({ id, label }) => ({ id, label, at: sources.get(id)!.at.toISOString() })) }];
    });
  } finally { if (!connection) await sql.end(); }
}
