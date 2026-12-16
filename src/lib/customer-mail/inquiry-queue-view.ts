import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { readManualReviews } from "./reviewed-inquiries";
import { currentInbox } from "./store";
import { PLATFORM_PROMPT_VERSION, PROMPT_VERSION } from "./inquiry-ai-store";
import { maxInquiryAttempts } from "./inquiry-ai-queue";

type Row = {
  seal: string;
  accountId: bigint;
  sourceId: bigint;
  generation: number;
  source: "archive" | "inbox";
  version: string;
  subject: string | null;
  at: Date;
  attempts: number;
  failure: string | null;
};

async function queueSource(userId: bigint, day?: string) {
  const reviews = await readManualReviews(userId);
  const manual = JSON.stringify([...reviews.mail.values()].map(({ seal, mkey }) => ({ seal, mkey })));
  const start = day ? new Date(`${day}T00:00:00+08:00`) : null;
  return Prisma.sql`FROM inquiry_ai_queue q
    JOIN mail_accounts b ON b.id=q.account_id AND b.user_id=q.user_id
      AND b.archive_generation=q.generation AND b.deleted_at IS NULL AND b.status=1
    LEFT JOIN mail_messages m ON q.source='inbox' AND m.id=q.source_id AND m.account_id=b.id AND m.user_id=b.user_id
      AND ${Prisma.raw(currentInbox)}
    LEFT JOIN mail_folder_messages a ON q.source='archive' AND a.id=q.source_id AND a.account_id=b.id
      AND a.user_id=b.user_id AND a.connection_version=b.archive_generation
    WHERE q.user_id=${userId} AND q.prompt_version IN (${PROMPT_VERSION},${PLATFORM_PROMPT_VERSION})
      ${start && Number.isFinite(+start) ? Prisma.sql`AND q.occurred_at>=${start} AND q.occurred_at<${new Date(+start + 86_400_000)}` : Prisma.empty}
      AND (m.id IS NOT NULL OR a.id IS NOT NULL)
      AND NOT EXISTS (
        SELECT 1 FROM inquiry_ai_decisions d
        WHERE d.user_id=q.user_id AND d.prompt_version IN (${PROMPT_VERSION},${PLATFORM_PROMPT_VERSION})
          AND (d.seal=q.seal OR (q.prompt_version=${PLATFORM_PROMPT_VERSION} AND d.mkey=q.mkey))
      )
      AND NOT EXISTS (
        SELECT 1 FROM JSON_TABLE(${manual}, '$[*]' COLUMNS (
          seal CHAR(64) PATH '$.seal', mkey CHAR(64) PATH '$.mkey'
        )) r WHERE CAST(r.seal AS BINARY)=CAST(q.seal AS BINARY)
          OR (q.prompt_version=${PLATFORM_PROMPT_VERSION} AND CAST(r.mkey AS BINARY)=CAST(q.mkey AS BINARY))
      )`;
}

async function queueCounts(db: Pick<Prisma.TransactionClient, "$queryRaw">, source: Prisma.Sql) {
  const [counts] = await db.$queryRaw<{ pending: bigint; retry: bigint; stopped: bigint }[]>`
    SELECT COUNT(CASE WHEN q.attempts=0 THEN 1 END) pending,
      COUNT(CASE WHEN q.attempts BETWEEN 1 AND ${maxInquiryAttempts - 1} THEN 1 END) retry,
      COUNT(CASE WHEN q.attempts>=${maxInquiryAttempts} THEN 1 END) stopped
      ${source}`;
  return counts;
}

export async function readInquiryQueueCounts(userId: bigint, day?: string) {
  return queueCounts(prisma, await queueSource(userId, day));
}

export async function readInquiryQueue(userId: bigint, page: number) {
  const queue = await queueSource(userId);
  const pageSize = 25;
  return prisma.$transaction(async (tx) => {
    const counts = await queueCounts(tx, queue);
    const lastPage = Math.max(1, Math.ceil(Number(counts.pending + counts.retry + counts.stopped) / pageSize));
    const current = Math.min(page, lastPage);
    const rows = await tx.$queryRaw<Row[]>`
      SELECT q.seal,q.account_id accountId,q.source_id sourceId,q.generation,q.source,
        q.prompt_version version,COALESCE(m.subject,a.subject) subject,q.occurred_at at,q.attempts,q.failure
      ${queue}
      ORDER BY (q.attempts>=${maxInquiryAttempts}) DESC,(q.attempts>0) DESC,
        q.occurred_at DESC,q.source_id DESC,q.prompt_version,q.seal
      LIMIT ${pageSize} OFFSET ${(current - 1) * pageSize}`;
    return { counts, current, lastPage, rows };
  });
}
