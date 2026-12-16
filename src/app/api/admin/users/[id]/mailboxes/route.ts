import { NextRequest } from "next/server";
import {
  getAdminFromRequest,
  getPagination,
  unauthorized,
  success,
  fail,
} from "@/lib/api-utils";
import { provisionMailbox } from "@/lib/imap/accounts";
import { authorizeWebsiteHumanOrigin } from "@/lib/website-lead-http";
import { setCollection } from "@/lib/collection";
import { prisma } from "@/lib/prisma";
type Args = { params: Promise<{ id: string }> };
async function target(req: NextRequest, args: Args) {
  if (!(await getAdminFromRequest(req))) return unauthorized();
  const { id } = await args.params;
  if (!/^[1-9]\d{0,18}$/.test(id)) return fail("无效的业务员", 400);
  return BigInt(id);
}
export async function POST(req: NextRequest, args: Args) {
  const uid = await target(req, args);
  return typeof uid === "bigint" ? provisionMailbox(req, uid) : uid;
}
export async function PUT(req: NextRequest, args: Args) {
  const uid = await target(req, args);
  if (typeof uid !== "bigint") return uid;
  try {
    authorizeWebsiteHumanOrigin(req);
  } catch {
    return fail("来源不匹配", 403);
  }
  const b = await req.json().catch(() => null);
  if (
    !b ||
    typeof b.accountId !== "string" ||
    !/^\d{1,19}$/.test(b.accountId) ||
    typeof b.enabled !== "boolean"
  )
    return fail("无效的邮箱配置");
  const r = await setCollection(uid, BigInt(b.accountId), b.enabled);
  return r === "ok" ? success(null) : fail("邮箱不存在或已停用", 409);
}
export async function GET(req: NextRequest, args: Args) {
  const uid = await target(req, args);
  if (typeof uid !== "bigint") return uid;
  const { page, pageSize, skip } = getPagination(req);
  const [boxes, plans, events, count] = await prisma.$transaction([
    prisma.mailAccount.findMany({
      where: { userId: uid, deletedAt: null },
      select: { id: true, email: true, status: true },
    }),
    prisma.collectionPlan.findMany({
      where: { userId: uid },
      select: {
        accountId: true,
        enabled: true,
        result: true,
        sentStatus: true,
      },
    }),
    prisma.$queryRaw<
      {
        id: bigint;
        customer: string;
        title: string;
        at: Date;
        operator: string | null;
      }[]
    >`
      SELECT a.id,c.customer_name AS customer,a.title,a.occurred_at AS at,a.content AS operator FROM customer_activities a JOIN customers c ON a.customer_id=c.id
      WHERE a.user_id=${uid} AND a.mail_key IS NOT NULL AND c.deleted_at IS NULL ORDER BY a.occurred_at DESC,a.id DESC LIMIT ${pageSize} OFFSET ${skip}`,
    prisma.$queryRaw<
      { n: bigint }[]
    >`SELECT COUNT(*) AS n FROM customer_activities a JOIN customers c ON c.id=a.customer_id WHERE a.user_id=${uid} AND a.mail_key IS NOT NULL AND c.deleted_at IS NULL`,
  ]);
  const m = new Map(plans.map((p) => [p.accountId, p]));
  return success({
    page,
    total: Number(count[0].n),
    boxes: boxes.map((b) => ({
      id: String(b.id),
      email: b.email,
      enabled: m.get(b.id)?.enabled ?? false,
      status: b.status,
      result: m.get(b.id)?.result ?? "off",
      sent: m.get(b.id)?.sentStatus ?? "waiting",
    })),
    events: events.map((e) => ({ ...e, id: String(e.id) })),
  });
}
