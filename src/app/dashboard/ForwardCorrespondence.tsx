import Link from "next/link";
import type { ForwardThread } from "@/lib/customer-mail/forward-correspondence";
import { formatMailTime, withMailReturn } from "@/lib/customer-mail/original-navigation";

export default function ForwardCorrespondence({ thread, returnTo, participant = false }: {
  thread: ForwardThread; returnTo: string; participant?: boolean;
}) {
  return (
    <>
      {thread?.entries.length ? <ol className="divide-y">
        {thread.entries.map(entry => <li key={String(entry.id)} className="space-y-1 py-3">
          <p className="flex flex-wrap gap-x-3">
            <strong>{entry.attachmentResend ? "退信后重发（按原文核对）" :
              entry.kind === "buyer" ? (participant ? "对方来信" : "客户来信") :
              entry.kind === "reply" ? (participant ? "对外发件" : "对客发件") : "收到退信通知"}</strong>
            <time dateTime={entry.at.toISOString()}>{formatMailTime(entry.at)} 北京时间</time>
          </p>
          {entry.deliveryFailed && <p>该发件收到退信，未核实客户收讫。</p>}
          {entry.siteQuote && <p>按官网询盘编号、完整转发引文和收件人核对。此封没有直接回复头。</p>}
          {entry.href && entry.requests.map(request => <p key={request.code} className="border-l-2 border-[#EE9000] pl-2">
            {request.title} · 请结合后续往来确认办理情况
          </p>)}
          {!!entry.attachmentCount && <p>{entry.attachmentCount} 个附件</p>}
          {entry.visibleInboxId && <p>已核对托管收件原文，尚无对应的文件夹归档。</p>}
          {entry.verifiedMirror && <p>已核对两端原始邮件，正文解析方式有差异。查看托管原件。</p>}
          {entry.href ? <Link prefetch={false} className="text-[#422874]"
            href={withMailReturn(entry.href, returnTo)}>查看往来原件</Link> : <p>原件由所属邮箱查看。</p>}
          {entry.kind === "bounce" && entry.parentHref && <Link prefetch={false} className="ml-3 text-[#422874]"
            href={withMailReturn(entry.parentHref, returnTo)}>查看退信对应发件</Link>}
          {entry.attachmentResend && entry.parentHref && <Link prefetch={false} className="ml-3 text-[#422874]"
            href={withMailReturn(entry.parentHref, returnTo)}>查看关联退信</Link>}
        </li>)}
      </ol> : <p>当前没有可核实的关联往来。</p>}
      {thread?.limited && <p>当前显示可核对范围内的往来。</p>}
    </>
  );
}
