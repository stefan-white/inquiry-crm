import Link from "next/link";
import { redirect } from "next/navigation";
import type { TeamUserContext } from "@/lib/team-permissions";
import { formatMailTime, withMailReturn } from "@/lib/customer-mail/original-navigation";
import { readTeamReplies } from "@/lib/customer-mail/read-team-replies";
import type { Letter } from "@/lib/customer-mail/team-replies";

const path = "/dashboard/operations/customer-ownership";
const review = path + "?status=cross-mailbox";

export default async function TeamReplyReview({ context }: { context: TeamUserContext }) {
  const rows = await readTeamReplies(context);
  if (!rows) redirect("/dashboard/operations");
  const confirmed = rows.filter(x => x.confirmed);
  const letters = new Set(confirmed.map(x => x.incoming.mid));
  return <main className="mx-auto max-w-4xl space-y-5 pb-12">
    <Link href={path} className="text-[#422874]">← 历史客户归属核对</Link>
    <h1 className="text-2xl font-semibold">跨邮箱回复核对</h1>
    <div className="rounded-xl bg-[#422874] p-5 text-white">
      <p className="font-semibold">已核回复头的客户来信 {letters.size} 封 · 涉及运营转发 {confirmed.length} 次 · 待核 {rows.length-confirmed.length} 次</p>
      <p className="mt-2 text-sm">仅列出经公共邮箱二次转发、原收件邮箱随后对客发件的记录。按客户来信去重，副本和转发不增加询盘。时间为北京时间。</p>
    </div>
    {!rows.length && <p>当前可见归档中没有匹配的转发与回复。缺少副本或引用时，仍需查看原件。</p>}
    {rows.map(({ incoming, handoff, copied, op, managed, answer, confirmed, chain, history }) => {
      const anchor = "relay-" + op.id;
      const back = review + "#" + anchor;
      const source = (mail: Letter, title: string) => <Link prefetch={false} className="font-medium text-[#422874] underline underline-offset-4"
        href={withMailReturn("/dashboard/mail/archive?id=" + mail.id, back)}>{title} #{mail.id}</Link>;
      return <section key={op.id} id={anchor} className="scroll-mt-20 space-y-3 rounded-xl border border-purple-100 bg-white p-5 [overflow-wrap:anywhere]">
        <h2 className="font-semibold text-lg">{incoming.subject}</h2>
        <p>转发给 <strong>{op.recipient}</strong> · {confirmed ? "实际回复邮箱" : "待核发件邮箱"} <strong>{answer.mailbox}</strong></p>
        <p className="border-l-4 border-[#EE9000] bg-orange-50 px-3 py-2 text-sm">{confirmed ?
          "回复头已核对。该回复只计入实际发件邮箱，转发接收人是否另行回复需单独核对。" :
          "引用正文吻合，缺少回复头。请打开原件核对，暂不计为已确认回复。"} 后续负责人待核，客户归属保持不变。</p>
        {!!history.length && <details className="rounded-lg bg-purple-50 px-3 py-2 text-sm">
          <summary className="cursor-pointer font-medium text-[#422874]">查看该来信之前的往来（{history.length} 封）</summary>
          <p className="mt-2">按回复头逐封回溯，最早可追到 {formatMailTime(history[0].at)}。多人参与的邮件仅用于核对往来。</p>
          <ol className="divide-y divide-purple-100">{history.map((item,i) => <li key={item.id} className="py-2">
            {formatMailTime(item.at)}　{source(item, item.kind === "sent" ? "较早对客发件" : "较早客户来信")}
            {" · "}{item.kind === "sent" ? item.recipient : item.sender}
            {i > 0 && <span> · 回复 #{history[i-1].id}</span>}
          </li>)}</ol>
        </details>}
        <ol className="divide-y divide-purple-100 text-sm">
          <li className="py-2">{formatMailTime(incoming.at)}　{source(incoming,"客户来信")} · {incoming.sender}
            {!!history.length && <span> · 回复 #{history[history.length-1].id}</span>}</li>
          <li className="py-2">{formatMailTime(handoff.at)}　{source(handoff,"转给公共邮箱")} · {source(copied,"公共邮箱收件")}</li>
          <li className="py-2">{formatMailTime(op.at)}　{source(op,"运营转发")} · {source(managed,"托管收件")}</li>
          {chain.map((item,i) => <li key={item.id} className="py-2">
            {formatMailTime(item.at)}　{source(item, i ? (item.kind === "sent" ? "后续对客发件" : "客户后续来信") : confirmed ? "直接回复客户" : "待核对客发件")}
            {item.parent && <span className="text-gray-600"> · 回复 #{i ? chain.find(x => x.mid === item.parent)?.id : incoming.id}</span>}
          </li>)}
        </ol>
      </section>;
    })}
  </main>;
}
