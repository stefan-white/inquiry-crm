import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { bindingRows, type salesMailBindings } from "@/lib/customers/sales-mail";
import { currentInbox } from "./store";
import { sameMailService } from "../imap/same-mail-service";

type Bindings = Awaited<ReturnType<typeof salesMailBindings>>;

// Only for an already verified buyer reply. A conflicting archive is never bypassed.
export async function verifiedManagedInbox(viewer: bigint, lanes: Bindings, missing: bigint[]) {
  const managed = lanes.filter(lane => lane.custodianId === viewer && lane.salespersonId !== viewer);
  const result = new Map<bigint, { id: bigint; href: string }>();
  if (!managed.length || !missing.length) return result;
  const rows = await prisma.$queryRaw<{ sourceId: bigint; id: bigint; accountId: bigint; generation: number }[]>`
    WITH lanes AS (${bindingRows(managed)})
    SELECT a.id sourceId,m.id,b.id accountId,b.archive_generation generation
    FROM mail_folder_messages a
    JOIN lanes lane ON lane.salesperson=a.user_id
    JOIN mail_accounts p ON p.id=a.account_id AND p.user_id=a.user_id AND p.archive_generation=a.connection_version
      AND p.status=1 AND p.deleted_at IS NULL AND p.uid_validity=a.validity
    JOIN mail_accounts b ON b.id=lane.account_id AND b.user_id=lane.custodian AND b.user_id=${viewer}
      AND b.status=1 AND b.deleted_at IS NULL AND b.archive_generation=lane.generation AND b.uid_validity=a.validity
      AND BINARY LOWER(TRIM(b.email))=BINARY LOWER(TRIM(p.email))
      AND ${Prisma.raw(sameMailService)}
    JOIN users keeper ON keeper.id=b.user_id AND keeper.team_role IN ('owner','admin')
      AND keeper.status=1 AND keeper.deleted_at IS NULL
    JOIN users seller ON seller.id=p.user_id AND seller.team_role='sales' AND seller.status=1 AND seller.deleted_at IS NULL
      AND BINARY LOWER(TRIM(seller.email))=BINARY LOWER(TRIM(p.email))
    JOIN mail_messages m ON m.account_id=b.id AND m.user_id=b.user_id AND m.uid=a.uid
      AND BINARY m.message_id=BINARY a.message_id
      AND BINARY m.subject=BINARY a.subject AND m.received_at=a.occurred_at AND BINARY m.from_address=BINARY a.sender
      AND BINARY m.text_content=BINARY a.text AND BINARY m.html_content=BINARY a.html
    WHERE a.id IN (${Prisma.join(missing)}) AND a.kind='inbox' AND a.folder='INBOX' AND a.uid>0 AND a.validity>0
      AND ${Prisma.raw(currentInbox)} AND (m.source_archive_generation IS NULL OR m.source_archive_generation=b.archive_generation)
      AND JSON_TYPE(m.to_address)='ARRAY' AND JSON_TYPE(m.cc_address)='ARRAY'
      AND JSON_LENGTH(m.to_address)>0 AND JSON_LENGTH(m.to_address)=JSON_LENGTH(a.recipients->'$.to')
      AND JSON_LENGTH(m.cc_address)=JSON_LENGTH(a.recipients->'$.cc')
      AND JSON_LENGTH(m.to_address)=JSON_LENGTH(m.to_address->'$[*].address')
      AND JSON_LENGTH(m.cc_address)=COALESCE(JSON_LENGTH(m.cc_address->'$[*].address'),0)
      AND BINARY LOWER(m.to_address->>'$[*].address')=BINARY LOWER(a.recipients->>'$.to[*].address')
      AND (BINARY LOWER(m.cc_address->>'$[*].address') <=> BINARY LOWER(a.recipients->>'$.cc[*].address'))
      AND NOT EXISTS (SELECT 1 FROM mail_folder_messages copy WHERE copy.account_id=b.id AND copy.user_id=b.user_id
        AND copy.connection_version=b.archive_generation AND copy.kind='inbox' AND
        ((copy.validity=a.validity AND copy.uid=a.uid) OR BINARY copy.message_id=BINARY a.message_id))
      AND NOT EXISTS (SELECT 1 FROM mail_messages other WHERE other.account_id=b.id AND other.user_id=b.user_id
        AND other.uid=m.uid AND other.id<>m.id AND other.deleted_at IS NULL)`;
  for (const [source, group] of Map.groupBy(rows, row => row.sourceId)) {
    if (group.length !== 1) continue;
    const [row] = group;
    result.set(source, { id: row.id, href: "/dashboard/mail/evidence?" + new URLSearchParams({
      source: "inbox", id: String(row.id), account: String(row.accountId), generation: String(row.generation),
    }) });
  }
  return result;
}
