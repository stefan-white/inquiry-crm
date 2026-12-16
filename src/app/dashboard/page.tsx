import Link from "next/link";
import { redirect } from "next/navigation";
import { getUserFromCookie } from "@/lib/auth";
import { getTeamUserContext } from "@/lib/team-permissions";
import { readDailyInquiries, type Inquiry } from "@/lib/customer-mail/daily";
import { inquiryDateHref } from "@/lib/customer-mail/inquiry-calendar";
import { formatMailTime, mailReturnPath, withInquiryReturn, withMailReturn } from "@/lib/customer-mail/original-navigation";
import InquiryBusinessCalendar, { InquiryCalendarTabs } from "./InquiryBusinessCalendar";
import { buildBriefing } from "@/lib/customer-mail/briefing";
import { operationsAccess } from "@/lib/customer-mail/query";
import InquiryReviewButtons from "@/components/InquiryReviewButtons";
import DailyBriefing from "./DailyBriefing";
import InquirySignals from "./InquirySignals";
import DailyControls from "./DailyControls";
import InquiryCalendar from "./InquiryCalendar";
import InquiryChannels from "./InquiryChannels";
import SalesWorkbench, { SalesForwardPage } from "./SalesWorkbench";
import SalesMailPage from "./SalesMailPage";
import { inquiryChannel } from "@/lib/customer-mail/inquiry-channel";
import s from "./daily.module.css";

const clock = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const syncDate = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const dateTitle = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  month: "long",
  day: "numeric",
  weekday: "long",
});
const num = new Intl.NumberFormat("zh-CN");
const dateOf = (day: string) => new Date(day + "T00:00:00+08:00");
const decidedLabel = { ai: "AI 判断", manual: "人工确认" } as const;
function InquiryCards({ items, returnTo, canReview = false }: { items: Inquiry[]; returnTo: string; canReview?: boolean }) {
  return (
    <ul className={s.cards}>
      {items.map((item) => (
        <li key={item.key}>
          <article className={s.card}>
            <div className={s.meta}>
              <span>
                <span className={item.kind === "网站表单" ? s.web : s.mail}>{item.kind}</span>
                {(item.decidedBy === "ai" || item.decidedBy === "manual") && (
                  <span className={s.decided} title={item.decidedBy === "ai" ? "关键词规则未识别，由 AI 判断为询盘" : "运营已人工确认"}>
                    {decidedLabel[item.decidedBy]}
                  </span>
                )}
              </span>
              <time dateTime={item.at}>{clock.format(new Date(item.at))}</time>
            </div>
            <div className={s.identity}>
            <h3>{item.title}</h3>
            {item.peer && item.peer !== item.title && <p className={s.peer}>{item.peer}</p>}
            </div>
            <dl className={s.channelFields}>
              <div><dt>{item.kind === "转发线索" ? "线索渠道" : "询盘渠道"}</dt><dd>{item.source}</dd></div>
              {item.mailbox && <div>
                <dt>{item.kind === "转发线索" ? "留存邮箱" : "收件邮箱"}</dt><dd>{item.mailbox}</dd>
              </div>}
              {item.campaignSource && <div><dt>推广来源</dt><dd>{item.campaignSource}</dd></div>}
            </dl>
            {item.need && <p className={s.need}>{item.need}</p>}
            {item.contactProgress && <div aria-label="当前首联进度" className="space-y-1 border-l-2 border-[#EE9000] pl-3 text-sm">
              <p className="font-medium text-[#422874]">已转发给 {item.contactProgress.person} · {item.contactProgress.next}</p>
              <p>{item.contactProgress.response}{item.contactProgress.replyAt && " · " + formatMailTime(item.contactProgress.replyAt)}</p>
              {item.contactProgress.deadline && <p>{item.contactProgress.deadlineKind} · {formatMailTime(item.contactProgress.deadline)}（北京时间）</p>}
              {item.contactProgress.appointment && !item.contactProgress.followed &&
                <p>下次跟进 · {formatMailTime(item.contactProgress.appointment)}（北京时间）</p>}
              {item.contactProgress.source && item.href === item.firstContactHref &&
                <Link className="text-[#422874] underline" prefetch={false} href={withMailReturn(item.contactProgress.source, returnTo)}>查看本人转发收件</Link>}
              {item.contactProgress.replyHref && <Link className="text-[#422874] underline" prefetch={false}
                href={withMailReturn(item.contactProgress.replyHref, returnTo)}>查看对客发件</Link>}
            </div>}
            {item.repeatOriginal && <p className="text-sm text-[#422874]">同一需求重复投递，按首次收件统计。
              <Link className="underline" prefetch={false} href={withInquiryReturn(item.repeatOriginal.href,returnTo)}>
                查看另一封原件 ＃{item.repeatOriginal.id}
              </Link>
            </p>}
            {item.platformCopies?.length ? <div className="flex flex-wrap gap-3 text-sm text-[#422874]">
              {item.platformCopies.map(copy=><Link key={copy.href} href={withInquiryReturn(copy.href,returnTo)} prefetch={false}
                className="underline">同一通知副本 #{copy.id}</Link>)}
            </div> : null}
            {item.nextStep && !item.contactProgress && <p className={s.nextStep}>建议下一步：{item.nextStep}</p>}
            {canReview && item.decidedBy === "ai" && item.review && (
              <InquiryReviewButtons mkey={item.review.mkey} seal={item.review.seal} suggestion={item.need} />
            )}
            <footer>
              {item.stage && <span>{item.stage}</span>}
              <div>
                <Link href={withInquiryReturn(item.href, returnTo)} prefetch={false}>
                  {item.href === item.firstContactHref ? "查看首联任务" : item.kind === "WhatsApp" ? "查看客户与对话依据" : item.href.startsWith("/dashboard/leads") ? "查看网站登记" : "查看邮件原件"}{" "}
                  <span aria-hidden="true">↗</span>
                </Link>
                {item.firstContactHref && item.href !== item.firstContactHref && (
                  <Link href={withInquiryReturn(item.firstContactHref, returnTo)} prefetch={false}>查看首联任务 ↗</Link>
                )}
                {item.whatsappHref && <Link href={item.whatsappHref}>WhatsApp 对话依据 ↗</Link>}
                {item.mailHref && (
                  <Link href={withMailReturn(item.mailHref, returnTo)} prefetch={false}>
                    邮件原件 ↗
                  </Link>
                )}
              </div>
            </footer>
          </article>
        </li>
      ))}
    </ul>
  );
}

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string; page?: string; year?: string; channel?: string; view?: string; kind?: string; matter?: string; history?: string; mode?: string; returnTo?: string; thread?: string }>;
}) {
  const user = await getUserFromCookie();
  const context = user && (await getTeamUserContext(user));
  if (!context) redirect("/login");
  const { date, page, year, channel, view, kind, matter, history, mode, returnTo, thread } = await searchParams;
  const sales = context.teamRole === "sales";
  if (sales && view === "mail") {
    const single = (value: string | undefined) => typeof value === "string" ? value : undefined;
    return <SalesMailPage context={context} date={single(date)} page={single(page)} year={single(year)} kind={single(kind)} />;
  }
  if (sales && view === "forwards") return <SalesForwardPage context={context} page={page} thread={thread} />;
  if (sales && (view === "workbench" || (view !== "inquiries" && !date && !year && !channel && !page && !mode))) {
    return <SalesWorkbench context={context} year={typeof year === "string" ? year : undefined}
      matter={typeof matter === "string" ? matter : undefined} history={typeof history === "string" ? history : undefined}
      returnTo={mailReturnPath(returnTo)} />;
  }
  if (context.isCompanyManager && view === "workbench") {
    const query = typeof matter === "string" ? `?matter=${encodeURIComponent(matter)}` : "";
    redirect(`/dashboard/operations${query}`);
  }
  if (mode === "communication" || mode === "due")
    return <InquiryBusinessCalendar context={context} mode={mode} channel={inquiryChannel(channel)}
      date={typeof date === "string" ? date : undefined} year={typeof year === "string" ? year : undefined}
      page={typeof page === "string" ? page : undefined} />;
  const canReview = !!(await operationsAccess(context));
  const data = await readDailyInquiries(
    context,
    typeof date === "string" ? date : undefined,
    typeof page === "string" ? page : undefined,
    { year: typeof year === "string" ? year : undefined, channel: inquiryChannel(channel) },
  );
  const dailyHref = (page = 1, channel = data.channel) =>
    inquiryDateHref(data.date, data.today, data.year, page, channel, sales);
  return (
    <section className={s.board} aria-label="每日询盘">
      <header className={s.title}>
        <div>
          <h1>每日询盘</h1>
          <p>{dateTitle.format(dateOf(data.date))} · 北京时间</p>
        </div>
        <DailyControls day={data.date} today={data.today} year={data.year} channel={data.channel} sales={sales} />
      </header>
      <div className={s.toolbar}>
      <InquiryCalendarTabs mode="new" date={data.date} today={data.today} year={data.year} sales={sales} channel={data.channel} />
      <InquiryChannels channel={data.channel} counts={data.channelCounts}
        directHref={dailyHref(1, "direct")}
        platformHref={dailyHref(1, "platform")} />
      </div>
      <InquirySignals days={data.days} selected={data.date} year={data.year} today={data.today} channel={data.channel}/>
      <InquiryCalendar
        sales={sales}
        channel={data.channel}
        days={data.days}
        selected={data.date}
        today={data.today}
        year={data.year}
        years={data.years}
      />
      {data.channel === "direct" && <DailyBriefing report={await buildBriefing(context, data)} highlights={data.highlights} today={data.date === data.today}
        detailsHref={dailyHref(data.page) + "#inquiry-details"} context={context} canReview={canReview} />}
      {data.channels.length > 0 && (
        <section className={s.summary} aria-label="当日询盘渠道">
          <div className={s.channelTotals}>
            <span>询盘渠道</span>
            <dl aria-label="当日各渠道询盘数">
              {data.channels.map(([channel, count]) => (
                <div key={channel}><dt>{channel}</dt><dd>{num.format(count)}</dd></div>
              ))}
            </dl>
          </div>
        </section>
      )}
      <section className={s.list} id="inquiry-details" aria-label="询盘明细">
        <header>
          <h2>
            <time dateTime={data.date}>
              {Number(data.date.slice(5, 7))}月{Number(data.date.slice(8))}日
            </time>
            询盘明细
          </h2>
          <span>页面刷新 {clock.format(new Date(data.checkedAt))}</span>
        </header>
        {data.platformEvents===null && <p role="status">平台业务通知暂时无法核对，请稍后刷新。</p>}
        {data.platformEvents && data.platformEvents.length>0 && <aside aria-label="平台业务通知"
          className="my-3 space-y-2 rounded-md border-l-4 border-[#422874] bg-white p-4 text-sm">
          <h3 className="font-semibold text-[#422874]">平台业务通知 · {data.platformEvents.length} 条 · {data.platformEvents.reduce((n,x)=>n+x.originals.length,0)} 份原件</h3>
          <p>按收件日单列，不计入新增询盘。通知仅反映当时的平台状态，成交和负责人另行核实。</p>
          <ul className="divide-y divide-[#422874]/10">
            {data.platformEvents.map(event=><li key={event.originals[0].href} className="space-y-1 py-3">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <strong className="text-[#422874]">{event.label}</strong>
                <time dateTime={event.at}>{clock.format(new Date(event.at))}</time>
                <span className="break-all">{event.orderId ? "订单号 "+event.orderId : event.subject}</span>
                {event.originals.map(item=><Link key={item.href} className="text-[#422874] underline" prefetch={false}
                  href={withInquiryReturn(item.href,dailyHref(data.page)+"#inquiry-details")}>
                  {event.source}原件 #{item.id}
                </Link>)}
              </div>
              <p>{event.next}</p>
            </li>)}
          </ul>
        </aside>}
        {data.platformConflicts.length>0 && <aside aria-label="平台邮件判断冲突"
          className="my-3 space-y-3 rounded-md border-l-4 border-[#EE9000] bg-white p-4 text-sm">
          <h3 className="font-semibold text-[#422874]">另有 {data.platformConflicts.length} 封判断不一致，暂不计入询盘</h3>
          {data.platformConflicts.map(({primary,twin,others,manual,hint})=><div key={primary.seal} className="space-y-2">
            <p>{manual?"人工核对结果不同，请运营复核。":hint??"同一通知的分析结果不同，请核对原始买家留言。"}</p>
            <div className="flex flex-wrap gap-4">
              {[primary,twin,...others].map(d=>{
                const href=d.src==="archive" ? "/dashboard/mail/archive?id="+d.sourceId :
                  "/dashboard/mail/evidence?"+new URLSearchParams({source:d.src,id:d.sourceId,account:d.accountId,generation:"0"});
                return <Link key={d.seal} className="text-[#422874] underline" prefetch={false}
                  href={withInquiryReturn(href,dailyHref(data.page)+"#inquiry-details")}>
                  {d.src==="archive"?"归档":"收件"} #{d.sourceId} · {({inquiry:"询盘",uncertain:"待核",not_inquiry:"非询盘"})[d.verdict]}
                </Link>;
              })}
            </div>
            {canReview && !manual && <InquiryReviewButtons mkey={primary.mkey} seal={primary.seal}
              suggestion={primary.need||twin.need||primary.title||twin.title||""}/>}
          </div>)}
        </aside>}
        {data.rows.length ? (
          <InquiryCards items={data.rows} returnTo={dailyHref(data.page) + "#inquiry-details"} canReview={canReview} />
        ) : (
          <p className={s.empty}>
            {data.channel === "platform" ? (data.mailState === "ready" ? "当天暂无已识别的平台询盘" : "平台邮件归档尚未就绪")
              : sales ? "当天暂无可见的询盘" : data.mailState === "ready" ? "当天暂无已识别的询盘" : "当天暂无可见的网站或 WhatsApp 询盘"}
          </p>
        )}
        {data.pages > 1 && (
          <nav className={s.pager} aria-label="询盘明细分页">
            {data.page > 1 && (
              <Link href={dailyHref(data.page - 1)} scroll={false}>
                上一页
              </Link>
            )}
            <span>
              第 {data.page} / {data.pages} 页
            </span>
            {data.page < data.pages && (
              <Link href={dailyHref(data.page + 1)} scroll={false}>
                下一页
              </Link>
            )}
          </nav>
        )}
      </section>
      {!!data.forwards.length && (
        <section className={s.list} id="forward-details" aria-label="当日转发线索">
          <header>
            <h2>
              当日转发线索 <small>{num.format(data.forwards.length)}</small>
            </h2>
          </header>
          <p className={s.note}>按转发日期展示，原始询盘单独计数。</p>
          <InquiryCards items={data.forwards} returnTo={dailyHref(data.page) + "#forward-details"} />
        </section>
      )}
      <p className={s.method}>
        {data.channel === "platform" ? "按阿里巴巴国际站和中国制造网的通知原件统计。同一通知在多个邮箱或文件夹中的副本计一次。" : "网站取登记与表单通知中较早的时间。直接来信取客户提出需求的时间。WhatsApp 取首次可识别需求的时间，已核实的同项目直接联系按较早日期计一次。"}
      </p>
      {data.lastSyncAt && (
        <p className={s.method}>
          最近一次收信检查 {syncDate.format(new Date(data.lastSyncAt))} ·{" "}
          <Link href="/dashboard/mail/settings">查看邮箱状态</Link>
        </p>
      )}
    </section>
  );
}
