import { convert } from "html-to-text";
import { currentInbox, openReviewDatabase, select } from "./store";

type Excerpt = { subject: string; sender: string; at: Date; text: string };
type SourceRow = Omit<Excerpt, "text"> & {
  id: string;
  account: string;
  generation: number;
  plain: string | null;
  html: string | null;
};

// Limit both the number of originals and the amount of body text loaded by the board.
export async function inquiryExcerpts(userId: bigint, links: string[]) {
  const excerpts = new Map<string, Excerpt>();
  const sources = [...new Set(links)].flatMap(href => {
    const { pathname, searchParams } = new URL(href, "http://localhost");
    const archive = pathname === "/dashboard/mail/archive";
    const inbox = pathname === "/dashboard/mail/evidence" && searchParams.get("source") === "inbox";
    const id = searchParams.get("id");
    if (!(archive || inbox) || !id || !/^[1-9]\d{0,18}$/.test(id)) return [];
    return [{ href, id, archive, account: searchParams.get("account"), generation: searchParams.get("generation") }];
  });
  if (!sources.length) return excerpts;

  const sql = await openReviewDatabase();
  try {
    for (const archive of [true, false]) {
      const batch = sources.filter(source => source.archive === archive);
      if (!batch.length) continue;
      const ids = batch.map(source => source.id);
      const plain = archive ? "m.text" : "m.text_content";
      const html = archive ? "m.html" : "m.html_content";
      const rows = await select<SourceRow>(sql,
        `SELECT CAST(m.id AS CHAR) id, CAST(b.id AS CHAR) account, b.archive_generation generation,
           m.subject, ${archive ? "m.sender" : "m.from_address"} sender, ${archive ? "m.occurred_at" : "m.received_at"} at,
           LEFT(${plain},1500) plain, CASE WHEN NULLIF(TRIM(${plain}),'') IS NULL THEN LEFT(${html},10000) END html
         FROM ${archive ? "mail_folder_messages" : "mail_messages"} m
         JOIN mail_accounts b ON b.id=m.account_id AND b.user_id=m.user_id AND b.deleted_at IS NULL
         WHERE m.user_id=? AND ${archive ? "m.connection_version=b.archive_generation" : currentInbox}
           AND m.id IN (${ids.map(() => "?").join(",")})`,
        [String(userId), ...ids]
      );
      const byId = new Map(rows.map(row => [row.id, row]));
      for (const source of batch) {
        const row = byId.get(source.id);
        if (!row || (!archive && (row.account !== source.account || String(row.generation) !== source.generation))) continue;
        const text = row.plain?.trim() || convert(row.html || "", {
          wordwrap: false, selectors: [{ selector: "img", format: "skip" }]
        }).trim();
        excerpts.set(source.href, {
          subject: row.subject, sender: row.sender, at: row.at,
          text: text.length > 1000 ? text.slice(0, 1000) + "…" : text,
        });
      }
    }
    return excerpts;
  } finally {
    await sql.end();
  }
}
