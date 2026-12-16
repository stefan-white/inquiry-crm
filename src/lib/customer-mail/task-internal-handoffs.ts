import { Prisma } from "@/generated/prisma/client";
import { prisma } from "../prisma";
import { emailAddress, externalPeer, publicMailboxes, reviewChannels } from "./identity";
import { internalHandoff, type HandoffMail } from "./internal-handoff";

type Task = {
  id: bigint; peer: string; box: bigint; generation: number; archived: bigint | null;
  assigneeId: bigint | null; websiteId: bigint | null; sourceOwner: bigint;
};
type Step = { at:Date; href:string };
type Notice = {
  checkAssignment:boolean;
  evidence: null | { initial:Step|null; sent:Step; response:Step; recipient:string; twoDays:boolean; covered:boolean };
};
const step = (mail:HandoffMail) => ({at:mail.at,href:`/dashboard/mail/archive?id=${mail.id}`});

// Only inspect the page's already authorized tasks and the current generation of
// their public inbox. A salesperson receives a workflow hint, never private mail.
export async function readInternalHandoffs(tasks:Task[], viewer:bigint, manager:boolean):Promise<Map<bigint,Notice>> {
  const result=new Map<bigint,Notice>();
  const boxes=[...publicMailboxes()];
  const channels=reviewChannels([],[]);
  const eligible=tasks.filter(t=>t.archived && !t.websiteId && externalPeer(emailAddress(t.peer),channels) &&
    (manager ? t.sourceOwner===viewer : t.assigneeId===viewer));
  if (!boxes.length || !eligible.length) return result;
  const anchors=Prisma.join(eligible.map(t=>Prisma.sql`SELECT ${t.id} task,${t.archived} original,
    ${t.box} box,${t.sourceOwner} owner_id,${t.generation} generation,${t.assigneeId} seller,${emailAddress(t.peer)} buyer`)," UNION ALL ");
  const rows=await prisma.$queryRaw<(HandoffMail & { task:bigint; mailbox:string; seller:string|null })[]>`
    WITH anchors AS (${anchors})
    SELECT q.task,b.email mailbox,u.email seller,m.id,m.kind,m.sender,m.subject,m.occurred_at at,
      m.message_id mid,m.recipients,IF(CHAR_LENGTH(m.text)<=48000,m.text,'') text
    FROM anchors q JOIN mail_accounts b ON b.id=q.box AND b.user_id=q.owner_id AND b.archive_generation=q.generation
      AND b.deleted_at IS NULL AND b.status=1 AND LOWER(TRIM(b.email)) IN (${Prisma.join(boxes)})
    LEFT JOIN users u ON u.id=q.seller AND u.deleted_at IS NULL
    JOIN mail_folder_messages a ON a.id=q.original AND a.user_id=b.user_id AND a.account_id=b.id
      AND a.connection_version=b.archive_generation AND a.kind='inbox' AND CHAR_LENGTH(a.subject) BETWEEN 5 AND 500
      AND BINARY LOWER(TRIM(a.sender))=BINARY q.buyer
      AND EXISTS (SELECT 1 FROM mail_folder_messages f
        WHERE f.user_id=b.user_id AND f.account_id=b.id AND f.kind='sent' AND f.connection_version=b.archive_generation
          AND f.occurred_at BETWEEN a.occurred_at AND LEAST(a.occurred_at + INTERVAL 90 DAY,UTC_TIMESTAMP(3))
          AND BINARY RIGHT(TRIM(f.subject),CHAR_LENGTH(TRIM(a.subject)))=BINARY TRIM(a.subject)
          AND BINARY LOWER(TRIM(f.sender))=BINARY LOWER(TRIM(b.email)) LIMIT 1 OFFSET 0)
    JOIN mail_folder_messages m ON m.user_id=b.user_id AND m.account_id=b.id AND m.connection_version=b.archive_generation
      AND m.kind IN ('inbox','sent') AND m.occurred_at BETWEEN a.occurred_at - INTERVAL 90 DAY
        AND LEAST(a.occurred_at + INTERVAL 90 DAY,UTC_TIMESTAMP(3))
      AND (BINARY RIGHT(TRIM(m.subject),CHAR_LENGTH(TRIM(a.subject)))=BINARY TRIM(a.subject)
        OR (m.kind='inbox' AND BINARY m.sender=BINARY a.sender AND m.occurred_at<a.occurred_at
          AND BINARY RIGHT(TRIM(a.subject),CHAR_LENGTH(TRIM(m.subject)))=BINARY TRIM(m.subject)))
    ORDER BY q.task,m.occurred_at,m.id LIMIT 201`;
  if (rows.length>200) {
    if (eligible.length===1) return result;
    const mid=Math.ceil(eligible.length/2);
    for (const half of [eligible.slice(0,mid),eligible.slice(mid)])
      for (const [key,value] of await readInternalHandoffs(half,viewer,manager)) result.set(key,value);
    return result;
  }
  const groups=Map.groupBy(rows,x=>x.task);
  const bound=manager && rows.length ? await prisma.mailAccount.findMany({
    where:{status:1,deletedAt:null},select:{email:true},
  }) : [];
  for (const task of eligible) {
    const group=groups.get(task.id);
    const original=group?.find(x=>x.id===task.archived);
    if (!original || !group) continue;
    const link=internalHandoff(original,original.mailbox,task.peer,group);
    if (!link) continue;
    const checkAssignment=!!task.assigneeId && emailAddress(original.seller || "")!==link.to;
    result.set(task.id,{checkAssignment,evidence:manager ? {
      sent:step(link.sent), response:step(link.response), initial:link.prior ? step(link.prior) : null,
      recipient:link.to, twoDays:link.twoDays, covered:bound.some(x=>emailAddress(x.email)===link.to),
    } : null});
  }
  return result;
}
