import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { bindingRows, salesMailBindings } from "@/lib/customers/sales-mail";
import type { TeamUserContext } from "@/lib/team-permissions";
import { emailAddress, publicMailboxes } from "./identity";
import { currentInbox } from "./store";
import { oldFormSubject, verifiedSitePeer, websiteSubject } from "./site-forward-origin";
import { quotedSiteBody, siteIdentifier } from "./site-quoted-reply";

type Proof = {
  forwardMid: string;
  recipients: unknown;
  archive: bigint; seller: bigint; operator: bigint; sellerBox: string; personal: bigint; inbox: bigint;
  mailbox: string; account: bigint; generation: number; subject: string; text: string; html: string; sentAt: Date; hasReply: number;
};
type Source = { id: bigint; account: bigint; subject: string; text: string; html: string; receivedAt: Date;
  submittedAt: Date; sender: string; recipient: string };

// Keep the operator's source and the salesperson's copy private to their
// respective bindings. These proofs are for display only, never for assignment.
export async function verifiedSiteForwards(context: TeamUserContext, personalInbox?: bigint, participants = false) {
  const publicBoxes = [...publicMailboxes()];
  const sales = personalInbox !== undefined;
  if (!publicBoxes.length || (sales ? context.teamRole !== "sales" : !context.isCompanyManager)) return [];
  const lanes = (await salesMailBindings(prisma)).filter(lane => lane.salespersonId === lane.custodianId &&
    (!sales || (lane.salespersonId === context.userId && lane.email === emailAddress(context.email))));
  if (!lanes.length) return [];
  const forwards = await prisma.$queryRaw<Proof[]>`
    WITH lanes AS (${bindingRows(lanes)})
    SELECT f.id archive,f.user_id operator,LOWER(TRIM(op.email)) mailbox,op.id account,op.archive_generation generation,
      b.id personal,m.id inbox,b.user_id seller,LOWER(TRIM(b.email)) sellerBox,
      f.message_id forwardMid,f.subject,f.text,f.html,f.recipients,f.occurred_at sentAt,
      EXISTS (SELECT 1 FROM mail_folder_messages r WHERE r.account_id=b.id AND r.user_id=b.user_id
        AND r.kind='sent' AND r.connection_version=b.archive_generation
        AND r.reply_header_key=CONVERT(SHA2(f.message_id,256) USING ascii) COLLATE ascii_bin
        AND BINARY TRIM(r.recipients->>'$.inReplyTo')=BINARY f.message_id) hasReply
    FROM lanes l
    JOIN mail_accounts b ON b.id=l.account_id AND b.user_id=l.custodian AND b.archive_generation=l.generation
      AND b.deleted_at IS NULL AND b.status=1
    JOIN mail_messages m ON m.account_id=b.id AND m.user_id=b.user_id
      AND LOWER(TRIM(m.from_address)) IN (${Prisma.join(publicBoxes)})
      AND (m.subject LIKE '%New EXAMPLE %' OR m.subject LIKE '%New message from &quot;汽车专业生产线设备供应商-示例智能&quot;'
        OR m.subject LIKE '%New EXAMPLE website inquiry' OR m.subject LIKE '%example "%"')
      AND ${Prisma.raw(currentInbox)}
    JOIN mail_folder_messages c ON c.account_id=b.id AND c.user_id=b.user_id AND c.connection_version=b.archive_generation
      AND c.kind='inbox' AND c.occurred_at=m.received_at AND BINARY c.message_id=BINARY m.message_id
      AND BINARY c.sender=BINARY m.from_address AND BINARY c.subject=BINARY m.subject
      AND BINARY c.text=BINARY m.text_content AND BINARY c.html=BINARY m.html_content
    JOIN mail_accounts op ON op.status=1 AND op.deleted_at IS NULL AND BINARY LOWER(TRIM(op.email))=BINARY LOWER(TRIM(m.from_address))
    JOIN users keeper ON keeper.id=op.user_id AND keeper.role='user' AND keeper.team_role IN ('owner','admin')
      AND keeper.status=1 AND keeper.deleted_at IS NULL
    JOIN mail_folder_messages f ON f.user_id=op.user_id AND f.account_id=op.id AND f.connection_version=op.archive_generation
      AND f.kind='sent' AND f.occurred_at=c.occurred_at AND BINARY f.message_id=BINARY c.message_id
      AND BINARY f.sender=BINARY c.sender AND BINARY f.subject=BINARY c.subject
      AND BINARY f.text=BINARY c.text AND BINARY f.html=BINARY c.html
    WHERE ${participants ? Prisma.sql`f.recipients->'$.to' <=> c.recipients->'$.to' AND f.recipients->'$.cc' <=> c.recipients->'$.cc'` :
      Prisma.sql`JSON_LENGTH(f.recipients->'$.to')=1
      AND BINARY LOWER(TRIM(f.recipients->>'$.to[0].address'))=BINARY LOWER(TRIM(b.email))
      AND JSON_LENGTH(c.recipients->'$.to')=1
      AND BINARY LOWER(TRIM(c.recipients->>'$.to[0].address'))=BINARY LOWER(TRIM(b.email))`}
      AND f.occurred_at<=UTC_TIMESTAMP(3)
      ${sales ? Prisma.sql`AND m.id=${personalInbox} AND b.user_id=${context.userId}` : Prisma.sql`AND op.user_id=${context.userId}`}
    ORDER BY f.occurred_at DESC,f.id DESC`;
  const roots = [...Map.groupBy(forwards, f => f.inbox).values()].flatMap(group =>
    group.length === 1 && websiteSubject.test(group[0].subject) ? group : []);
  if (!roots.length) return [];
  const sources: Source[] = [];
  const subjects = [...new Set(roots.map(row => row.subject.match(websiteSubject)![1]))];
  const boxes = [...new Set(roots.map(row => row.account))];
  for (let i = 0; i < subjects.length; i += 100) {
    sources.push(...await prisma.$queryRaw<Source[]>`
      SELECT m.id,b.id account,m.subject,m.text_content text,m.html_content html,
        m.received_at submittedAt,LOWER(TRIM(m.from_address)) sender,LOWER(TRIM(m.to_address->>'$[0].address')) recipient,
        COALESCE(m.delivery_at,m.received_at) receivedAt
      FROM mail_messages m JOIN mail_accounts b ON b.id=m.account_id AND b.user_id=m.user_id
        AND b.status=1 AND b.deleted_at IS NULL
      WHERE b.id IN (${Prisma.join(boxes)}) AND (
        (m.from_address='inquiry@send.primary.example.invalid' AND m.subject<>${oldFormSubject} AND m.subject<>'New EXAMPLE website inquiry') OR
        (m.from_address IN ('inquiry@send.primary.example.invalid','relay-one@forms.example.invalid')
          AND (m.subject='New EXAMPLE website inquiry' OR m.subject LIKE 'example "%"')
          AND JSON_LENGTH(m.to_address)=1 AND JSON_LENGTH(m.cc_address)=0) OR
        (m.subject=${oldFormSubject} AND m.from_address='info@primary.example.invalid' AND LOWER(TRIM(b.email))='info@primary.example.invalid'
          AND JSON_LENGTH(m.to_address)=1 AND JSON_LENGTH(m.cc_address)=0))
        AND m.subject IN (${Prisma.join(subjects.slice(i,i+100))}) AND ${Prisma.raw(currentInbox)}
        AND NOT EXISTS (SELECT 1 FROM mail_rule_reviews r WHERE r.user_id=m.user_id AND r.message_id=m.id
          AND JSON_CONTAINS(r.hit_rules,'"manual_spam"')=1)`);
  }
  const bySubject = Map.groupBy(sources, source => source.subject);
  const verified = roots.flatMap(row => {
    const matches = (bySubject.get(row.subject.match(websiteSubject)![1]) ?? []).flatMap(source => {
      if (source.account !== row.account || source.receivedAt > row.sentAt) return [];
      const peer = verifiedSitePeer(row, source, row.mailbox);
      if (!peer || peer === row.sellerBox) return [];
      return [{ peer, sellerId: String(row.seller), archiveId: String(row.archive), inboxId: row.inbox,
        quoted: [] as QuotedReply[], forwardMid:row.forwardMid,
        personal: row.personal, operator: row.operator, seller: row.sellerBox, sentAt: row.sentAt, subject: source.subject,
        hasReply: !!row.hasReply,
        receivedAt: source.receivedAt, sourceId: source.id, account: row.account, generation: row.generation }];
    });
    return matches.length === 1 ? matches : [];
  });
  const byInbox = new Map(roots.map(row=>[row.inbox,row]));
  const targets = verified.flatMap(proof=>{
    const root = byInbox.get(proof.inboxId)!;
    const lead = proof.subject===oldFormSubject ? null : siteIdentifier(root.text);
    return lead ? [{root,lead,proof}] : [];
  });
  for (let i=0;i<targets.length;i+=32) {
    const batch = targets.slice(i,i+32);
    const inputs = Prisma.join(batch.map(({root,lead,proof})=>Prisma.sql`
      SELECT ${root.inbox} inbox,${root.personal} account,${root.seller} seller,${root.sentAt} sent,
        ${root.sellerBox} mailbox,${proof.peer} buyer,${lead} lead_id`)," UNION ALL ");
    const rows = await prisma.$queryRaw<(QuotedReply & {inbox:bigint})[]>`
      WITH targets AS (${inputs})
      SELECT t.inbox,a.id,a.message_id messageId,a.sender,a.subject,a.text body,a.recipients,
        COALESCE(a.mailbox_at,a.occurred_at) at,a.mailbox_at mailboxAt,a.attachment_count attachmentCount
      FROM targets t JOIN mail_accounts b ON b.id=t.account AND b.user_id=t.seller AND b.status=1 AND b.deleted_at IS NULL
        AND BINARY LOWER(TRIM(b.email))=BINARY t.mailbox
      JOIN mail_folder_messages a ON a.account_id=b.id AND a.user_id=b.user_id AND a.connection_version=b.archive_generation
        AND a.kind='sent' AND COALESCE(a.mailbox_at,a.occurred_at) BETWEEN t.sent AND UTC_TIMESTAMP(3)
        AND BINARY LOWER(TRIM(a.sender))=BINARY t.mailbox
        AND BINARY LOWER(TRIM(a.recipients->>'$.to[0].address'))=BINARY t.buyer
        AND a.reply_header_key IS NULL AND COALESCE(NULLIF(TRIM(a.recipients->>'$.inReplyTo'),'null'),'')=''
        AND COALESCE(JSON_LENGTH(a.recipients->'$.references'),0)=0
        AND COALESCE(a.recipients->>'$.threadReply','false')='false'
        AND CHAR_LENGTH(a.text)<=12000 AND LOCATE(BINARY t.lead_id,BINARY a.text)>0
      WHERE NOT EXISTS (SELECT 1 FROM mail_folder_messages duplicate WHERE duplicate.account_id=b.id
        AND duplicate.user_id=b.user_id AND duplicate.connection_version=b.archive_generation
        AND duplicate.kind='sent' AND duplicate.id<>a.id AND BINARY duplicate.message_id=BINARY a.message_id)
        AND 1=(SELECT COUNT(*) FROM mail_folder_messages r WHERE r.account_id=b.id AND r.user_id=b.user_id
          AND r.connection_version=b.archive_generation AND r.kind='inbox' AND r.subject LIKE '%New EXAMPLE inquiry from %'
          AND LOCATE(BINARY t.lead_id,BINARY r.text)>0)
      ORDER BY a.id LIMIT 81`;
    if (rows.length>80) continue;
    for (const row of rows) {
      const target = batch.find(item=>item.root.inbox===row.inbox);
      if (!target) continue;
      const {root,proof}=target;
      const body = quotedSiteBody(root,row.body,proof.peer,row.recipients);
      if (body) {
        proof.quoted.push({...row,body});
        proof.hasReply=true;
      }
    }
  }
  return verified;
}

export type QuotedReply = {
  id: bigint; messageId: string; sender: string; subject: string; body: string; recipients: unknown;
  at: Date; mailboxAt: Date|null; attachmentCount: number|bigint|null;
};
