import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { currentInbox, localFolder, openReviewDatabase, select } from "./store";
import { salesSourceStamps } from "./reviewed-sales";
import type { ReviewBox } from "./types";

const id = z.string().regex(/^[1-9]\d*$/);
const reference = z.object({ source: z.enum(["archive", "inbox"]), id, seal: z.string().regex(/^[a-f0-9]{64}$/) });
const field = z.object({ peer: z.email(), field: z.enum(["company", "country", "registration"]), value: z.string().min(1).max(255),
  refs: z.array(reference).min(1), basis: z.string().min(1) });
const manifest = z.object({ version: z.literal(1), facts: z.array(field) });
export type ProfileFact = z.infer<typeof field>;
export const profilesFile = () => join(localFolder(), "operations", "reviewed-profiles.json");

export async function profileStamps(sql: Awaited<ReturnType<typeof openReviewDatabase>>, source: "archive" | "inbox", ids: string[]) {
  if (!ids.length) return [];
  if (source === "archive") return salesSourceStamps(sql, ids);
  return select<{id:string;box:string;uid:string;seal:string}>(sql, `SELECT CAST(m.id AS CHAR) id,CAST(b.id AS CHAR) box,CAST(b.user_id AS CHAR) uid,
    SHA2(JSON_ARRAY(m.id,m.user_id,m.account_id,b.archive_generation,m.message_id,m.received_at,m.from_address,m.from_name,m.to_address,
      m.cc_address,m.subject,m.text_content,m.html_content),256) seal FROM mail_messages m
    JOIN mail_accounts b ON b.id=m.account_id AND b.user_id=m.user_id AND b.deleted_at IS NULL AND b.status=1
    WHERE ${currentInbox} AND m.id IN (${ids.map(() => "?").join(",")})`, ids);
}

export async function readProfileFacts(boxes: ReviewBox[], connection?: Awaited<ReturnType<typeof openReviewDatabase>>) {
  const facts = new Map<string, ProfileFact[]>();
  if (!boxes.length) return facts;
  const file = profilesFile();
  const stat = await lstat(file).catch((e:NodeJS.ErrnoException) => { if (e.code !== "ENOENT") throw e; });
  if (!stat) return facts;
  if (!stat.isFile() || stat.mode & 0o077) throw Error("档案核对清单需要私有权限");
  const ledger = manifest.parse(JSON.parse(await readFile(file,"utf8")));
  const sql = connection ?? await openReviewDatabase();
  try {
    const seals = new Map<string,string>();
    for (const source of ["archive","inbox"] as const) {
      const ids = [...new Set(ledger.facts.flatMap(f => f.refs.filter(r => r.source === source).map(r => r.id)))];
      for (const r of await profileStamps(sql,source,ids)) {
        if (boxes.some(b => b.uid === r.uid && b.id === r.box)) seals.set(source + ":" + r.id, r.seal);
      }
    }
    for (const f of ledger.facts) {
      if (f.refs.every(r => seals.get(r.source + ":" + r.id) === r.seal)) {
        const entries = facts.get(f.peer) ?? [];
        entries.push(f);
        facts.set(f.peer, entries);
      }
    }
    return facts;
  } finally { if (!connection) await sql.end(); }
}
