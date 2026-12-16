import { Prisma } from "@/generated/prisma/client";
import { bindingRows, salesMailBindings } from "@/lib/customers/sales-mail";
import { sameMailService } from "../imap/same-mail-service";

type Lane = Awaited<ReturnType<typeof salesMailBindings>>[number];
type Database = Pick<Prisma.TransactionClient, "$queryRaw">;
export type MirrorPair = {
  personalId: bigint; managedId: bigint; bindingDigest: string;
  account: bigint; keeper: bigint; mailbox: string; validity: bigint; uid: bigint;
  messageId: string; sender: string; subject: string; occurredAt: Date;
  toList: string; ccList: string; personalText: string; personalHtml: string; managedText: string; managedHtml: string;
};

// Recompute this fingerprint for every use. Neither a matching Message-ID nor
// a previous successful IMAP check authorizes a different physical message.
async function pairs(db: Database, lanes: Lane[], ids: bigint[], requireEvidence: boolean) {
  if (!lanes.length || !ids.length) return [];
  const rows = await db.$queryRaw<MirrorPair[]>`
    WITH lanes AS (${bindingRows(lanes)}), candidates AS (
    SELECT a.id personalId,m.id managedId,p.id account,b.id keeper,p.email mailbox,a.validity,a.uid,
      COUNT(*) OVER (PARTITION BY a.id) pairCount,
      a.message_id messageId,a.sender,a.subject,a.occurred_at occurredAt,
      CAST(a.recipients->'$.to' AS CHAR) toList,CAST(a.recipients->'$.cc' AS CHAR) ccList,
      SHA2(a.text,256) personalText,SHA2(a.html,256) personalHtml,SHA2(m.text,256) managedText,SHA2(m.html,256) managedHtml,
      SHA2(CAST(JSON_ARRAY('imap-v1',a.id,m.id,p.id,b.id,p.user_id,b.user_id,p.email,b.email,
        p.imap_host,b.imap_host,b.imap_port,b.imap_secure,p.archive_generation,b.archive_generation,
        p.connection_version,b.connection_version,a.validity,a.uid,a.message_id,a.sender,a.subject,a.occurred_at,
        a.recipients,m.recipients,SHA2(a.text,256),SHA2(a.html,256),SHA2(m.text,256),SHA2(m.html,256)) AS BINARY),256) bindingDigest
    FROM mail_folder_messages a JOIN lanes lane ON lane.salesperson=a.user_id
    JOIN mail_accounts p ON p.id=a.account_id AND p.user_id=a.user_id AND p.archive_generation=a.connection_version
      AND p.status=1 AND p.deleted_at IS NULL AND p.uid_validity=a.validity
    JOIN mail_accounts b ON b.id=lane.account_id AND b.user_id=lane.custodian AND b.archive_generation=lane.generation
      AND b.uid_validity=a.validity AND b.status=1 AND b.deleted_at IS NULL AND b.user_id<>p.user_id
      AND BINARY LOWER(TRIM(b.email))=BINARY LOWER(TRIM(p.email)) AND ${Prisma.raw(sameMailService)}
    JOIN users seller ON seller.id=p.user_id AND seller.team_role='sales' AND seller.status=1 AND seller.deleted_at IS NULL
      AND BINARY LOWER(TRIM(seller.email))=BINARY LOWER(TRIM(p.email))
    JOIN users keeper ON keeper.id=b.user_id AND keeper.team_role IN ('owner','admin') AND keeper.status=1 AND keeper.deleted_at IS NULL
    JOIN mail_folder_messages m ON m.account_id=b.id AND m.user_id=b.user_id AND m.connection_version=b.archive_generation
      AND m.folder_key=a.folder_key AND BINARY m.folder='INBOX' AND m.kind='inbox' AND m.uid=a.uid AND m.validity=a.validity
      AND BINARY m.message_id=BINARY a.message_id AND BINARY m.sender=BINARY a.sender
      AND m.occurred_at=a.occurred_at AND BINARY m.subject=BINARY a.subject
      AND m.recipients->'$.to'=a.recipients->'$.to' AND m.recipients->'$.cc'=a.recipients->'$.cc'
    WHERE a.id IN (${Prisma.join(ids)}) AND a.kind='inbox' AND BINARY a.folder='INBOX' AND a.folder_key=SHA2('INBOX',256)
      AND a.validity>0 AND a.uid>0 AND (BINARY a.text<>BINARY m.text OR BINARY a.html<>BINARY m.html)
    )
    SELECT c.* FROM candidates c ${requireEvidence ? Prisma.sql`
      JOIN archive_mirror_evidence e ON e.personal_id=c.personalId AND e.managed_id=c.managedId
        AND BINARY e.binding_digest=BINARY c.bindingDigest AND e.verified_at<=UTC_TIMESTAMP(3)
        AND e.source_digest REGEXP '^[a-f0-9]{64}$'` : Prisma.empty} WHERE c.pairCount=1`;
  return rows;
}

export async function mirrorCandidates(db: Database, viewer: bigint, ids: bigint[]) {
  const lanes = (await salesMailBindings(db)).filter(l => l.custodianId === viewer && l.salespersonId !== viewer);
  return pairs(db, lanes, ids, false);
}

export async function verifiedMirrors(db: Database, viewer: bigint, bindings: Lane[], ids: bigint[]) {
  const lanes = bindings.filter(l => l.custodianId === viewer && l.salespersonId !== viewer);
  const verified = await pairs(db, lanes, ids, true);
  return new Map(verified.map(row => [row.personalId, row.managedId]));
}
