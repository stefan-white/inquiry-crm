import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { intakeVersion } from "./classify";
import { currentInbox, operationsStore, setting } from "./store";
import { noticeGuidance } from "./notice-guidance";

// Only inspect text for unresolved rows. Keep the account and current-inbox
// tests on the second read, and never return the raw text to the list.
export async function coverageNotices(userId:bigint, ids:bigint[]) {
  const result=new Map<bigint,NonNullable<ReturnType<typeof noticeGuidance>>>();
  for(let start=0;start<ids.length;start+=200){
    const batch=ids.slice(start,start+200);
    const rows=await prisma.$queryRaw<{id:bigint;fromAddress:string;subject:string|null;textContent:string|null}[]>`
      SELECT m.id,m.from_address fromAddress,m.subject,LEFT(m.text_content,32001) textContent
      FROM mail_messages m JOIN mail_accounts b ON b.id=m.account_id AND b.user_id=m.user_id
        AND b.status=1 AND b.deleted_at IS NULL
      WHERE m.user_id=${userId} AND m.id IN (${Prisma.join(batch)}) AND ${Prisma.raw(currentInbox)}
        AND (LOWER(TRIM(m.from_address)) IN ('postmaster@staff.example.invalid','notice@qiye.163.com',
          'notifications-noreply@linkedin.com','messages-noreply@linkedin.com','mianfei@qiye.163.com','cservice@f.made-in-china.com')
          OR m.subject LIKE '%LinkedIn%发票/订单%')`;
    for(const row of rows){
      const hint=noticeGuidance(row);
      if(hint)result.set(row.id,hint);
    }
  }
  return result;
}

export const coverageLabels = {
  missing: "缺收件归档",
  variant: "标识格式差异",
  shortened: "主题疑似截短",
  conflict: "原件信息待核",
  unknown: "缺有效 UID",
};
type Reason = keyof typeof coverageLabels;
type Item = {
  id: bigint; box: bigint; generation: number; email: string; uid: number; title: string | null;
  at: Date; archive: bigint | null; exact: number; variant: number; same: number; shortened: number;
  sameEnvelope: number; validity: bigint | null; multiplicity: bigint;
};

export function coverageReason(row: Item): Reason | null {
  if (!row.uid || !row.validity) return "unknown";
  if (!row.archive) return "missing";
  if (!row.sameEnvelope) return "conflict";
  if (row.variant && row.same && Number(row.multiplicity) === 2) return "variant";
  if (!row.exact) return "conflict";
  if (!row.same) return row.shortened ? "shortened" : "conflict";
  return null;
}

// Reconcile inside one user's current binding and INBOX validity. The second
// stored rendering stays independently accessible. Do not infer a merge, a
// task, or a lost message from an alias or from a missing folder record.
export async function readInboxCoverage(userId: bigint) {
  const rows = await prisma.$queryRaw<Item[]>`
    WITH candidates AS (
      SELECT m.id,b.id box,b.archive_generation generation,b.email,m.uid,b.uid_validity validity,
        LEFT(m.subject,160) title,COALESCE(m.delivery_at,m.received_at) at,a.id archive,
        BINARY a.message_id=BINARY m.message_id AS exact,
        (BINARY CONCAT('<',a.message_id,'>')=BINARY m.message_id AND
          a.message_id REGEXP '^[^<>[:space:]]+$') AS variant,
        BINARY a.subject=BINARY m.subject AS same,
        CHAR_LENGTH(a.subject)=512 AND CHAR_LENGTH(m.subject)>512 AND
          BINARY LEFT(m.subject,512)=BINARY a.subject AS shortened,
        (BINARY LOWER(TRIM(a.sender))=BINARY LOWER(TRIM(m.from_address)) AND a.occurred_at=m.received_at) AS sameEnvelope,
        COUNT(*) OVER (PARTITION BY b.id,m.uid) AS multiplicity
      FROM mail_accounts b JOIN mail_messages m ON m.account_id=b.id AND m.user_id=b.user_id
      LEFT JOIN mail_folder_messages a ON a.account_id=b.id AND a.user_id=b.user_id
        AND a.connection_version=b.archive_generation AND a.kind='inbox' AND BINARY a.folder='INBOX'
        AND a.folder_key=SHA2('INBOX',256) AND a.validity=b.uid_validity AND a.uid=m.uid AND m.uid>0
      WHERE b.user_id=${userId} AND b.status=1 AND b.deleted_at IS NULL AND ${Prisma.raw(currentInbox)}
    )
    SELECT * FROM candidates WHERE archive IS NULL OR NOT COALESCE(exact AND same AND sameEnvelope,0) OR multiplicity>1
    ORDER BY at DESC,id DESC`;
  const sameUid = Map.groupBy(rows, row => String(row.box)+"/"+row.uid);
  const items = rows.flatMap(row => {
    const related = sameUid.get(String(row.box)+"/"+row.uid) ?? [];
    let reason = coverageReason(row);
    const twin = related.find(other=>other.id!==row.id && other.archive===row.archive && other.exact && other.same && other.sameEnvelope);
    if (reason==="variant" && !twin) reason="conflict";
    if (!reason) return [];
    return [{ ...row, reason, twin: reason==="variant" ? twin?.id : undefined }];
  });
  // Report only the projection's actual state. Never infer a shared key from
  // the wrapping, or disclose a source that wasn't already visible above.
  const index = items.some(row=>row.twin) ? operationsStore(true) : null;
  try {
    const ready = index && setting(index,"projection")===intakeVersion &&
      setting(index,"ready") && setting(index,"ready")===setting(index,"scope");
    const joined = ready && index ? index.prepare(
      "SELECT INSTR(m.stamp,'verified-render-v1')>0 AS verified FROM sources m JOIN sources p ON p.src='inbox' AND p.id=? " +
      "JOIN sources a ON a.src='archive' AND a.id=? WHERE m.src='inbox' AND m.id=? " +
      "AND m.box=? AND p.box=m.box AND a.box=m.box AND m.mkey<>'' AND p.mkey=m.mkey AND a.mkey=m.mkey " +
      "AND CAST(json_extract(m.stamp,'$[2]') AS TEXT)=? AND CAST(json_extract(a.stamp,'$[2]') AS TEXT)=? " +
      "AND CAST(json_extract(p.stamp,'$[2]') AS TEXT)=?"
    ) : null;
    return items.map(row=>{
      if (!row.twin || !row.archive || !joined) return {...row,grouped:null,verified:false};
      const version = String(row.generation);
      const entry = joined.get(row.twin,row.archive,row.id,String(row.box),version,version,version);
      return {...row,grouped:Boolean(entry),verified:Boolean(entry?.verified)};
    });
  } finally {
    index?.close();
  }
}
