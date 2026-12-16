import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import type { TeamUserContext } from "@/lib/team-permissions";
import { forwarded, publicMailboxes } from "./identity";
import { currentInbox } from "./store";

type InboxRow = {
  id: bigint;
  accountId: bigint;
  generation: number;
  messageId: string;
  subject: string | null;
  sender: string;
  receivedAt: Date;
};

export async function readSalesForwards(context: TeamUserContext) {
  const senders = [...publicMailboxes()];
  if (context.teamRole !== "sales" || !senders.length) return [];

  const rows = await prisma.$queryRaw<InboxRow[]>`
    SELECT m.id, m.account_id AS accountId, b.archive_generation AS generation,
      m.message_id AS messageId, m.subject, LOWER(TRIM(m.from_address)) AS sender, m.received_at AS receivedAt
    FROM mail_messages m
    JOIN mail_accounts b ON b.id=m.account_id AND b.user_id=m.user_id
    WHERE m.user_id=${context.userId} AND b.deleted_at IS NULL AND b.status=1
      AND BINARY LOWER(TRIM(b.email))=BINARY ${context.email.trim().toLowerCase()}
      AND LOWER(TRIM(m.from_address)) IN (${Prisma.join(senders)})
      AND ${Prisma.raw(currentInbox)}
    ORDER BY m.received_at DESC, m.id DESC`;

  const seen = new Set<string>();
  return rows.flatMap((row) => {
    if (!row.subject || !forwarded.test(row.subject)) return [];
    const key = row.messageId.trim();
    if (key && seen.has(key)) return [];
    if (key) seen.add(key);
    const query = new URLSearchParams({
      source: "inbox",
      id: String(row.id),
      account: String(row.accountId),
      generation: String(row.generation),
    });
    return [{
      id: String(row.id),
      subject: row.subject,
      sender: row.sender,
      receivedAt: row.receivedAt,
      href: "/dashboard/mail/evidence?" + query,
    }];
  });
}

export async function readSalesTaskForwards(context: TeamUserContext, taskIds: bigint[]) {
  const copies = await readSalesTaskCopies(context, taskIds);
  return new Map([...copies].map(([id, rows]) => [id, rows.map(row => row.href)]));
}

type ForwardCopy = { href: string; subject: string | null };

export async function readSalesTaskCopies(context: TeamUserContext, taskIds: bigint[]) {
  const senders = [...publicMailboxes()];
  if (context.teamRole !== "sales" || !taskIds.length || !senders.length) return new Map<bigint, ForwardCopy[]>();
  const rows = await prisma.$queryRaw<{
    subject: string | null;
    taskId: bigint; sentId: bigint; id: bigint; accountId: bigint; generation: number; source: "inbox" | "archive";
  }[]>`
    WITH sent AS (
      SELECT f.task_id taskId,a.id sentId,a.message_id messageId,LOWER(TRIM(a.sender)) sender,a.occurred_at sentAt
      FROM operator_forward_receipts f
      JOIN first_contact_tasks t ON t.id=f.task_id AND t.source_user_id=f.user_id AND t.assignee_id=${context.userId}
      JOIN mail_accounts op ON op.id=f.account_id AND op.user_id=f.user_id
        AND op.archive_generation=f.generation AND op.status=1 AND op.deleted_at IS NULL
      JOIN mail_folder_messages a ON a.id=f.archive_id AND a.account_id=op.id AND a.user_id=op.user_id
        AND a.connection_version=op.archive_generation AND a.kind='sent'
        AND BINARY LOWER(TRIM(a.sender))=BINARY LOWER(TRIM(op.email))
      WHERE f.task_id IN (${Prisma.join(taskIds)}) AND f.primary_user_id=${context.userId}
        AND f.status IN ('assigned','assigned_matter','same_matter','same_owner','historical_verified')
        AND LOWER(TRIM(op.email)) IN (${Prisma.join(senders)})
        AND a.message_id REGEXP '^<[^<>[:space:]]+@[^<>[:space:]]+>$'
    ), personal AS (
      SELECT id,user_id,archive_generation FROM mail_accounts
      WHERE user_id=${context.userId} AND status=1 AND deleted_at IS NULL
        AND BINARY LOWER(TRIM(email))=BINARY ${context.email.trim().toLowerCase()}
    )
    SELECT s.taskId,s.sentId,m.id,b.id accountId,b.archive_generation generation,'inbox' source,
      CONVERT(m.subject USING utf8mb4) COLLATE utf8mb4_unicode_ci subject
    FROM sent s CROSS JOIN personal b
    JOIN mail_messages m ON m.account_id=b.id AND m.user_id=b.user_id
      AND BINARY m.message_id=BINARY s.messageId
      AND BINARY LOWER(TRIM(m.from_address))=BINARY s.sender AND COALESCE(m.delivery_at,m.received_at)>=s.sentAt
    WHERE ${Prisma.raw(currentInbox)}
    UNION ALL
    SELECT s.taskId,s.sentId,m.id,b.id accountId,b.archive_generation generation,'archive' source,
      CONVERT(m.subject USING utf8mb4) COLLATE utf8mb4_unicode_ci subject
    FROM sent s CROSS JOIN personal b
    JOIN mail_folder_messages m ON m.account_id=b.id AND m.user_id=b.user_id
      AND m.connection_version=b.archive_generation AND m.kind='inbox'
      AND BINARY m.message_id=BINARY s.messageId AND BINARY LOWER(TRIM(m.sender))=BINARY s.sender
      AND m.occurred_at=s.sentAt
    ORDER BY taskId,sentId,source,id`;
  const byTask = new Map<bigint, ForwardCopy[]>();
  for (const copies of Map.groupBy(rows, row => row.sentId).values()) {
    const live = copies.filter(copy => copy.source === "inbox");
    const eligible = live.length ? live : copies;
    if (eligible.length !== 1) continue;
    const [copy] = eligible;
    const href = copy.source === "archive" ? `/dashboard/mail/archive?id=${copy.id}` : "/dashboard/mail/evidence?" + new URLSearchParams({
      source: "inbox", id: String(copy.id), account: String(copy.accountId), generation: String(copy.generation),
    });
    const known = byTask.get(copy.taskId) ?? [];
    known.push({ href, subject: copy.subject });
    byTask.set(copy.taskId, known);
  }
  return byTask;
}
