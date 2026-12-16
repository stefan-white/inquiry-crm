import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { salesMailBindings } from "@/lib/customers/sales-mail";
import type { TeamUserContext } from "@/lib/team-permissions";
import { emailAddress, forwardOrigin, forwarded, publicMailboxes, reviewChannels } from "./identity";
import { verifiedSiteForwards } from "./site-forwards";
import { websiteSubject } from "./site-forward-origin";
import { currentInbox } from "./store";

type Check = { salesperson: bigint; mailbox: string; after: Date; parent: string; peer: string | null };
type Summary = { firstAt: Date | null; lastAt: Date | null; total: bigint; subsequent: bigint; direct: bigint;
  addressed: bigint; copied: bigint; enabled: number; status: string | null; lastRunAt: Date | null };
type Hit = { id: bigint; subject: string; at: Date; direct: number; other: number };

// Match only the selected viewer’s active binding. A manager's access to a
// forwarded subject does not give them the salesperson's personal Sent items.
export async function readSentScope(context: TeamUserContext, request: Check) {
  const managed = context.userId !== request.salesperson;
  if (managed ? !context.isCompanyManager : context.teamRole !== "sales") return null;
  const mailbox = emailAddress(request.mailbox);
  if (!mailbox || (!managed && emailAddress(context.email)!==mailbox)) return null;
  const lanes = (await salesMailBindings(prisma)).filter(l=>l.custodianId===context.userId &&
    l.salespersonId===request.salesperson && l.email===mailbox);
  if (lanes.length !== 1) return null;
  const lane=lanes[0];
  const peer = emailAddress(request.peer ?? "");
  const identifiable = !!peer && peer!==mailbox && !publicMailboxes().has(peer);
  const at=Prisma.sql`COALESCE(a.mailbox_at,a.occurred_at)`;
  const later=Prisma.sql`${at}>=${request.after}`;
  const direct=Prisma.sql`BINARY TRIM(a.recipients->>'$.inReplyTo')=BINARY ${request.parent}`;
  const toPeer=identifiable ? Prisma.sql`JSON_CONTAINS(LOWER(a.recipients->'$.to[*].address'),JSON_QUOTE(${peer}))=1` : Prisma.sql`FALSE`;
  const ccPeer=identifiable ? Prisma.sql`JSON_CONTAINS(LOWER(a.recipients->'$.cc[*].address'),JSON_QUOTE(${peer}))=1` : Prisma.sql`FALSE`;
  const active=Prisma.sql`b.id=${lane.accountId} AND b.user_id=${context.userId} AND b.archive_generation=${Number(lane.generation)}
    AND b.deleted_at IS NULL AND b.status=1 AND BINARY LOWER(TRIM(b.email))=BINARY ${mailbox}`;
  const sent=Prisma.sql`a.account_id=b.id AND a.user_id=b.user_id AND a.connection_version=b.archive_generation
    AND a.kind='sent' AND BINARY LOWER(TRIM(a.sender))=BINARY ${mailbox} AND ${at}<=UTC_TIMESTAMP(3)`;
  const [summary] = await prisma.$queryRaw<Summary[]>`
    SELECT MIN(${at}) firstAt,MAX(${at}) lastAt,COUNT(DISTINCT BINARY a.message_id) total,
      COUNT(DISTINCT CASE WHEN ${later} THEN BINARY a.message_id END) subsequent,
      COUNT(DISTINCT CASE WHEN ${later} AND ${direct} THEN BINARY a.message_id END) direct,
      COUNT(DISTINCT CASE WHEN ${later} AND ${toPeer} THEN BINARY a.message_id END) addressed,
      COUNT(DISTINCT CASE WHEN ${later} AND ${ccPeer} THEN BINARY a.message_id END) copied,
      MAX(p.enabled) enabled,MAX(p.sent_status) status,MAX(p.last_run_at) lastRunAt
    FROM mail_accounts b LEFT JOIN collection_plans p ON p.account_id=b.id AND p.user_id=b.user_id
      AND p.connection_version=b.connection_version
    LEFT JOIN mail_folder_messages a ON ${sent}
    WHERE ${active} GROUP BY b.id`;
  if (!summary) return null;
  // Same-address mail is a review lead only. No action, assignment, reply,
  // receipt or delivery state may be derived from this query.
  const hits = Number(summary.addressed) ? await prisma.$queryRaw<Hit[]>`
    SELECT MIN(a.id) id,MIN(LEFT(a.subject,160)) subject,MIN(${at}) at,
      MAX(${direct}) direct,MAX(COALESCE(NULLIF(TRIM(a.recipients->>'$.inReplyTo'),'null'),'')<>'') other
    FROM mail_accounts b JOIN mail_folder_messages a ON ${sent}
    WHERE ${active} AND ${later} AND ${toPeer}
    GROUP BY BINARY a.message_id HAVING COUNT(*)=1 ORDER BY at,id LIMIT 5` : [];
  return { managed, identifiable, after:request.after, summary, hits };
}

export async function readPersonalSentScope(context: TeamUserContext, id: bigint) {
  const operators=[...publicMailboxes()];
  if (context.teamRole!=="sales" || !operators.length) return null;
  const [root]=await prisma.$queryRaw<{subject:string;body:string;at:Date;mid:string}[]>`
    SELECT m.subject,LEFT(m.text_content,20000) body,m.received_at at,m.message_id mid
    FROM mail_messages m JOIN mail_accounts b ON b.id=m.account_id AND b.user_id=m.user_id
    WHERE m.id=${id} AND b.user_id=${context.userId} AND b.status=1 AND b.deleted_at IS NULL
      AND BINARY LOWER(TRIM(b.email))=BINARY ${emailAddress(context.email)}
      AND LOWER(TRIM(m.from_address)) IN (${Prisma.join(operators)}) AND ${Prisma.raw(currentInbox)}`;
  if (!root?.subject || !forwarded.test(root.subject) || !root.mid) return null;
  let peer: string|null=null;
  if (websiteSubject.test(root.subject)) {
    const forms=await verifiedSiteForwards(context,id,true);
    if (forms.length===1) peer=forms[0].peer;
  } else {
    const origin=forwardOrigin(root.body||"",root.subject,reviewChannels([],[]),true);
    if (origin && !origin.form) peer=origin.peer;
  }
  return readSentScope(context,{salesperson:context.userId,mailbox:context.email,after:root.at,parent:root.mid,peer});
}
