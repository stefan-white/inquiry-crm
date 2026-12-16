import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import type { TeamUserContext } from "@/lib/team-permissions";
import { readParticipantReview } from "@/lib/customer-mail/forward-correspondence";
import { operationsAccess } from "@/lib/customer-mail/query";
import { formatMailTime, withMailReturn } from "@/lib/customer-mail/original-navigation";
import ForwardCorrespondence from "../../ForwardCorrespondence";
import ForwardSentScope from "../../ForwardSentScope";

const path = "/dashboard/operations/customer-ownership";
const link = "break-words text-[#422874] underline underline-offset-4";
const pageSize = 20;

export default async function ParticipantReview({ context, page, thread }: {
  context: TeamUserContext; page?: string; thread?: string;
}) {
  if (!await operationsAccess(context)) redirect("/dashboard/operations");
  const participants = await readParticipantReview(context,thread);
  const rows = [...Map.groupBy(participants, row => row.id)].map(([id, people]) => {
    const [first] = people;
    const responders = [...new Set(people.filter(person => person.responded).map(person => person.seller))];
    return { id, people, responders, subject:first.subject, at:first.sentAt, to:first.to, cc:first.cc };
  });
  const selected = rows.find(row => row.id === thread);
  if (thread && !selected) notFound();
  const totalPages = Math.max(1,Math.ceil(rows.length / pageSize));
  const current = selected ? Math.floor(rows.indexOf(selected)/pageSize)+1 :
    Math.min(totalPages,typeof page === "string" && /^[1-9]\d{0,8}$/.test(page) ? Number(page) : 1);
  const multiple = rows.filter(r => r.to.length > 1);
  const responded = rows.filter(r => r.responders.length > 0);
  const list = (p:number) => path + "?status=participants&page=" + p;
  const detail = (id:string) => list(current) + "&thread=" + id + "#forward-mail-thread";
  const role = (to:string[]) => to.length > 1 ? "多人直收，主责待核" : "本次转发主收件人 " + to[0];
  return <main className="mx-auto max-w-4xl space-y-4">
    <Link href={path} prefetch={false} className={link}>← 历史客户归属核对</Link>
    <h1 className="text-2xl font-semibold text-[#422874]">多人转发与实际回复</h1>
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {([["转发原件",rows.length],["多位直接收件人",multiple.length],["已核实对外发件",responded.length],
        ["回复待核",rows.length-responded.length]] as const).map(([title,count]) =>
        <div key={title} className="rounded-lg border bg-white p-3 text-sm">{title}
          <strong className="mt-1 block text-xl text-[#422874]">{count} 封</strong></div>)}
    </div>
    <p className="border-l-2 border-[#EE9000] pl-3 text-sm">仅显示运营发件与在岗业务员收件能对应的多人或带抄送转发。同一封转发只计一次。多人直收中有 {multiple.filter(row=>row.responders.length).length} 封已核实对外发件，主责仍待核。抄送只作协助或知会，发件本身不改变客户归属，也不代表成交或已交付。</p>
    {selected && <section id="forward-mail-thread" aria-label="转发与回复原件" className="space-y-3 rounded-lg border bg-white p-4">
      <h2 className="break-words text-lg font-semibold">{selected.subject}</h2>
      <p className="break-words">{role(selected.to)}</p>
      <p className="break-words">直接收件人 · {selected.to.join("、")}</p>
      <p className="break-words">抄送 · {selected.cc.join("、") || "无"}</p>
      <Link href={withMailReturn("/dashboard/mail/archive?id="+selected.id,detail(selected.id))} className={link} prefetch={false}>查看运营转发原件</Link>
      {selected.people.map(person => <div key={person.seller} className="space-y-2 border-t pt-3">
        <h3 className="break-words font-semibold">{person.seller} · {person.role === "copy" ? "抄送" : "直收"}</h3>
        {person.reason && <p>{person.reason}，请另核实沟通情况。</p>}
        {!person.responded && <ForwardSentScope scope={person.scope} returnTo={detail(selected.id)} />}
        {person.thread?.incomplete && <p className="border-l-2 border-[#EE9000] pl-2">部分托管副本待核，只列出已匹配的原件。</p>}
        {!!person.thread?.entries.length && <ForwardCorrespondence participant thread={person.thread} returnTo={detail(selected.id)} />}
      </div>)}
      <Link href={list(current)+"#participant-"+selected.id} prefetch={false} className={link}>返回本次转发</Link>
    </section>}
    <ul className="divide-y rounded-lg border bg-white px-4">{rows.slice((current-1)*pageSize,current*pageSize).map(row =>
      <li key={row.id} id={"participant-"+row.id} className="space-y-1 break-words py-4">
        <h2 className="font-semibold">{row.subject}</h2>
        <p className="text-sm">{formatMailTime(row.at)} 北京时间 · {role(row.to)}</p>
        <p>{row.responders.length ? "已核实发件人 · " + row.responders.join("、") : "回复待核"}
          {row.people.some(person=>person.thread?.incomplete) && " · 托管副本待核"}</p>
        <Link href={detail(row.id)} className={link} prefetch={false}>核对收件人及往来</Link>
      </li>)}</ul>
    {totalPages>1 && <nav className="flex gap-4" aria-label="多人转发分页">
      {current>1 && <Link className={link} href={list(current-1)}>上一页</Link>}
      <span>第 {current} / {totalPages} 页</span>
      {current<totalPages && <Link className={link} href={list(current+1)}>下一页</Link>}
    </nav>}
  </main>;
}
