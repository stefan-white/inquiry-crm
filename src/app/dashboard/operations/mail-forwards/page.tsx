import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { localFolder } from "@/lib/customer-mail/store";
import { briefingScope } from "@/lib/customer-mail/briefing";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Prisma } from "@/generated/prisma/client";
import { getUserFromCookie } from "@/lib/auth";
import { formatMailTime, withMailReturn } from "@/lib/customer-mail/original-navigation";
import { prisma } from "@/lib/prisma";
import { getTeamUserContext } from "@/lib/team-permissions";
import { forwardRecipientRoles } from "@/lib/customer-mail/operator-forwards";

const path = "/dashboard/operations/mail-forwards";
const statuses: Record<string, string> = {
  assigned: "已登记分配，待业务员接手",
  assigned_matter: "已接续采购事项，待业务员接手",
  same_matter: "同一原信已接续采购事项",
  same_owner: "已记录转发，现有负责人一致",
  historical_verified: "历史转发已核实，保留现有指派",
  owner_conflict: "客户负责人冲突，待核对",
  task_conflict: "首联状态或负责人冲突，待核对",
  task_pending: "已匹配原信，首联任务待核对",
  original_pending: "采购原信待核对",
  recipient_pending: "主收件人待核对",
  evidence_changed: "转发或采购原信依据有变，已停止自动分配，请核对原件",
  recipient_changed: "主收件人账号已变更或不在岗，已停止自动分配",
};

type Receipt = {
  archiveId: bigint;
  subject: string;
  at: Date;
  taskId: bigint | null;
  matterId: bigint | null;
  matterCustomerId: bigint | null;
  requestHref: string | null;
  primaryName: string | null;
  notified: unknown;
  recipients: unknown;
  status: string;
  retryAt: Date | null;
  retryCount: number;
};

function ccUserIds(value: unknown) {
  const ids = typeof value === "string" ? JSON.parse(value) as unknown : value;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string" && /^\d{1,20}$/.test(id)) : [];
}

export default async function MailForwardsPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const user = await getUserFromCookie();
  const context = user && await getTeamUserContext(user);
  if (!context) redirect("/login");
  if (!context.isCompanyManager) redirect("/dashboard");
  const boxes=await prisma.mailAccount.findMany({where:{userId:context.userId,status:1,deletedAt:null},orderBy:{id:"asc"},select:{id:true,email:true}});
  const review=await readFile(join(localFolder(),"daily-briefings",briefingScope(context,boxes),"review.json"),"utf8")
    .then(data=>z.object({checked:z.iso.datetime(),review:z.array(z.object({href:z.string().regex(/^\/dashboard\//),reason:z.string(),at:z.iso.datetime()}))}).parse(JSON.parse(data))).catch(()=>null);
  const { page } = await searchParams;
  const requested = typeof page === "string" && /^[1-9]\d{0,8}$/.test(page) ? Number(page) : 1;
  const visible = Prisma.sql`FROM operator_forward_receipts f
    JOIN mail_accounts b ON b.id=f.account_id AND b.user_id=f.user_id
      AND b.archive_generation=f.generation AND b.deleted_at IS NULL
    JOIN mail_folder_messages m ON m.id=f.archive_id AND m.account_id=f.account_id
      AND m.user_id=f.user_id AND m.connection_version=f.generation AND m.kind='sent'`;
  const pageSize = 25;
  const { current, pages, rows, names } = await prisma.$transaction(async tx => {
    const [count] = await tx.$queryRaw<{ total: bigint }[]>`SELECT COUNT(*) total ${visible} WHERE f.user_id=${context.userId}`;
    const pages = Math.max(1, Math.ceil(Number(count.total) / pageSize));
    const current = Math.min(requested, pages);
    const rows = await tx.$queryRaw<Receipt[]>`
      SELECT f.archive_id archiveId,m.subject,f.occurred_at at,f.task_id taskId,f.matter_id matterId,s.customer_id matterCustomerId,
        f.request_href requestHref,f.notified_user_ids notified,
        JSON_OBJECT('to',m.recipients->'$.to','cc',m.recipients->'$.cc') recipients,
        f.retry_at retryAt,f.retry_count retryCount,
        COALESCE(u.nickname,u.username) primaryName,f.status ${visible} LEFT JOIN users u ON u.id=f.primary_user_id
        LEFT JOIN sales_matters s ON s.id=f.matter_id
      WHERE f.user_id=${context.userId} ORDER BY f.occurred_at DESC,f.archive_id DESC
      LIMIT ${pageSize} OFFSET ${(current - 1) * pageSize}`;
    const notified = [...new Set(rows.flatMap(row => ccUserIds(row.notified)))].map(id => BigInt(id));
    const people = await tx.user.findMany({ where: { id: { in: notified } }, select: { id: true, email: true, username: true, nickname: true } });
    const names = new Map(people.map(person => [String(person.id), person]));
    return { current, pages, rows, names };
  });
  return <main className="mx-auto max-w-4xl space-y-4">
    <Link href="/dashboard/operations" className="text-[#422874]">← 运营工作台</Link>
    <h1 className="text-2xl font-semibold">运营邮件转发记录</h1>
    {review ? <details className="rounded border border-gray-200 bg-white p-4">
      <summary>首联与采购归属待核 · {review.review.length} 条 · {formatMailTime(review.checked)}</summary>
      <p>先核对在办事项、个人发件和其他沟通渠道，避免重复派单或催办。</p>
      <ul>{review.review.map(i=><li key={i.href} className="py-1"><Link prefetch={false} href={i.href}>{formatMailTime(i.at)} · {i.reason} ↗</Link></li>)}</ul>
    </details> : <p>首联对账结果暂不可用</p>}
    {rows.length ? <ul className="divide-y rounded border border-gray-200 bg-white px-4">
      {rows.map(row => {
        // An address in Cc is evidence of notification only. Map names only within this receipt.
        const listed = ccUserIds(row.notified).flatMap(id => names.get(id) || []);
        const headers = typeof row.recipients === "string" ? JSON.parse(row.recipients) : row.recipients;
        const cc = forwardRecipientRoles(headers).notified.map(address => {
          const person = listed.find(p => p.email?.trim().toLowerCase() === address);
          return person ? person.nickname || person.username : address + "（未关联业务员）";
        });
        return <li key={String(row.archiveId)} className="space-y-1 py-3">
          <Link className="font-semibold text-[#422874]" prefetch={false}
            href={withMailReturn(`/dashboard/mail/archive?id=${row.archiveId}`, `${path}?page=${current}`)}>{row.subject || "无主题"}</Link>
          <p className="text-sm">{formatMailTime(row.at)} 北京时间 · {statuses[row.status] || "待核对"}
            {row.matterId && !row.matterCustomerId && " · 客户身份待核"}</p>
          {!row.retryAt && row.status==="original_pending" && <p>原信无法唯一匹配，请核对同主题邮件，暂不自动分配。</p>}
          {row.retryAt ? <p className="text-sm text-gray-600">下次自动核对时间为 {formatMailTime(row.retryAt)} 北京时间，采集完成后执行。</p>
            : row.retryCount > 0 && <p className="text-sm text-gray-600">已自动核对 {row.retryCount} 次
              {["task_pending", "original_pending"].includes(row.status) && "，仍缺少分配依据，请人工核对。"}</p>}
          <p className="break-all text-sm">主收件人 {row.primaryName || "待核对"}{cc.length ? ` · 抄送知会 ${cc.join("、")}` : ""}</p>
          <div className="flex flex-wrap gap-3 text-sm text-[#422874]">
            {row.requestHref?.startsWith("/dashboard/mail/") && <Link prefetch={false}
              href={withMailReturn(row.requestHref, `${path}?page=${current}`)}>核对采购原信</Link>}
            {row.taskId && <Link href={`/dashboard/followups/first-contact?task=${row.taskId}`}>核对首联任务</Link>}
            {row.matterId && <Link href={`/dashboard/operations?matter=${row.matterId}#team-sales-matters`}>查看采购事项</Link>}
          </div>
        </li>;
      })}
    </ul> : <p>当前邮箱暂无可查看的转发登记。</p>}
    {pages > 1 && <nav className="flex gap-4" aria-label="运营邮件转发记录分页">
      {current > 1 && <Link href={`${path}?page=${current - 1}`}>上一页</Link>}
      <span>第 {current} / {pages} 页</span>
      {current < pages && <Link href={`${path}?page=${current + 1}`}>下一页</Link>}
    </nav>}
  </main>;
}
