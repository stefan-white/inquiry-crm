import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { bindingRows, salesMailBindings } from "@/lib/customers/sales-mail";
import type { TeamUserContext } from "@/lib/team-permissions";
import { emailAddress, forwardOrigin, forwarded, publicMailboxes, reviewChannels } from "./identity";
import { ccOnlyHeader, participation } from "./participant-role";
import { verifiedSiteForwards } from "./site-forwards";
import { websiteSubject } from "./site-forward-origin";
import { currentInbox } from "./store";

type Receipt = {
  archiveId: bigint; sellerId: bigint; operator: bigint; mailbox: string; accountId: bigint; inboxId: bigint;
  opBox: bigint; subject: string; body: string; at: Date; messageId: string; sentAt: Date;
  envelope: unknown; personal: unknown; toField: unknown; ccField: unknown; copyId: bigint|null;
  sameCopy: number; sameMail: number; hasReply: number;
};

async function originalAuthor(row: Receipt) {
  const origin = forwardOrigin(row.body,row.subject,reviewChannels([],[]),true);
  if (origin) return origin.form ? null : origin.peer;
  const header = ccOnlyHeader(row.subject, row.body);
  if (!header) return null;
  const sources = await prisma.$queryRaw<{ body: string; cc: string }[]>`
    SELECT LEFT(m.text_content,2000) body,m.cc_address->>'$[0].address' cc
    FROM mail_messages m JOIN mail_accounts b ON b.id=m.account_id AND b.user_id=m.user_id
      AND b.status=1 AND b.deleted_at IS NULL
    WHERE b.id=${row.opBox} AND b.user_id=${row.operator} AND ${Prisma.raw(currentInbox)}
      AND m.from_address=${header.peer} AND BINARY LOWER(TRIM(m.from_address))=BINARY ${header.peer}
      AND BINARY m.subject=BINARY ${header.subject} AND COALESCE(m.delivery_at,m.received_at)<=${row.sentAt}
      AND JSON_LENGTH(m.cc_address)=1 LIMIT 2`;
  return sources.length === 1 && emailAddress(sources[0].cc || "") === header.cc &&
    sources[0].body.replace(/\s+/g,"").startsWith(header.quote) ? header.peer : null;
}

// Read-only participation does not create an assignment or override a customer owner.
export async function participantEvidence(context: TeamUserContext, personalInbox?: bigint) {
  const sales = personalInbox !== undefined;
  const senders = [...publicMailboxes()];
  if (!senders.length || (sales ? context.teamRole !== "sales" : !context.isCompanyManager)) return [];
  const lanes = (await salesMailBindings(prisma)).filter(lane => lane.salespersonId === lane.custodianId &&
    (!sales || (lane.salespersonId === context.userId && lane.email === emailAddress(context.email))));
  if (!lanes.length) return [];
  const rows = await prisma.$queryRaw<Receipt[]>`
    WITH lanes AS (${bindingRows(lanes)})
    SELECT f.id archiveId,f.user_id operator,b.user_id sellerId,b.id accountId,LOWER(TRIM(b.email)) mailbox,
      m.id inboxId,f.account_id opBox,f.subject,LEFT(f.text,20000) body,f.message_id messageId,f.occurred_at sentAt,
      COALESCE(m.delivery_at,c.mailbox_at,m.received_at) at,
      f.recipients envelope,c.recipients personal,m.to_address toField,m.cc_address ccField,c.id copyId,
      (BINARY c.text=BINARY f.text AND BINARY c.sender=BINARY f.sender AND c.occurred_at=f.occurred_at AND
        BINARY c.subject=BINARY f.subject) sameCopy,
      (BINARY m.text_content=BINARY f.text AND BINARY m.subject=BINARY f.subject) sameMail,
      EXISTS (SELECT 1 FROM mail_folder_messages r WHERE r.account_id=b.id AND r.user_id=b.user_id
        AND r.kind='sent' AND r.connection_version=b.archive_generation
        AND r.reply_header_key=CONVERT(SHA2(f.message_id,256) USING ascii) COLLATE ascii_bin
        AND BINARY TRIM(r.recipients->>'$.inReplyTo')=BINARY f.message_id) hasReply
    FROM lanes l
    JOIN mail_accounts b ON b.id=l.account_id AND b.user_id=l.custodian AND b.archive_generation=l.generation
      AND b.deleted_at IS NULL AND b.status=1
    JOIN mail_messages m ON m.account_id=b.id AND m.user_id=b.user_id AND ${Prisma.raw(currentInbox)}
      AND LOWER(TRIM(m.from_address)) IN (${Prisma.join(senders)})
    JOIN mail_accounts op ON op.status=1 AND op.deleted_at IS NULL AND BINARY LOWER(TRIM(op.email))=BINARY LOWER(TRIM(m.from_address))
    JOIN users keeper ON keeper.id=op.user_id AND keeper.role='user' AND keeper.team_role IN ('owner','admin')
      AND keeper.status=1 AND keeper.deleted_at IS NULL
    JOIN mail_folder_messages f ON f.user_id=op.user_id AND f.account_id=op.id AND f.connection_version=op.archive_generation
      AND f.kind='sent' AND f.occurred_at=m.received_at AND BINARY f.message_id=BINARY m.message_id
      AND BINARY LOWER(TRIM(f.sender))=BINARY LOWER(TRIM(op.email))
    LEFT JOIN mail_folder_messages c ON c.account_id=b.id AND c.user_id=b.user_id AND c.connection_version=b.archive_generation
      AND c.kind='inbox' AND BINARY c.message_id=BINARY m.message_id
    WHERE (JSON_LENGTH(f.recipients->'$.to')>1 OR JSON_LENGTH(f.recipients->'$.cc')>0)
      AND f.occurred_at<=UTC_TIMESTAMP(3)
      ${sales ? Prisma.sql`AND m.id=${personalInbox} AND b.user_id=${context.userId}` : Prisma.sql`AND op.user_id=${context.userId}`}
    ORDER BY f.occurred_at DESC,f.id DESC,b.id`;
  const groups = Map.groupBy(rows.filter(row => forwarded.test(row.subject)), row => row.inboxId);
  const sites = rows.some(row => websiteSubject.test(row.subject)) ? await verifiedSiteForwards(context, personalInbox, true) : [];
  const proofs = [];
  for (const group of groups.values()) {
    const [row] = group;
    const slot = participation(row.envelope,row.mailbox);
    if (!slot) continue;
    const received = participation({to:row.toField,cc:row.ccField},row.mailbox);
    const copy = participation(row.personal,row.mailbox);
    const verified = group.length === 1 && row.sameMail && received?.key === slot.key &&
      (!row.copyId || (row.sameCopy && copy?.key === slot.key));
    const site = sites.find(s => s.archiveId === String(row.archiveId) && s.inboxId === row.inboxId && s.personal === row.accountId);
    const peer = verified ? websiteSubject.test(row.subject) ? site?.peer : await originalAuthor(row) : null;
    const quoted = verified && site ? site.quoted : [];
    proofs.push({ row, slot, verified:!!verified, website:!!site, quoted, peer:peer && peer !== row.mailbox ? peer : null });
  }
  return proofs;
}
