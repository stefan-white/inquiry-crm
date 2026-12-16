import Link from "next/link";
import type { readSentScope } from "@/lib/customer-mail/forward-sent-scope";
import { formatMailTime, withMailReturn } from "@/lib/customer-mail/original-navigation";

export default function ForwardSentScope({ scope, returnTo }: {
  scope: Awaited<ReturnType<typeof readSentScope>>;
  returnTo: string;
}) {
  if (!scope) return <p className="text-sm">当前可见范围内无法唯一核实发件绑定，回复情况待核。</p>;
  const { summary: s, hits } = scope;
  const date = (value: Date) => formatMailTime(value).slice(0,10);
  const label = scope.managed ? "托管邮箱" : "本人邮箱";
  const progress = !s.enabled ? "未启用或绑定已变化" : s.status === "missing" ? "未找到已发送文件夹" :
    s.status === "failed" ? "最近采集失败" : s.status === "ok" ? "最近采集成功" : "采集状态待核";
  return <section aria-label="发件检查范围" className="my-3 space-y-3 rounded-lg border border-[#422874]/20 bg-white p-4 text-sm">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h3 className="font-semibold text-[#422874]">发件检查范围 · {label}</h3>
      <span>{progress}{s.lastRunAt && " · "+formatMailTime(s.lastRunAt)+" 北京时间"}</span>
    </div>
    {s.firstAt && s.lastAt ? <>
      <p>已发送归档共 {Number(s.total)} 封，最早 {date(s.firstAt)}，最晚 {date(s.lastAt)}。按邮件标识去重。</p>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {([["转发后发件", s.subsequent],["直接引用本次转发", s.direct],
          ["发给同一地址", scope.identifiable ? s.addressed : null],
          ["抄送同一地址", scope.identifiable ? s.copied : null]] as const).map(([title,value]) =>
          <div key={title} className="rounded-md bg-[#422874]/5 px-3 py-2">
            <span>{title}</span><strong className="block text-lg text-[#422874]">{value===null?"待核":Number(value)+" 封"}</strong>
          </div>)}
      </div>
      <p>从 {formatMailTime(scope.after)} 北京时间起核对。各项可能重叠，最早和最晚日期不代表中间每封都已采集。</p>
      {!scope.identifiable && <p>未能核实唯一的外部联系地址，暂不按地址匹配。</p>}
      {hits.length>0 && <>
        <h4 className="border-l-2 border-[#EE9000] pl-2 font-semibold">同一收件地址的发件线索</h4>
        <p>仅列最早的 {hits.length} 封可单独核对的原件。同一地址可能涉及多笔需求，以下线索不计入已核实回复。</p>
        <ul className="divide-y">{hits.map(hit=><li key={String(hit.id)} className="space-y-1 py-2">
          <p>{formatMailTime(hit.at)} · {hit.direct?"直接引用本次转发":hit.other?"回复的是其他邮件":"未见直接回复头"}</p>
          <Link className="block break-all text-[#422874] underline underline-offset-4" prefetch={false}
            href={withMailReturn("/dashboard/mail/archive?id="+hit.id,returnTo)}>
            查看发件线索 #{String(hit.id)} · {hit.subject || "无主题"}
          </Link>
        </li>)}</ul>
      </>}
    </> : <p>当前绑定未查到可用发件原件。需核对邮箱覆盖范围和采集状态。</p>}
  </section>;
}
