import { sameMailService } from "../imap/same-mail-service";
import type { TeamUserContext } from "../team-permissions";
import { canReceiveSalesHandoff, publicMailboxes } from "./identity";
import { PLATFORM_PROMPT_VERSION, PROMPT_VERSION } from "./inquiry-ai-store";
import { readManualReviews } from "./reviewed-inquiries";
import { blockedCopies } from "./platform-mail";
import { currentInbox, openReviewDatabase, select } from "./store";
import type { MailSource } from "./types";

type Copy = {
  src: MailSource;
  sourceId: string;
  accountId: string;
  occurredAt: string;
  peer: string;
  mkey: string;
  seal: string;
};
type Row = Omit<Copy, "src" | "occurredAt"> & {
  at: Date;
  mid: string;
  senderKey: string;
};

// Both sides must still be readable on the same active IMAP binding. Match all body bytes in SQL.
// Only the salesperson's original ID and the classification identity leave this module.
function originals(src: MailSource) {
  const archive = src === "archive";
  return `SELECT m.id, m.message_id mid, m.subject, ${archive ? "m.sender" : "m.from_address"} sender,
    ${archive ? "m.occurred_at at, m.text body, m.html html" : "m.received_at at, m.text_content body, m.html_content html"}
    FROM ${archive ? "mail_folder_messages" : "mail_messages"} m JOIN mail_accounts b ON b.id=m.account_id AND b.user_id=m.user_id
    WHERE b.id=? AND b.user_id=? AND b.status=1 AND b.deleted_at IS NULL AND ${archive ? "m.connection_version=b.archive_generation AND m.kind IN ('inbox','archive','custom')" : currentInbox}`;
}

export async function readSalesInquiryCopies(
  ctx: TeamUserContext,
): Promise<Copy[]> {
  const email = ctx.email.trim().toLowerCase();
  const publicBoxes = [...publicMailboxes()];
  if (
    ctx.teamRole !== "sales" ||
    !publicBoxes.length ||
    !canReceiveSalesHandoff(email)
  )
    return [];
  const db = await openReviewDatabase();
  try {
    await db.query("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY");
    const lanes = await select<{
      personal: string;
      original: string;
      operator: string;
    }>(
      db,
      `SELECT CAST(p.id AS CHAR) personal,CAST(b.id AS CHAR) original,CAST(b.user_id AS CHAR) operator
       FROM mail_accounts p JOIN users u ON u.id=p.user_id AND u.role='user' AND u.status=1 AND u.deleted_at IS NULL AND u.team_role='sales'
       JOIN mail_accounts b ON b.user_id<>p.user_id AND LOWER(TRIM(b.email))=LOWER(TRIM(p.email)) AND b.status=1 AND b.deleted_at IS NULL
         AND ${sameMailService}
       JOIN users op ON op.id=b.user_id AND op.role='user' AND op.status=1 AND op.deleted_at IS NULL AND op.team_role IN ('owner','admin')
       WHERE p.user_id=? AND p.status=1 AND p.deleted_at IS NULL AND LOWER(TRIM(p.email))=? AND LOWER(TRIM(u.email))=?
         AND EXISTS (SELECT 1 FROM mail_accounts pub WHERE pub.user_id=b.user_id AND pub.status=1 AND pub.deleted_at IS NULL
           AND LOWER(TRIM(pub.email)) IN (${publicBoxes.map(() => "?").join(",")}))`,
      [String(ctx.userId), email, email, ...publicBoxes],
    );
    if (lanes.length !== 1) return [];
    const { personal, original, operator } = lanes[0];
    const [manual, operatorSpam, personalSpam] = await Promise.all([
      readManualReviews(operator),
      blockedCopies(db, operator),
      blockedCopies(db, String(ctx.userId)),
    ]);
    const copies: Copy[] = [];
    const sources = ["inbox", "archive"] as const;
    for (const source of sources)
      for (const destination of sources) {
        const rows = await select<Row>(
          db,
          `SELECT d.seal,d.mkey,d.peer,CAST(l.id AS CHAR) sourceId,l.at,l.mid,LOWER(TRIM(l.sender)) senderKey
         FROM inquiry_ai_decisions d JOIN (${originals(source)}) o ON o.id=d.source_id AND o.at=d.occurred_at
         JOIN (${originals(destination)}) l ON l.at=o.at AND BINARY l.mid=BINARY o.mid AND BINARY l.sender=BINARY o.sender
           AND BINARY l.subject <=> BINARY o.subject AND BINARY COALESCE(l.body,'')=BINARY COALESCE(o.body,'')
           AND BINARY COALESCE(l.html,'')=BINARY COALESCE(o.html,'')
         WHERE d.user_id=? AND d.account_id=? AND d.src=? AND d.verdict='inquiry' AND d.prompt_version IN (?,?)
           AND NOT EXISTS (SELECT 1 FROM inquiry_ai_decisions own WHERE own.user_id=? AND own.seal=d.seal AND own.prompt_version=d.prompt_version)
         ORDER BY l.at,l.id`,
          [
            original,
            operator,
            personal,
            String(ctx.userId),
            operator,
            original,
            source,
            PROMPT_VERSION,
            PLATFORM_PROMPT_VERSION,
            String(ctx.userId),
          ],
        );
        for (const row of rows) {
          const spamKey = JSON.stringify([row.mid, row.senderKey]);
          if (
            !manual.mail.has(row.seal) &&
            !operatorSpam.has(spamKey) &&
            !personalSpam.has(spamKey)
          ) {
            copies.push({
              src: destination,
              sourceId: row.sourceId,
              accountId: personal,
              occurredAt: row.at.toISOString(),
              peer: row.peer,
              mkey: row.mkey,
              seal: row.seal,
            });
          }
        }
      }
    return copies;
  } catch (error) {
    if ((error as { code?: string }).code === "ER_NO_SUCH_TABLE") return [];
    throw error;
  } finally {
    await db.end();
  }
}
