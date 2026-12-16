import { Prisma } from "@/generated/prisma/client";
import { emailAddress, externalPeer, forwarded, publicMailboxes, reviewChannels } from "./identity";
import { PROMPT_VERSION } from "./inquiry-ai-store";
import { readMailReviewKeys } from "./reviewed-inquiries";
import type { Inquiry } from "./daily";
import { retainForwardOriginal } from "./operator-forwards";

export type OriginalTask = {
  task: bigint; inbox: bigint; box: bigint; generation: number; peer: string; mid: string;
  sent: Date; received: Date; subject: string; fingerprint: string; untouched: number | bigint;
};
export type RequestPair = { first: OriginalTask; copy: OriginalTask };

// The two delivery clocks must agree on order, date and the 09:00 reporting window.
// A manually handled second task cannot disappear even when the buyer repeats the text.
function sameWindow(left: Date, right: Date) {
  const gap = +right - +left;
  return gap >= 0 && gap <= 60000 && [480, -40].every(offset =>
    Math.floor((+left + offset*60000)/86400000) === Math.floor((+right + offset*60000)/86400000));
}

export function groupRepeatedRequests(rows: OriginalTask[]) {
  const pairs: RequestPair[] = [];
  const channels = reviewChannels([],[]);
  for (const group of Map.groupBy(rows, row => row.fingerprint).values()) {
    if (group.length !== 2) continue;
    const [first,copy] = group.sort((a,b) => +a.received-+b.received || +a.sent-+b.sent || (a.task<b.task?-1:1));
    if (!copy.untouched || first.task===copy.task || first.inbox===copy.inbox || first.mid===copy.mid ||
        first.peer!==copy.peer || first.box!==copy.box || first.generation!==copy.generation ||
        !externalPeer(first.peer,channels) || !group.every(row=>/^<[^<>\s@]+@[^<>\s@]+>$/.test(row.mid)) ||
        !first.subject.trim() || first.subject!==copy.subject || forwarded.test(first.subject) ||
        /^(?:re|aw|sv|ynt|回复|答复)\s*[:：]/i.test(first.subject.trimStart()) ||
        !sameWindow(first.sent,copy.sent) || !sameWindow(first.received,copy.received)) continue;
    pairs.push({first,copy});
  }
  return pairs;
}

// Recompute from the viewer's current physical originals. No task or evidence is
// deleted. An edited source, changed binding or independent decision breaks the link.
export async function repeatedRequests(db: Pick<Prisma.TransactionClient,"$queryRaw">, owner: bigint) {
  const boxes=[...publicMailboxes()];
  if (!boxes.length) return [];
  const rows=await db.$queryRaw<(OriginalTask & {seal:string; mkey:string})[]>`
    SELECT t.id task,m.id inbox,b.id box,b.archive_generation generation,m.message_id mid,t.peer,
      m.received_at sent,m.delivery_at received,m.subject,d.seal,d.mkey,
      SHA2(CAST(JSON_ARRAY(b.id,b.archive_generation,m.customer_id,m.from_address,m.from_name,m.to_address,m.cc_address,
        m.subject,m.text_content,m.html_content) AS CHAR),256) fingerprint,
      (t.basis='运营公共收件' AND t.assignee_id IS NULL AND t.assigned_at IS NULL AND t.assigned_by IS NULL
       AND t.accepted_at IS NULL AND t.contacted_at IS NULL AND t.done_at IS NULL AND t.done_by IS NULL
       AND t.followed_at IS NULL AND t.next_at IS NULL AND t.note IS NULL AND t.brief IS NULL
       AND t.contact_method IS NULL AND t.next_step IS NULL AND t.followup_note IS NULL
       AND NOT EXISTS (SELECT 1 FROM sales_matters s WHERE s.legacy_task_id=t.id)
       AND NOT EXISTS (SELECT 1 FROM first_contact_customer_deadlines c WHERE c.task_id=t.id)
       AND NOT EXISTS (SELECT 1 FROM first_contact_mail_supplements l WHERE l.task_id=t.id)
       AND NOT EXISTS (SELECT 1 FROM operator_forward_receipts f WHERE f.task_id=t.id)) untouched
    FROM first_contact_tasks t
    JOIN inquiry_mail_events e ON e.id=t.anchor_id AND e.user_id=t.source_user_id AND e.type='inquiry'
      AND e.archive_id IS NULL AND BINARY e.peer=BINARY t.peer
    JOIN mail_accounts b ON b.id=e.account_id AND b.user_id=e.user_id AND b.archive_generation=e.generation
      AND b.status=1 AND b.deleted_at IS NULL AND LOWER(TRIM(b.email)) IN (${Prisma.join(boxes)})
    JOIN mail_messages m ON m.id=t.source_message_id AND m.account_id=b.id AND m.user_id=b.user_id
      AND m.deleted_at IS NULL AND m.source_archive_generation=b.archive_generation
      AND m.received_at=e.occurred_at AND m.delivery_at IS NOT NULL AND m.delivery_at<=UTC_TIMESTAMP(3)
      AND BINARY LOWER(TRIM(m.from_address))=BINARY t.peer AND JSON_LENGTH(m.to_address)=1
      AND BINARY LOWER(TRIM(m.to_address->>'$[0].address'))=BINARY LOWER(TRIM(b.email)) AND JSON_LENGTH(m.cc_address)=0
      AND m.attachment_count=0 AND (m.attachment_details IS NULL OR JSON_LENGTH(m.attachment_details)=0)
      AND m.is_thread_reply=FALSE AND CHAR_LENGTH(TRIM(m.text_content)) BETWEEN 128 AND 12000
      AND CHAR_LENGTH(COALESCE(m.html_content,''))<=48000
    JOIN inquiry_ai_decisions d ON d.user_id=b.user_id AND d.account_id=b.id AND d.src='inbox'
      AND d.source_id=m.id AND d.prompt_version=${PROMPT_VERSION} AND d.verdict='inquiry' AND BINARY d.peer=BINARY t.peer
    WHERE t.source_user_id=${owner} AND t.website_lead_id IS NULL AND BINARY t.lane=BINARY LOWER(TRIM(b.email))
      AND NOT EXISTS (SELECT 1 FROM mail_rule_reviews r WHERE r.user_id=m.user_id AND r.message_id=m.id
        AND JSON_CONTAINS(r.hit_rules,'"manual_spam"')=1)`;
  if (rows.length<2) return [];
  const reviewed = new Set((await readMailReviewKeys(owner)).map(rule=>rule.seal+"/"+rule.mkey));
  const manual = new Set(rows.filter(r=>reviewed.has(r.seal+"/"+r.mkey)).map(r=>r.task));
  return groupRepeatedRequests(rows).filter(({first,copy})=>!manual.has(first.task)&&!manual.has(copy.task));
}

export function copyHref(row: OriginalTask) {
  return "/dashboard/mail/evidence?"+new URLSearchParams({source:"inbox",id:String(row.inbox),
    account:String(row.box),generation:String(row.generation)});
}

export function combineRepeatedRequests<T extends Inquiry>(items:T[],pairs:RequestPair[]) {
  if (!pairs.length) return items;
  const bySource=Map.groupBy(items,item=>item.href);
  const removed=new Set<T>();
  function lookup(row:OriginalTask) {
    const matches=bySource.get(copyHref(row));
    if (matches?.length!==1) return;
    const item=matches[0];
    if (item.kind==="邮件询盘" && item.source==="客户直接来信" && item.decidedBy==="ai" &&
        item.originalMessageId===row.mid && emailAddress(item.originalSender||"")===row.peer &&
        item.peer===row.peer && item.originalSubject===row.subject) return item;
  }
  for(const {first,copy} of pairs) {
    const a=lookup(first),b=lookup(copy);
    if(!a||!b) continue;
    a.repeatOriginal={id:String(copy.inbox),href:b.href};
    retainForwardOriginal(a,b);
    removed.add(b);
  }
  return items.filter(item=>!removed.has(item));
}
