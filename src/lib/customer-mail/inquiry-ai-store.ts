// Read/write access to stored AI inquiry verdicts. This module never calls a model,
// so pages can import it without pulling in the model client.
import type { Connection } from "mysql2/promise";
import { openReviewDatabase, select } from "./store";

// Bump when the triage prompt or schema changes. Older verdicts stay stored but are not read.
export const PROMPT_VERSION = "inquiry-triage-v1";
export const PLATFORM_PROMPT_VERSION = "platform-triage-v1";

export type AiVerdict = "inquiry" | "not_inquiry" | "uncertain";
export type AiDecision = {
  seal: string;
  mkey: string;
  peer: string;
  src: "inbox" | "archive";
  sourceId: string;
  accountId: string;
  occurredAt: string;
  verdict: AiVerdict;
  confidence: number;
  reason: string;
  title: string | null;
  need: string | null;
  nextStep: string | null;
  company: string | null;
  country: string | null;
  product: string | null;
  quantity: string | null;
};
export type AiDecisionRow = AiDecision & {
  userId: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
};

const missingTable = (error: unknown) => (error as { code?: string })?.code === "ER_NO_SUCH_TABLE";

type Raw = Omit<AiDecision, "occurredAt" | "confidence"> & { occurredAt: Date; confidence: string };

// A manual include can make any verdict visible. Keep its seal in the SQL prefilter.
type DecisionFilter = { includeUncertain: boolean; included: string[]; includeLegacy?: boolean };

export async function readAiDecisions(owner: bigint | string, connection?: Connection, filter?: DecisionFilter): Promise<AiDecision[]> {
  const sql = connection ?? (await openReviewDatabase());
  try {
    const params = [String(owner), PROMPT_VERSION, PLATFORM_PROMPT_VERSION];
    let where = "";
    // Large manual ledgers keep the original complete read and are filtered by decisionsForView.
    if (filter && filter.included.length <= 1000) {
      const verdict = filter.includeUncertain ? "verdict IN ('inquiry','uncertain')" : "verdict='inquiry'";
      const manual = filter.included.length ? " OR seal IN (" + filter.included.map(() => "?").join(",") + ")" : "";
      // Include the other rendering even when it is negative or manually excluded.
      // Resolve inconsistent decisions before filtering to the requested view.
      const legacy = filter.includeLegacy ? ` OR (peer='platform:alibaba' AND src='inbox')
        OR (peer LIKE 'platform:%' AND src='inbox' AND EXISTS (
        SELECT 1 FROM mail_messages l WHERE l.id=inquiry_ai_decisions.source_id
        AND l.user_id=inquiry_ai_decisions.user_id AND l.account_id=inquiry_ai_decisions.account_id
        AND CHAR_LENGTH(l.message_id) IN (19,21,38,40) AND INSTR(l.message_id,'@')=0))` : "";
      where = " AND (" + verdict + manual + legacy + ")";
      params.push(...filter.included);
    }
    const rows = await select<Raw>(
      sql,
      `SELECT seal, mkey, peer, src, CAST(source_id AS CHAR) sourceId, CAST(account_id AS CHAR) accountId,
        occurred_at occurredAt, verdict, confidence, reason, title, need, next_step nextStep,
        company, country, product, quantity
       FROM inquiry_ai_decisions WHERE user_id=? AND prompt_version IN (?,?)${where} ORDER BY occurred_at, id`,
      params,
    );
    return rows.map((r) => ({ ...r, occurredAt: new Date(r.occurredAt).toISOString(), confidence: Number(r.confidence) }));
  } catch (error) {
    // Before the migration is applied the system behaves exactly as without AI verdicts.
    if (missingTable(error)) return [];
    throw error;
  } finally {
    if (!connection) await sql.end();
  }
}

export async function insertAiDecision(sql: Connection, row: AiDecisionRow, promptVersion = PROMPT_VERSION) {
  await sql.query(
    `INSERT IGNORE INTO inquiry_ai_decisions
      (user_id, account_id, src, source_id, mkey, peer, seal, occurred_at, verdict, confidence, reason,
       title, need, next_step, company, country, product, quantity, model, prompt_version, input_tokens, output_tokens)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      row.userId, row.accountId, row.src, row.sourceId, row.mkey, row.peer, row.seal, new Date(row.occurredAt),
      row.verdict, row.confidence.toFixed(3), row.reason, row.title, row.need, row.nextStep, row.company,
      row.country, row.product, row.quantity, row.model.slice(0, 64), promptVersion, row.inputTokens, row.outputTokens,
    ],
  );
}
