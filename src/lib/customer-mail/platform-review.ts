import type { TeamUserContext } from "@/lib/team-permissions";
import { intakeVersion } from "./classify";
import { publicMailboxes } from "./identity";
import { PLATFORM_PROMPT_VERSION, PROMPT_VERSION } from "./inquiry-ai-store";
import { platformCandidates } from "./platform-mail";
import { receiptGroups } from "./platform-receipt";
import { readManualReviews } from "./reviewed-inquiries";
import { currentInbox, operationsStore, openReviewDatabase, select, setting, visibleEvidence } from "./store";
import { shanghaiDay } from "./inquiry-calendar";

type Notice = { at: string; source: string; subject: string; href: string; category: string; summary: boolean; quota: boolean };

export function reviewDay(value: unknown, now = new Date()) {
  const today = shanghaiDay(now);
  if (typeof value !== "string" || !/^20\d\d-\d\d-\d\d$/.test(value) || value > today) return today;
  const start = new Date(value + "T00:00:00+08:00");
  return Number.isFinite(+start) && shanghaiDay(start) === value ? value : today;
}

export async function platformDayDetails(context: TeamUserContext, day: string) {
  const start = new Date(day + "T00:00:00+08:00");
  return readNotices(context, start, new Date(+start + 86400000), true);
}

// Include current, unanalysed notifications as well as historical decisions.
// Check the actual binding before exposing an original link, including after a rebind.
export async function platformEventsForDay(context: TeamUserContext, day: string) {
  if (!context.isCompanyManager) return [];
  const sql = await openReviewDatabase().catch(()=>null);
  if (!sql) return null;
  try {
    await sql.query("START TRANSACTION READ ONLY, WITH CONSISTENT SNAPSHOT");
    const owner = String(context.userId);
    const boxes = await select<{id:string; generation:number}>(sql,
      "SELECT CAST(id AS CHAR) id,archive_generation generation FROM mail_accounts WHERE user_id=? AND status=1 AND deleted_at IS NULL",[owner]);
    const start = new Date(day+"T00:00:00+08:00");
    const rows = await platformCandidates(sql,owner,start.toISOString(),new Date(+start+86400000));
    const manual = (await readManualReviews(owner)).mail;
    return receiptGroups(rows,r=>r.proof,r=>r.box).flatMap(group=>{
      const first=group[0],event=first.event;
      if (!event || group.some(row=>row.event?.kind!==event.kind || row.event.orderId!==event.orderId ||
          manual.has(row.seal) || (row.alternateSeal && manual.has(row.alternateSeal)))) return [];
      const originals=group.flatMap(row=>{
        const box = boxes.find(item=>item.id===row.box);
        if (!box) return [];
        const href = row.src==="archive" ? "/dashboard/mail/archive?id="+row.id :
          "/dashboard/mail/evidence?"+new URLSearchParams({source:row.src,id:row.id,account:row.box,generation:String(box.generation)});
        return [{href,id:row.id}];
      });
      if(originals.length!==group.length)return [];
      return [{...event,originals,at:first.at,source:first.source,subject:first.subject}];
    });
  } catch {
    return null;
  } finally {
    await sql.end();
  }
}

export async function platformReviewDay(context: TeamUserContext, day: string) {
  const rows = await platformDayDetails(context, day);
  return rows?.filter(row => !row.quota) ?? null;
}

// Read-only. A platform sender identifies the channel and never identifies an individual buyer.
export async function readPlatformReview(context: TeamUserContext, start: Date, end: Date): Promise<Notice[] | null> {
  return readNotices(context, start, end, false);
}

async function readNotices(context: TeamUserContext, start: Date, end: Date, includeQuota: boolean): Promise<Notice[] | null> {
  if (!context.isCompanyManager) return [];
  const owner = String(context.userId);
  if (!(end > start) || +end - +start > 86400000) return null;
  const sql = await openReviewDatabase().catch(() => null);
  if (!sql) return null;
  let store: ReturnType<typeof operationsStore> = null;
  try {
    await sql.query("START TRANSACTION READ ONLY, WITH CONSISTENT SNAPSHOT");
    const boxes = await select<{ id: string; generation: number; email: string }>(sql,
      "SELECT CAST(id AS CHAR) id, archive_generation generation, LOWER(TRIM(email)) email FROM mail_accounts " +
      "WHERE user_id=? AND status=1 AND deleted_at IS NULL", [owner]);
    if (!boxes.some(box => publicMailboxes().has(box.email))) return [];
    const notices = (await platformCandidates(sql, owner, start.toISOString(), end))
      .filter(row => (!row.template.excluded || (includeQuota && row.quota)) && boxes.some(box => box.id === row.box));
    if (!notices.length) return [];
    store = operationsStore(true);
    if (!store || setting(store, "projection") !== intakeVersion) return null;
    const manual = await readManualReviews(owner);
    const known = new Set([...manual.mail.values()].map(item => item.mkey));
    const boxIds = JSON.stringify(boxes.map(box => box.id));
    const covered = store.prepare("SELECT 1 FROM evidence e JOIN sources s ON s.src=e.src AND s.id=e.id " +
      "WHERE e.mkey=? AND s.box IN (SELECT value FROM json_each(?)) AND json_extract(e.data,'$.buyerRequest') IS NOT NULL AND " +
      visibleEvidence + " LIMIT 1");
    for (let offset = 0; offset < notices.length; offset += 250) {
      const ids = notices.slice(offset, offset + 250).flatMap(item => item.alternateKey ? [item.mkey,item.alternateKey] : [item.mkey]);
      const slots = ids.map(() => "?").join(",");
      const handling = await select<{ mkey: string }>(sql,
        `SELECT mkey FROM inquiry_ai_decisions WHERE user_id=? AND prompt_version IN (?,?) AND mkey IN (${slots})
         UNION ALL SELECT q.mkey FROM inquiry_ai_queue q JOIN mail_accounts b ON b.id=q.account_id AND b.user_id=q.user_id
           AND b.archive_generation=q.generation AND b.deleted_at IS NULL AND b.status=1
         WHERE q.user_id=? AND q.prompt_version=? AND q.mkey IN (${slots})
           AND ((q.source='inbox' AND EXISTS (SELECT 1 FROM mail_messages m WHERE m.id=q.source_id AND m.user_id=b.user_id
             AND m.account_id=b.id AND ${currentInbox})) OR
             (q.source='archive' AND EXISTS (SELECT 1 FROM mail_folder_messages a WHERE a.id=q.source_id AND a.user_id=b.user_id
             AND a.account_id=b.id AND a.connection_version=b.archive_generation)))`,
        [owner, PROMPT_VERSION, PLATFORM_PROMPT_VERSION, ...ids, owner, PLATFORM_PROMPT_VERSION, ...ids]);
      for (const row of handling) known.add(row.mkey);
    }
    return notices.flatMap(row => {
      if (known.has(row.mkey) || (row.alternateKey && known.has(row.alternateKey)) || covered.get(row.mkey, boxIds)) return [];
      const box = boxes.find(item => item.id === row.box)!;
      const href = row.src === "archive" ? "/dashboard/mail/archive?id=" + row.id :
        "/dashboard/mail/evidence?" + new URLSearchParams({ source: row.src, id: row.id, account: row.box, generation: String(box.generation) });
      return [{ at: row.at, source: row.source, subject: row.subject || "平台通知", href,
        category: row.template.name, summary: row.summary, quota: row.quota }];
    });
  } catch {
    return null;
  } finally {
    store?.close();
    try { await sql.rollback(); } finally { await sql.end(); }
  }
}
