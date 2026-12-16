import { auditWecomWrite } from "@/lib/wecom-operation";
import { NextRequest } from "next/server";
import {
  getUserFromRequest,
  unauthorized,
  success,
  fail,
} from "@/lib/api-utils";
import { authorizeWebsiteHumanOrigin } from "@/lib/website-lead-http";
import { prisma } from "@/lib/prisma";
import { setCollection } from "@/lib/collection";
import { currentInbox } from "@/lib/customer-mail/store";
import { Prisma } from "@/generated/prisma/client";
export async function GET(req: NextRequest) {
  const user = await getUserFromRequest(req);
  if (!user) return unauthorized();
  const userId = BigInt(user.userId);
  const [boxes, plans, beat, coverage] = await prisma.$transaction([
    prisma.mailAccount.findMany({
      where: { userId, deletedAt: null },
      select: { id: true, email: true, status: true, connectionVersion: true },
      orderBy: { id: "asc" },
    }),
    prisma.collectionPlan.findMany({ where: { userId } }),
    prisma.collectionHeartbeat.findUnique({ where: { name: "inbox" } }),
    prisma.$queryRaw<{ accountId: bigint; kind: string; count: bigint; first: Date; last: Date }[]>`
      SELECT b.id accountId,'collected' kind,COUNT(*) count,MIN(m.received_at) first,MAX(m.received_at) last
      FROM mail_accounts b JOIN mail_messages m ON m.account_id=b.id AND m.user_id=b.user_id
      WHERE b.user_id=${userId} AND b.deleted_at IS NULL AND ${Prisma.raw(currentInbox)}
      GROUP BY b.id
      UNION ALL
      SELECT b.id,CASE WHEN a.kind IN ('inbox','sent') THEN a.kind ELSE 'other' END,
        COUNT(*),MIN(a.occurred_at),MAX(a.occurred_at)
      FROM mail_accounts b JOIN mail_folder_messages a ON a.account_id=b.id AND a.user_id=b.user_id
        AND a.connection_version=b.archive_generation
      WHERE b.user_id=${userId} AND b.deleted_at IS NULL
      GROUP BY b.id,CASE WHEN a.kind IN ('inbox','sent') THEN a.kind ELSE 'other' END`,
  ]);
  const byId = new Map(plans.map((p) => [p.accountId, p]));
  return success({
    online: !!beat && Date.now() - beat.seenAt.getTime() < 120000,
    boxes: boxes.map((b) => {
      const plan = byId.get(b.id);
      const p = plan?.connectionVersion === b.connectionVersion ? plan : undefined;
      return {
        id: String(b.id),
        email: b.email,
        ready: b.status === 1,
        enabled: p?.enabled ?? false,
        result: p?.result ?? "off",
        lastRun: p?.lastRunAt ?? null,
        nextRun: p?.enabled ? p.nextRunAt : null,
        handled: p?.lastHandled ?? 0,
        sent: p?.sentStatus ?? "waiting",
        coverage: Object.fromEntries(coverage.filter(row => row.accountId === b.id).map(row =>
          [row.kind, { count: Number(row.count), first: row.first.toISOString(), last: row.last.toISOString() }])),
      };
    }),
  });
}
async function handlePUT(req: NextRequest) {
  const user = await getUserFromRequest(req);
  if (!user) return unauthorized();
  try {
    authorizeWebsiteHumanOrigin(req);
  } catch {
    return fail("来源不匹配", 403);
  }
  const body = await req.json().catch(() => null);
  if (
    !body ||
    typeof body.accountId !== "string" ||
    !/^\d{1,19}$/.test(body.accountId) ||
    typeof body.enabled !== "boolean"
  )
    return fail("无效的邮箱配置");
  const r = await setCollection(
    BigInt(user.userId),
    BigInt(body.accountId),
    body.enabled,
  );
  return r === "ok"
    ? success(null)
    : r === "missing"
      ? fail("邮箱不存在", 404)
      : fail("请先启用邮箱", 409);
}

export const PUT = auditWecomWrite(handlePUT);
