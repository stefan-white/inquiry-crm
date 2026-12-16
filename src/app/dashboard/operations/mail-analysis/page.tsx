import { modelFor } from "@/lib/ai-model";
import { retryTime } from "@/lib/company-network";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getUserFromCookie } from "@/lib/auth";
import { getTeamUserContext } from "@/lib/team-permissions";
import { readInquiryQueue } from "@/lib/customer-mail/inquiry-queue-view";
import { maxInquiryAttempts } from "@/lib/customer-mail/inquiry-ai-queue";
import { PLATFORM_PROMPT_VERSION } from "@/lib/customer-mail/inquiry-ai-store";
import { analysisFailureLabel, readTriageUsage } from "@/lib/customer-mail/inquiry-usage";
import { formatMailTime, withMailReturn } from "@/lib/customer-mail/original-navigation";
import { platformDayDetails, reviewDay } from "@/lib/customer-mail/platform-review";

const path = "/dashboard/operations/mail-analysis";

export default async function MailAnalysisPage({ searchParams }: { searchParams: Promise<{ page?: string; date?: string }> }) {
  const user = await getUserFromCookie();
  const context = user && await getTeamUserContext(user);
  if (!context) redirect("/login");
  if (!context.isCompanyManager) redirect("/dashboard");
  const { page, date } = await searchParams;
  const requested = typeof page === "string" && /^[1-9]\d{0,8}$/.test(page) ? Number(page) : 1;
  const now = new Date();
  const day = reviewDay(date, now);
  const [{ counts, current, lastPage, rows }, ledger, notices] = await Promise.all([
    readInquiryQueue(context.userId, requested), readTriageUsage(now).catch(() => null), platformDayDetails(context, day),
  ]);
  const platform = notices?.filter(item => !item.quota) ?? null;
  const quota = notices?.filter(item => item.quota) ?? [];
  const queueUrl = (index: number) => `${path}?page=${index}${date ? "&date=" + day : ""}`;
  const back = queueUrl(current);
  const platformBack = `${path}?page=${current}&date=${day}#platform-review`;
  return <main className="mx-auto max-w-4xl space-y-4">
    <Link href="/dashboard/operations" className="text-[#422874]">← 运营工作台</Link>
    <h1 className="text-2xl font-semibold">邮件分析队列</h1>
    <p>如设置联网时段，时段外暂停采集和自动分诊，恢复后分批补采。原件、小时记录和本地巡检继续保留。</p>
    {!ledger ? <p role="status">暂时无法读取分析暂停时间，请核对采集器的用量记录。</p> :
      ledger.retryAfter && ledger.retryAfter > +now ? <p role="status" className="border-l-2 border-[#EE9000] pl-3">
        邮件分析请求已暂停，最早可于 {formatMailTime(new Date(retryTime(+now,false,ledger.retryAfter)))} 北京时间重试。收发采集独立运行。
      </p> : null}
    <section id="platform-review" className="space-y-3 rounded border border-gray-200 bg-white p-4">
      <h2 className="font-semibold text-[#422874]">平台待核{platform ? ` · ${platform.length} 封` : ""}</h2>
      <form method="get" action={path + "#platform-review"} className="flex flex-wrap items-center gap-3">
        <label>收件日期（北京） <input type="date" name="date" defaultValue={day} max={reviewDay(null, now)} required /></label>
        <button type="submit" className="rounded bg-[#422874] px-3 py-1 text-white">查看</button>
      </form>
      {platform === null ? <p role="status">平台数据暂时无法核对，待核数量未知。</p> :
        platform.length ? <>
          <p className="border-l-2 border-[#EE9000] pl-2">以下通知尚未判定，也未进入自动分析队列。请在原平台核实买家和采购内容，暂不计入新增询盘。</p>
          {platform.some(item => item.summary) && <p className="text-sm">昨日消息汇总可能涉及多位买家，也可能与其他原件重复。请按平台会话逐条核对。</p>}
          <ul className="divide-y">{platform.map(item => <li key={item.href} className="space-y-1 py-2">
            <p className="text-sm">{item.category} · {item.source} · {formatMailTime(item.at)} 北京时间</p>
            <Link prefetch={false} href={withMailReturn(item.href, platformBack)} className="break-words text-[#422874]">{item.subject}</Link>
          </li>)}</ul>
        </> : <p>该日未发现需要单独核对的平台通知。</p>}
      {quota.length > 0 && <details className="border-t pt-2 text-sm">
        <summary className="cursor-pointer">报价权益到期提醒 · {quota.length} 封（不计入待核或询盘）</summary>
        <ul>{quota.map(item => <li key={item.href} className="py-2">
          <Link prefetch={false} href={withMailReturn(item.href, platformBack)} className="break-words text-[#422874]">
            {formatMailTime(item.at)} · {item.subject}
          </Link>
        </li>)}</ul>
      </details>}
    </section>
    <p>当前账号全部日期 · 待分析 {String(counts.pending)} 封 · 待重试 {String(counts.retry)} 封 · 已停止重试 {String(counts.stopped)} 封</p>
    {rows.length ? <ul className="divide-y rounded border border-gray-200 bg-white px-4">
      {rows.map((row, index) => {
        const href = row.source === "archive" ? `/dashboard/mail/archive?id=${row.sourceId}` :
          `/dashboard/mail/evidence?${new URLSearchParams({
            id: String(row.sourceId), source: "inbox", account: String(row.accountId), generation: String(row.generation),
          })}`;
        return <li className="space-y-1 py-3" key={`${row.source}/${row.sourceId}/${row.version}/${index}`}>
          <Link href={withMailReturn(href, back)} prefetch={false} className="font-semibold text-[#422874]">{row.subject || "无主题"}</Link>
          <p className="text-sm">{row.version === PLATFORM_PROMPT_VERSION ? "平台判定" : "来信判定"} · {formatMailTime(row.at)} 北京时间</p>
          <p className="text-sm">{row.attempts === 0 ? "待分析" :
            `${row.attempts >= maxInquiryAttempts ? "已停止重试" : "待重试"} · ${analysisFailureLabel(row.failure ?? "")} · ${row.attempts}/${maxInquiryAttempts} 次`}</p>
          {ledger && row.attempts < maxInquiryAttempts && (() => {
            const paused = (ledger.failures[modelFor.inquiry_triage + "/" + row.seal] ?? 0) >= 3;
            const next = retryTime(+now,paused,ledger.retryAfter);
            return next > +now && <p className="text-sm">{paused ? "当日失败已达 3 次，暂停至次日" : "等待恢复"} · 最早 {formatMailTime(new Date(next))}（北京）联网后重试</p>;
          })()}
        </li>;
      })}
    </ul> : <p>当前没有可查看的待分析或重试记录。邮箱采集范围请查看<Link href="/dashboard/mail/settings">邮箱状态</Link>。</p>}
    {lastPage > 1 && <nav className="flex gap-4" aria-label="邮件分析队列分页">
      {current > 1 && <Link href={queueUrl(current - 1)}>上一页</Link>}
      <span>第 {current} / {lastPage} 页</span>
      {current < lastPage && <Link href={queueUrl(current + 1)}>下一页</Link>}
    </nav>}
  </main>;
}
