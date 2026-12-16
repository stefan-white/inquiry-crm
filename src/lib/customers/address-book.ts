import { Prisma } from "@/generated/prisma/client";

type Match = {
  id: bigint;
  owner: bigint;
  title: string;
  visibility: string;
  email: string;
};

// An omitted salesperson is the company-wide register. Callers must authorize the manager first.
export async function matchCustomerAddresses(
  db: Pick<Prisma.TransactionClient, "$queryRaw">,
  peers: string[],
  salesperson: bigint | null,
) {
  if (!peers.length) return [];
  const addresses = Prisma.join(peers);
  const scope =
    salesperson === null
      ? Prisma.empty
      : Prisma.sql`AND c.public_sea_status='private' AND
    (COALESCE(c.owner_id,c.user_id)=${salesperson} OR EXISTS (
      SELECT 1 FROM customer_collaborators x WHERE x.customer_id=c.id AND x.user_id=${salesperson} AND x.deleted_at IS NULL))`;
  const fields = Prisma.sql`c.id,COALESCE(c.owner_id,c.user_id) owner,c.customer_name title,
    CASE WHEN c.category='测试数据' THEN 'test' ELSE c.public_sea_status END visibility`;
  return db.$queryRaw<Match[]>`
    SELECT ${fields},LOWER(TRIM(c.email)) COLLATE utf8mb4_bin email FROM customers c
      WHERE c.deleted_at IS NULL ${scope} AND LOWER(TRIM(c.email)) COLLATE utf8mb4_bin IN (${addresses})
    UNION SELECT ${fields},LOWER(TRIM(p.email)) COLLATE utf8mb4_bin email FROM customer_contacts p JOIN customers c ON c.id=p.customer_id
      WHERE p.deleted_at IS NULL AND c.deleted_at IS NULL ${scope} AND LOWER(TRIM(p.email)) COLLATE utf8mb4_bin IN (${addresses})
    ORDER BY id,email`;
}
