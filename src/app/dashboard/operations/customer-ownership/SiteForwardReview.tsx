import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { readSiteForwardReview } from "@/lib/customer-mail/forward-correspondence";
import { formatMailTime, withMailReturn } from "@/lib/customer-mail/original-navigation";
import { operationsAccess } from "@/lib/customer-mail/query";
import type { TeamUserContext } from "@/lib/team-permissions";
import ForwardCorrespondence from "../../ForwardCorrespondence";
import ForwardSentScope from "../../ForwardSentScope";

const path = "/dashboard/operations/customer-ownership";
const pageSize = 20;
const href = (page: number) => path + "?status=website&page=" + page;
const style = "break-words text-[#422874] underline underline-offset-4";

export default async function SiteForwardReview({ context, page, thread }: {
  context: TeamUserContext; page?: string; thread?: string;
}) {
  if (!await operationsAccess(context)) redirect("/dashboard/operations");
  const rows = await readSiteForwardReview(context,thread);
  const grouped = Map.groupBy(rows, row => row.source);
  const replied = rows.filter(row => row.responded);
  const selected = thread && rows.find(row => row.id === thread);
  if (thread && !selected) notFound();
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const current = selected ? Math.floor(rows.indexOf(selected) / pageSize) + 1 :
    Math.min(pages, typeof page === "string" && /^[1-9]\d{0,8}$/.test(page) ? Number(page) : 1);
  const back = href(current);
  const detail = (id: string) => back + "&thread=" + id + "#forward-mail-thread";
  return <main className="mx-auto max-w-4xl space-y-4">
    <Link href={path} prefetch={false} className={style}>← 历史客户归属核对</Link>
    <h1 className="text-2xl font-semibold text-[#422874]">官网转发与回复</h1>
    <p>官网原信 {grouped.size} 封 · 转发 {rows.length} 次 · 已核实对客发件 {replied.length} 次 · 其余待核 {rows.length - replied.length} 次</p>
    <p className="border-l-2 border-[#EE9000] pl-3 text-sm">仅列出能核实原表单、运营发件和唯一主收件人收件的转发。重复转发分别展示，共用一封原信。每次转发按有无对客发件统计，收讫和交付另行核对。</p>
    {selected && <section id="forward-mail-thread" aria-label="官网转发后的往来" className="space-y-3 rounded border bg-white p-4">
      <h2 className="break-words font-semibold">{selected.subject} · {selected.seller}</h2>
      <div className="flex flex-wrap gap-4">
        <Link prefetch={false} className={style} href={withMailReturn(selected.source,detail(selected.id))}>查看官网原信</Link>
        <Link prefetch={false} className={style} href={withMailReturn("/dashboard/mail/archive?id="+selected.id,detail(selected.id))}>查看运营转发原件</Link>
      </div>
      {selected.incomplete && <p className="border-l-2 border-[#EE9000] pl-3">部分托管副本未能逐项核实。下方只列出已匹配的原件，往来记录可能不完整。</p>}
      {selected.unavailable ? <p>托管副本或往来证据不完整，回复情况待核。</p> :
        selected.thread?.entries.length ? <ForwardCorrespondence thread={selected.thread} returnTo={detail(selected.id)} /> :
        <p>已采集邮件中尚未发现直接引用本次转发且发给表单联系人的回复。请核对其他主题及沟通渠道。</p>}
      {!selected.responded && <ForwardSentScope scope={selected.scope} returnTo={detail(selected.id)} />}
      <Link prefetch={false} className={style} href={back+"#site-forward-"+selected.id}>返回本次转发</Link>
    </section>}
    <ul className="divide-y rounded border bg-white px-4">
      {rows.slice((current - 1) * pageSize,current * pageSize).map(row => <li id={"site-forward-"+row.id} key={row.id} className="space-y-2 py-4">
        <h2 className="break-words font-semibold">{row.subject}</h2>
        <p className="text-sm">原信 {formatMailTime(row.receivedAt)} · 转发 {formatMailTime(row.sentAt)} 北京时间</p>
        <p className="break-words">主收件人 {row.seller} · {row.responded ? "已核实对客发件" : "回复待核"}
          {row.incomplete && <span> · 托管副本待核</span>}
          {grouped.get(row.source)!.length > 1 && <span> · 同一原信共转发 {grouped.get(row.source)!.length} 次</span>}</p>
        <Link prefetch={false} href={detail(row.id)} className={style}>核对本次转发与往来</Link>
      </li>)}
    </ul>
    {pages > 1 && <nav className="flex gap-3" aria-label="官网转发分页">
      {current > 1 && <Link href={href(current-1)}>上一页</Link>}
      <span>第 {current} / {pages} 页</span>
      {current < pages && <Link href={href(current+1)}>下一页</Link>}
    </nav>}
  </main>;
}
