import { Prisma } from "@/generated/prisma/client";
import { bindingRows, salesMailBindings } from "../customers/sales-mail";
import { sameMailService } from "../imap/same-mail-service";
import { folderBodyComparison, type folderComparisonLabels } from "./folder-body";

type DB = Pick<Prisma.TransactionClient,"$queryRaw">;
type FolderCopy = { id:bigint; archive:bigint; kind:string; comparison:keyof typeof folderComparisonLabels; attachments:number|null };
type Alternative = { folders:FolderCopy[]; counterpart:boolean };

const sameMail = Prisma.sql`BINARY a.message_id=BINARY m.message_id AND m.message_id<>''
  AND BINARY a.subject=BINARY m.subject AND a.occurred_at=m.received_at
  AND BINARY LOWER(TRIM(a.sender))=BINARY LOWER(TRIM(m.from_address)) AND TRIM(m.from_address)<>''
  AND JSON_TYPE(m.to_address)='ARRAY' AND JSON_TYPE(m.cc_address)='ARRAY'
  AND JSON_EXTRACT(m.to_address,'$')=a.recipients->'$.to'
  AND JSON_EXTRACT(m.cc_address,'$')=a.recipients->'$.cc'`;
const sameBodies = Prisma.sql`BINARY COALESCE(m.text_content,'')=BINARY a.text
  AND BINARY COALESCE(m.html_content,'')=BINARY a.html AND (LENGTH(a.text)>0 OR LENGTH(a.html)>0)`;
const stillMissing = Prisma.sql`m.uid>0 AND b.uid_validity>0 AND m.deleted_at IS NULL
  AND COALESCE(m.source_archive_generation,0)=b.archive_generation
  AND NOT EXISTS (SELECT 1 FROM mail_folder_messages own WHERE own.account_id=b.id
    AND own.connection_version=b.archive_generation AND own.folder_key=SHA2('INBOX',256)
    AND own.validity=b.uid_validity AND own.uid=m.uid)`;

// A second binding is evidence of historical capture, never a grant to read
// another user's archive. Return only the viewer's own inbox record ID.
async function counterpartIds(db:DB, user:bigint, ids:bigint[]) {
  const lanes=await salesMailBindings(db);
  if (!lanes.some(x=>x.custodianId===user && lanes.some(y=>y.salespersonId===x.salespersonId && y.custodianId!==user))) return [];
  return db.$queryRaw<{id:bigint}[]>`
    WITH lanes AS (${bindingRows(lanes)})
    SELECT m.id FROM lanes l JOIN mail_accounts b ON b.id=l.account_id AND b.user_id=l.custodian
      AND b.status=1 AND b.deleted_at IS NULL AND b.archive_generation=l.generation
    JOIN mail_messages m ON m.account_id=b.id AND m.user_id=b.user_id
    JOIN lanes twin ON twin.salesperson=l.salesperson AND twin.custodian<>l.custodian
      AND (l.custodian=l.salesperson OR twin.custodian=l.salesperson)
    JOIN mail_accounts p ON p.id=twin.account_id AND p.user_id=twin.custodian AND p.archive_generation=twin.generation
      AND p.status=1 AND p.deleted_at IS NULL AND p.uid_validity=b.uid_validity
      AND BINARY LOWER(TRIM(p.email))=BINARY LOWER(TRIM(b.email)) AND ${Prisma.raw(sameMailService)}
    JOIN mail_folder_messages a ON a.account_id=p.id AND a.user_id=p.user_id AND a.connection_version=p.archive_generation
      AND a.kind='inbox' AND BINARY a.folder='INBOX' AND a.folder_key=SHA2('INBOX',256)
      AND a.uid=m.uid AND a.validity=p.uid_validity AND ${sameMail} AND ${sameBodies}
    WHERE b.user_id=${user} AND m.id IN (${Prisma.join(ids)}) AND ${stillMissing}
      AND NOT EXISTS (SELECT 1 FROM mail_messages x WHERE x.account_id=b.id AND x.uid=m.uid AND x.deleted_at IS NULL AND x.id<>m.id)
    GROUP BY m.id HAVING COUNT(*)=1`;
}

export async function readInboxAlternatives(db:DB,user:bigint,ids:bigint[]) {
  const result=new Map<bigint,Alternative>();
  if (!ids.length) return result;
  const rows=await db.$queryRaw<FolderCopy[]>`
    WITH kinds AS (SELECT 'archive' kind UNION ALL SELECT 'custom' UNION ALL SELECT 'trash' UNION ALL SELECT 'junk')
    SELECT m.id,a.id archive,a.kind,(${Prisma.raw(folderBodyComparison)}) comparison,
      a.attachment_count attachments FROM mail_messages m
    JOIN mail_accounts b ON b.id=m.account_id AND b.user_id=m.user_id AND b.status=1 AND b.deleted_at IS NULL
    CROSS JOIN kinds k JOIN mail_folder_messages a ON a.user_id=b.user_id AND a.account_id=b.id
      AND a.kind=k.kind AND a.connection_version=b.archive_generation AND a.validity>0 AND a.uid>0
      AND BINARY a.folder<>'INBOX' AND a.folder_key=SHA2(a.folder,256) AND ${sameMail}
    WHERE b.user_id=${user} AND m.id IN (${Prisma.join(ids)}) AND ${stillMissing}
    ORDER BY m.id,a.id`;
  for(const row of rows) {
    const entry:Alternative=result.get(row.id)??{folders:[],counterpart:false};
    entry.folders.push(row);
    result.set(row.id,entry);
  }
  for(const {id} of await counterpartIds(db,user,ids)){
    result.set(id,{folders:result.get(id)?.folders??[],counterpart:true});
  }
  return result;
}
