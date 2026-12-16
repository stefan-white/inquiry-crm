import Link from "next/link";
import SourceReturnLink from "@/components/SourceReturnLink";
import { redirect } from "next/navigation";
import { getUserFromCookie } from "@/lib/auth";
import { formatMailTime, withMailReturn } from "@/lib/customer-mail/original-navigation";
import { readOwnershipReview } from "@/lib/customer-mail/ownership-review";
import { getTeamUserContext } from "@/lib/team-permissions";
import CompanyReview from "./CompanyReview";
import SiteForwardReview from "./SiteForwardReview";
import ParticipantReview from "./ParticipantReview";
import TeamReplyReview from "./TeamReplyReview";
import ForwardCorrespondence from "../../ForwardCorrespondence";

const path = "/dashboard/operations/customer-ownership";
const pageSize = 20;
const recipientReason = {
  historical: "历史销售邮箱，接续人员待核",
  unmatched: "企业邮箱未匹配当前业务员",
  multiple: "主收件人不唯一",
};

export default async function CustomerOwnership({ searchParams }: { searchParams: Promise<{ page?: string; status?: string; thread?: string; customer?: string }> }) {
  const user = await getUserFromCookie();
  const context = user && await getTeamUserContext(user);
  if (!context) redirect("/login");
  if (!context.isCompanyManager) redirect("/dashboard");
  const params = await searchParams;
  if (params.status === "cross-mailbox") return <TeamReplyReview context={context} />;
  if (params.status === "participants") return <ParticipantReview context={context} page={params.page} thread={params.thread} />;
  if (params.status === "website") return <SiteForwardReview context={context} page={params.page} thread={params.thread} />;
  if (params.status === "company") return <CompanyReview context={context} customer={params.customer} page={params.page} />;
  const selectedThread = typeof params.thread === "string" && /^[1-9]\d{0,19}$/.test(params.thread) ? params.thread : undefined;
  const data = await readOwnershipReview(context, new Date(), selectedThread);
  if (!data) redirect("/dashboard/operations");

  const status = params.status === "all" || params.status === "identity" || params.status === "recipient" ? params.status : "";
  const conflicts = data.rows.filter(row => row.conflict);
  const rows = status === "all" ? data.rows : conflicts;
  const count = status === "identity" ? data.ambiguous.length : status === "recipient" ? data.unresolvedForwards.length : rows.length;
  const pages = Math.max(1, Math.ceil(count / pageSize));
  const requested = typeof params.page === "string" && /^[1-9]\d{0,8}$/.test(params.page) ? Number(params.page) : 1;
  const page = Math.min(requested, pages);
  const pageUrl = (value: number) => `${path}?page=${value}${status ? `&status=${status}` : ""}`;
  const returnTo = pageUrl(page);
  const customerUrl = (id: bigint) => `/dashboard/customers/${id}?${new URLSearchParams({ returnTo })}`;
  const threadUrl = (id: string) => `${returnTo}&thread=${id}#forward-mail-thread`;
  const offset = (page - 1) * pageSize;

  return <main className="mx-auto max-w-4xl space-y-4">
    <Link href="/dashboard/operations" className="text-[#422874]">← 运营工作台</Link>
    <h1 className="text-2xl font-semibold">历史客户归属核对</h1>
    <nav aria-label="归属核对范围" className="flex flex-wrap gap-4 text-[#422874]">
      <Link href="/dashboard/mail/coverage" prefetch={false}>收件归档核对</Link>
      <Link href={path} prefetch={false} aria-current={!status ? "page" : undefined}>负责人待核（{conflicts.length}）</Link>
      <Link href={`${path}?status=all`} prefetch={false} aria-current={status === "all" ? "page" : undefined}>有邮件依据（{data.rows.length}）</Link>
      <Link href={`${path}?status=identity`} prefetch={false} aria-current={status === "identity" ? "page" : undefined}>共享邮箱待核（{data.ambiguous.length}）</Link>
      <Link href={`${path}?status=company`} prefetch={false}>同名公司核对</Link>
      <Link href={`${path}?status=website`} prefetch={false}>官网转发与回复</Link>
      <Link href={`${path}?status=participants`} prefetch={false}>多人转发与实际回复</Link>
      <Link href={`${path}?status=cross-mailbox`} prefetch={false}>跨邮箱回复核对</Link>
      <Link href={`${path}?status=recipient`} prefetch={false} aria-current={status === "recipient" ? "page" : undefined}>转发收件人待核（{data.unresolvedForwards.length}）</Link>
    </nav>
    <p className="text-sm">按联系人完整邮箱关联已登记的采购公司。转发主收件人和实际回信人分别列出，档案负责人由运营核对。</p>
    {data.mailState !== "ready" && <p role="status">运营询盘索引待就绪，转发依据可能尚未收齐。</p>}
    {selectedThread && <section id="forward-mail-thread" aria-label="转发后的对客往来" className="space-y-3 rounded border border-gray-200 bg-white p-4">
      <h2 className="font-semibold">{data.thread ? `${data.thread.customer} · 转发后的对客往来` : "转发后的对客往来"}</h2>
      <ForwardCorrespondence thread={data.thread} returnTo={threadUrl(selectedThread)} />
      <Link href={returnTo} prefetch={false} className="text-[#422874]">收起往来</Link>
    </section>}
    {status === "recipient" ? (count ? <ul className="divide-y rounded border border-gray-200 bg-white px-4">
      {data.unresolvedForwards.slice(offset, offset + pageSize).map(row => <li key={row.requestHref} className="space-y-2 py-4">
        <h2 className="font-semibold">{row.subject}</h2>
        <div className="flex flex-wrap gap-3 text-sm text-[#422874]">
          {row.customer && <Link href={customerUrl(row.customer.id)} prefetch={false}>{row.customer.title}</Link>}
          <Link prefetch={false} href={withMailReturn(row.requestHref, returnTo)}>查看采购原信</Link>
        </div>
        <ul className="space-y-1 text-sm">
          {row.proofs.map(proof => <li key={proof.id} className="flex flex-wrap gap-x-3">
            <span>{recipientReason[proof.reason]}</span>
            <time dateTime={proof.at}>{formatMailTime(proof.at)} 北京时间</time>
            <Link prefetch={false} className="text-[#422874]"
              href={withMailReturn(`/dashboard/mail/archive?id=${proof.id}`, returnTo)}>查看转发原件</Link>
          </li>)}
        </ul>
      </li>)}
    </ul> : <p>当前已匹配的企业内部转发暂无收件人待核记录。</p>) : status === "identity" ? (count ? <ul className="divide-y rounded border border-gray-200 bg-white px-4">
      {data.ambiguous.slice(offset, offset + pageSize).map(row => <li key={row.peer} className="space-y-2 py-4">
        <h2 className="break-all font-semibold">{row.peer}</h2>
        <ul className="flex flex-wrap gap-3 text-sm text-[#422874]">
          {row.customers.map(customer => <li key={String(customer.id)}>
            <Link href={customerUrl(customer.id)} prefetch={false}>{customer.title}</Link>
          </li>)}
        </ul>
      </li>)}
    </ul> : <p>当前邮件依据中的联系人邮箱暂无多档案冲突。</p>) : (rows.length ? <ul className="divide-y rounded border border-gray-200 bg-white px-4">
      {rows.slice(offset, offset + pageSize).map(row => <li key={String(row.id)} className="space-y-2 py-4">
        <h2><Link className="font-semibold text-[#422874]" prefetch={false}
          href={customerUrl(row.id)}>{row.title}</Link></h2>
        <p className="text-sm">档案负责人 {row.owner} · {row.conflict ? "存在其他经办依据，待核对" :
          row.accepted ? "已有接手回执" : "邮件经办与档案一致"}</p>
        <ul className="space-y-1 text-sm">
          {row.evidence.map(proof => <li key={`${proof.sellerId}/${proof.kind}`} className="flex flex-wrap gap-x-3">
            <span>{proof.kind === "forward" ? "转发主收件人" : "对客回信人"} {proof.seller}</span>
            <time dateTime={proof.at.toISOString()}>{formatMailTime(proof.at)} 北京时间</time>
            {proof.beforeHandoff && <span>接手前记录</span>}
            {proof.href ? <Link prefetch={false} className="text-[#422874]"
              href={withMailReturn(proof.href, returnTo)}>{proof.kind === "forward" ? "查看转发原件" : "查看回信原件"}</Link> :
              <span>原件由所属邮箱查看</span>}
            {proof.requestHref && <Link prefetch={false} className="text-[#422874]"
              href={withMailReturn(proof.requestHref, returnTo)}>查看采购原信</Link>}
            {proof.threadId && <SourceReturnLink className="text-[#422874]" href={threadUrl(proof.threadId)}>
              查看转发后的对客往来
            </SourceReturnLink>}
          </li>)}
        </ul>
      </li>)}
    </ul> : <p>{status === "all" ? "当前可核对的邮件中暂无已关联档案的经办依据。" : "当前可核对的邮件中暂无负责人待核记录。"}</p>)}
    {pages > 1 && <nav aria-label="归属核对分页" className="flex gap-4">
      {page > 1 && <Link href={pageUrl(page - 1)} prefetch={false}>上一页</Link>}
      <span>第 {page} / {pages} 页</span>
      {page < pages && <Link href={pageUrl(page + 1)} prefetch={false}>下一页</Link>}
    </nav>}
  </main>;
}
