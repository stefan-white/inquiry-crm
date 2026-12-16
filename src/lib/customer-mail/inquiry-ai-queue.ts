import type { Connection } from "mysql2/promise";
import { select } from "./store";

export const maxInquiryAttempts = 6;

export type QueuedInquiry = {
  seal: string;
  mkey: string;
  box: string;
  generation: number;
  src: "inbox" | "archive";
  id: string;
  at: string;
};

export async function queueInquiries(sql: Connection, owner: string, version: string, items: QueuedInquiry[]) {
  for (let offset = 0; offset < items.length; offset += 250) {
    const batch = items.slice(offset, offset + 250);
    await sql.query(
      `INSERT INTO inquiry_ai_queue (user_id,prompt_version,seal,mkey,account_id,generation,source,source_id,occurred_at)
      VALUES ? AS candidate ON DUPLICATE KEY UPDATE
        account_id=candidate.account_id,generation=candidate.generation,
        source=candidate.source,source_id=candidate.source_id,occurred_at=candidate.occurred_at`,
      [batch.map((item) => [owner, version, item.seal, item.mkey, item.box, item.generation, item.src, item.id, new Date(item.at)])],
    );
  }
  const attempts = new Map<string, number>();
  for (let offset = 0; offset < items.length; offset += 250) {
    const seals = items.slice(offset, offset + 250).map((item) => item.seal);
    const rows = await select<{ seal: string; attempts: number }>(sql,
      `SELECT seal,attempts FROM inquiry_ai_queue WHERE user_id=? AND prompt_version=?
        AND seal IN (${seals.map(() => "?").join(",")})`,
      [owner, version, ...seals]);
    for (const row of rows) attempts.set(row.seal, row.attempts);
  }
  return attempts;
}

export async function reserveAnalysisAttempt(sql: Connection, owner: string, version: string, seal: string, now: Date) {
  const [result] = await sql.query<import("mysql2").ResultSetHeader>(`UPDATE inquiry_ai_queue
    SET attempts=attempts+1,last_attempt_at=?,failure='interrupted'
    WHERE user_id=? AND prompt_version=? AND seal=? AND attempts<?`, [now, owner, version, seal, maxInquiryAttempts]);
  return result.affectedRows === 1;
}

export async function recordAnalysisFailure(sql: Connection, owner: string, version: string, seal: string, failure: string) {
  await sql.query(`UPDATE inquiry_ai_queue SET failure=? WHERE user_id=? AND prompt_version=? AND seal=?`,
    [failure, owner, version, seal]);
}
