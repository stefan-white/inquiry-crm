import { Prisma } from "@/generated/prisma/client";
import { sameMailService } from "../imap/same-mail-service";
import { canReceiveSalesHandoff } from "@/lib/customer-mail/identity";

type Binding = {
  accountId: bigint;
  custodianId: bigint;
  salespersonId: bigint;
  email: string;
  generation: number;
};
type Database = Pick<Prisma.TransactionClient, "$queryRaw">;

// A login name or a surname in a message does not identify a salesperson. Use the
// enabled personal binding. Its same-address copy is trusted only under a company manager.
export async function salesMailBindings(db: Database, accountId?: bigint) {
  const bindings = await db.$queryRaw<Binding[]>`
    SELECT b.id AS accountId, b.user_id AS custodianId, r.id AS salespersonId, LOWER(TRIM(b.email)) AS email,
      b.archive_generation AS generation
    FROM mail_accounts b
    JOIN users r ON r.email=b.email AND BINARY LOWER(TRIM(r.email))=BINARY LOWER(TRIM(b.email)) AND r.role='user' AND r.team_role='sales' AND r.status=1 AND r.deleted_at IS NULL
    JOIN users keeper ON keeper.id=b.user_id AND keeper.role='user' AND keeper.status=1 AND keeper.deleted_at IS NULL
    WHERE b.status=1 AND b.deleted_at IS NULL AND (keeper.id=r.id OR keeper.team_role IN ('owner','admin'))
      AND EXISTS (SELECT 1 FROM mail_accounts p WHERE p.user_id=r.id AND p.email=r.email
        AND BINARY LOWER(TRIM(p.email))=BINARY LOWER(TRIM(r.email)) AND p.status=1 AND p.deleted_at IS NULL AND ${Prisma.raw(sameMailService)})
      ${accountId === undefined ? Prisma.empty : Prisma.sql`AND b.id=${accountId}`}`;
  return bindings.filter((b) => canReceiveSalesHandoff(b.email));
}

export function bindingRows(bindings: Binding[]) {
  return Prisma.join(
    bindings.map(
      (
        b,
      ) => Prisma.sql`SELECT ${b.accountId} account_id,${b.custodianId} custodian,
    ${b.salespersonId} salesperson,${Number(b.generation)} generation`,
    ),
    " UNION ALL ",
  );
}

// Establish peer uniqueness across the salesperson's whole accessible address book
// before selecting the requested customer. Shared domains and display names never match.
export function customerPeers(ids?: Prisma.Sql) {
  return Prisma.sql`WITH owners AS (
      SELECT id, COALESCE(owner_id,user_id) AS uid FROM customers WHERE deleted_at IS NULL AND public_sea_status='private'
      UNION SELECT c.id,x.user_id FROM customers c JOIN customer_collaborators x ON x.customer_id=c.id
        WHERE c.deleted_at IS NULL AND c.public_sea_status='private' AND x.deleted_at IS NULL
    ), addresses AS (
      SELECT o.id,o.uid,LOWER(TRIM(c.email)) COLLATE utf8mb4_bin peer FROM owners o JOIN customers c ON c.id=o.id WHERE c.email IS NOT NULL
      UNION SELECT o.id,o.uid,LOWER(TRIM(p.email)) COLLATE utf8mb4_bin FROM owners o JOIN customer_contacts p ON p.customer_id=o.id
        WHERE p.email IS NOT NULL AND p.deleted_at IS NULL
    ), peers AS (
      SELECT MIN(id) AS id,uid,peer FROM addresses WHERE peer<>'' GROUP BY uid,peer
      HAVING COUNT(DISTINCT id)=1 ${ids ? Prisma.sql`AND MIN(id) IN (${ids})` : Prisma.empty}
    )`;
}

export async function matchedSalesMail(
  tx: Prisma.TransactionClient,
  customerId: bigint,
  viewerId: bigint,
  manager: boolean,
  skip: number,
  pageSize: number,
) {
  const bindings = (await salesMailBindings(tx)).filter(
    (b) => manager || b.salespersonId === viewerId,
  );
  if (!bindings.length) return { list: [], total: 0 };
  const matches = Prisma.sql`${customerPeers(Prisma.sql`${customerId}`)}, lanes AS (${bindingRows(bindings)}), matched AS (
    SELECT e.id, e.fingerprint, e.user_id AS custodian, e.account_id AS accountId, e.generation,
      e.subject, e.type, e.occurred_at AS at, a.id AS archiveId, b.email, s.salesperson,
      ROW_NUMBER() OVER (PARTITION BY e.fingerprint ORDER BY (e.user_id=${viewerId}) DESC,
        (a.id IS NOT NULL) DESC,e.id) AS copyNumber
    FROM lanes s JOIN peers p ON p.uid=s.salesperson
    JOIN inquiry_mail_events e ON e.user_id=s.custodian AND e.account_id=s.account_id AND e.generation=s.generation
      AND e.peer COLLATE utf8mb4_bin=p.peer
    JOIN mail_accounts b ON b.id=e.account_id AND b.user_id=e.user_id AND b.deleted_at IS NULL AND b.archive_generation=e.generation
    LEFT JOIN mail_folder_messages a ON a.id=e.archive_id AND a.user_id=e.user_id AND a.account_id=e.account_id
      AND a.connection_version=e.generation AND a.occurred_at=e.occurred_at
    WHERE e.type IN ('inquiry','ask','possible','in','out') AND e.occurred_at<=UTC_TIMESTAMP(3)
  )`;
  type Row = {
    id: bigint;
    custodian: bigint;
    salesperson: bigint;
    accountId: bigint;
    generation: number;
    subject: string;
    type: string;
    at: Date;
    archiveId: bigint | null;
    email: string;
    total: bigint;
  };
  const rows = await tx.$queryRaw<
    Row[]
  >`${matches} SELECT matched.*,COUNT(*) OVER () AS total FROM matched
    WHERE copyNumber=1 ORDER BY at DESC,id DESC LIMIT ${pageSize} OFFSET ${skip}`;
  const total = rows.length
    ? Number(rows[0].total)
    : skip === 0
      ? 0
      : Number(
          (
            await tx.$queryRaw<
              { n: bigint }[]
            >`${matches} SELECT COUNT(*) AS n FROM matched WHERE copyNumber=1`
          )[0].n,
        );
  return {
    total,
    list: rows.map((row) => {
      const ownsOriginal = row.custodian === viewerId;
      const direction = row.type === "out" ? "业务员发信" : "客户来信";
      return {
        id: String(row.id),
        title:
          ownsOriginal && row.subject
            ? direction + " · " + row.subject
            : direction,
        content:
          row.email +
          (row.custodian !== BigInt(row.salesperson) ? " · 运营托管副本" : ""),
        occurredAt: row.at.toISOString(),
        originalHref: !ownsOriginal
          ? null
          : row.archiveId
            ? "/dashboard/mail/archive?id=" + row.archiveId
            : "/dashboard/mail/evidence?" +
              new URLSearchParams({
                source: "event",
                id: String(row.id),
                account: String(row.accountId),
                generation: String(row.generation),
              }),
      };
    }),
  };
}
