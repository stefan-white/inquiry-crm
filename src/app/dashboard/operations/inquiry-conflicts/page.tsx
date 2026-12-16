import Link from "next/link";
import { redirect } from "next/navigation";
import InquiryReviewButtons from "@/components/InquiryReviewButtons";
import { getUserFromCookie } from "@/lib/auth";
import { readTaskInquiryConflicts } from "@/lib/customer-mail/first-contact";
import { readInternalHandoffs } from "@/lib/customer-mail/task-internal-handoffs";
import { formatMailTime, withMailReturn } from "@/lib/customer-mail/original-navigation";
import { operationsAccess } from "@/lib/customer-mail/query";
import { getTeamUserContext } from "@/lib/team-permissions";

const path = "/dashboard/operations/inquiry-conflicts";

export default async function InquiryConflictsPage({ searchParams }: { searchParams: Promise<{ page?: string; status?: string }> }) {
  const user = await getUserFromCookie();
  const context = user && await getTeamUserContext(user);
  if (!context) redirect("/login");
  if (!await operationsAccess(context)) redirect("/dashboard");
  const { page: rawPage, status } = await searchParams;
  const reviewed = status === "reviewed";
  const requested = typeof rawPage === "string" && /^[1-9]\d{0,8}$/.test(rawPage) ? Number(rawPage) : 1;
  const { rows, page, pages } = await readTaskInquiryConflicts(context.userId, requested, reviewed);
  const internal = await readInternalHandoffs(rows.filter(row=>row.source==="archive").map(row=>({
    id:row.taskId, box:row.accountId, generation:row.generation, sourceOwner:context.userId,
    archived:row.sourceId, peer:row.peer, websiteId:row.websiteId, assigneeId:row.assigneeId,
  })), context.userId, true);
  const pageUrl = (number: number) => `${path}?page=${number}${reviewed ? "&status=reviewed" : ""}`;
  return <main className="mx-auto max-w-4xl space-y-4">
    <Link href="/dashboard/operations" className="text-[#422874]">← 运营工作台</Link>
    <h1 className="text-2xl font-semibold">首联判定冲突</h1>
    <nav aria-label="核对状态" className="flex gap-4 text-[#422874]">
      <Link href={path} aria-current={reviewed ? undefined : "page"}>待核对</Link>
      <Link href={`${path}?status=reviewed`} aria-current={reviewed ? "page" : undefined}>已核对</Link>
    </nav>
    {rows.length ? <ul className="divide-y rounded border border-gray-200 bg-white px-4">
      {rows.map(row => {
        const href = row.source === "archive" ? `/dashboard/mail/archive?id=${row.sourceId}` :
          `/dashboard/mail/evidence?${new URLSearchParams({
            id: String(row.sourceId), source: "inbox", account: String(row.accountId), generation: String(row.generation),
          })}`;
        return <li key={`${row.taskId}/${row.seal}`} className="space-y-2 py-4">
          <Link className="font-semibold text-[#422874]" prefetch={false}
            href={withMailReturn(href, pageUrl(page))}>{row.subject || "无主题"}</Link>
          <p className="text-sm">{formatMailTime(row.at)} 北京时间 · 首联依据列为询盘 · AI 判定为非询盘</p>
            {internal.has(row.taskId) && <p className="border-l-2 border-[#EE9000] bg-[#faf8fd] px-3 py-2 text-sm text-[#422874]">
              {internal.get(row.taskId)?.evidence?.initial ? "客户催办供应商问卷。" : "该来信有后续内部往来。"}
              内部回信不能证明已向客户回复。{internal.get(row.taskId)?.checkAssignment && "转发收件人与任务负责人不同。"}
              {!row.action && "请先查阅首联任务中的往来原件，核实是否仍需跟进。"}
            </p>}
          {row.action === "exclude" ? <p className="text-sm">人工确认非询盘 · 首联任务 #{String(row.taskId)} 已退出销售工作清单</p> :
            <Link className="text-sm text-[#422874]" href={`/dashboard/followups/first-contact?task=${row.taskId}`}>核对首联任务 #{String(row.taskId)}</Link>}
          {!row.action && <InquiryReviewButtons mkey={row.mkey} seal={row.seal} suggestion="" />}
          {row.action === "include" && <p className="text-sm">人工确认询盘</p>}
        </li>;
      })}
    </ul> : <p>{reviewed ? "当前邮箱暂无已核对的首联判定冲突。" : "当前邮箱暂无待人工核对的首联判定冲突。"}</p>}
    {pages > 1 && <nav className="flex gap-4" aria-label="首联判定冲突分页">
      {page > 1 && <Link href={pageUrl(page - 1)}>上一页</Link>}
      <span>第 {page} / {pages} 页</span>
      {page < pages && <Link href={pageUrl(page + 1)}>下一页</Link>}
    </nav>}
  </main>;
}
