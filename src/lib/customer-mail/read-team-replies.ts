import "server-only";
import type { TeamUserContext } from "@/lib/team-permissions";
import { reviewChannels } from "./identity";
import { bindingSql, openReviewDatabase, readReviewUsers, select } from "./store";
import { type Letter, relay, teamReplies, topic, upstream } from "./team-replies";
import type { ReviewBox } from "./types";

export async function readTeamReplies(context: TeamUserContext) {
  if (!context.isCompanyManager) return null;
  const db = await openReviewDatabase();
  try {
    await db.query("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY");
    const boxes = await select<ReviewBox>(db, bindingSql.replace("WHERE b.deleted_at", "WHERE b.status=1 AND b.deleted_at"));
    const channels = reviewChannels(boxes, await readReviewUsers(db));
    const uid = String(context.userId);
    if (!boxes.some(b => b.uid === uid && channels.publicBoxes.has(b.email))) return null;
    const scope = ` FROM mail_folder_messages a JOIN mail_accounts b ON b.id=a.account_id AND b.user_id=a.user_id
      AND b.archive_generation=a.connection_version AND b.status=1 AND b.deleted_at IS NULL
      WHERE a.user_id=? AND a.kind IN ('inbox','sent') AND a.message_id IS NOT NULL AND a.occurred_at IS NOT NULL`;
    const raw = await select<Omit<Letter, "cc"> & { cc:string | number | null }>(db, `SELECT CAST(a.id AS CHAR) id,CAST(b.id AS CHAR) box,
      LOWER(TRIM(b.email)) mailbox,a.kind,a.occurred_at at,LOWER(TRIM(a.sender)) sender,a.message_id mid,
      COALESCE(a.subject,'') subject, '' body, JSON_LENGTH(a.recipients,'$.cc') cc,
      IF(JSON_LENGTH(a.recipients,'$.to')=1,LOWER(TRIM(JSON_UNQUOTE(JSON_EXTRACT(a.recipients,'$.to[0].address')))),'') recipient,
      COALESCE(JSON_UNQUOTE(JSON_EXTRACT(a.recipients,'$.inReplyTo')),'') parent` + scope +
      " AND JSON_LENGTH(a.recipients,'$.to')>=1", [uid]);
    const headers: Letter[] = raw.map(x => ({ ...x, cc:Number(x.cc ?? -1) }));
    const topics = new Set(headers.filter(x => relay(x, channels)).map(x => topic(x.subject)));
    const shared = new Set(headers.filter(x => upstream(x, channels) && topics.has(topic(x.subject))).map(x => topic(x.subject)));
    const candidates = headers.filter(x => shared.has(topic(x.subject)));
    const byId = new Map(candidates.map(x => [x.id, x]));
    for (let i=0; i<candidates.length; i+=100) {
      const ids = candidates.slice(i, i+100).map(x => x.id);
      const rows = await select<{ id:string; body:string; envelope:{ to?:unknown; cc?:unknown; bccCount?:unknown } }>(db,
        "SELECT CAST(a.id AS CHAR) id,a.text body,a.recipients envelope" + scope +
        " AND CHAR_LENGTH(a.text)<=64000 AND a.id IN (" + ids.map(() => "?").join(",") + ")", [uid,...ids]);
      for (const row of rows) {
        const letter = byId.get(row.id);
        if (!letter || !Array.isArray(row.envelope?.to) || !Array.isArray(row.envelope.cc) || row.envelope.bccCount) continue;
        letter.body = row.body;
        letter.to = row.envelope.to.map(p => String(p?.address ?? "").trim().toLowerCase());
        letter.copied = row.envelope.cc.map(p => String(p?.address ?? "").trim().toLowerCase());
      }
    }
    return teamReplies(candidates, channels);
  } finally {
    await db.end();
  }
}
