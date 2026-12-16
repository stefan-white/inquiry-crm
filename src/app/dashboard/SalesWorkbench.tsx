import Link from "next/link";
import SourceReturnLink from "@/components/SourceReturnLink";
import { readDailyInquiries } from "@/lib/customer-mail/daily";
import { readContactCounts } from "@/lib/customer-mail/first-contact";
import { readFollowupWork } from "@/lib/customer-mail/followup-work";
import { shanghaiDay } from "@/lib/customer-mail/inquiry-calendar";
import { readSalesForwards } from "@/lib/customer-mail/sales-forwards";
import { personalForwardGap, readPersonalForwardThread } from "@/lib/customer-mail/forward-correspondence";
import { withMailReturn } from "@/lib/customer-mail/original-navigation";
import ForwardCorrespondence from "./ForwardCorrespondence";
import ForwardSentScope from "./ForwardSentScope";
import { readPersonalSentScope } from "@/lib/customer-mail/forward-sent-scope";
import { notFound } from "next/navigation";
import { readSalesMailActivity } from "@/lib/customer-mail/sales-mail-activity";
import { salesMailHref, salesMailViews } from "@/lib/customer-mail/sales-mail-period";
import { whatsAppWorklist } from "@/lib/customer-mail/whatsapp-followup";
import type { TeamUserContext } from "@/lib/team-permissions";
import InquiryCalendar from "./InquiryCalendar";
import { getMatterHistory, readSalesMatters } from "@/lib/sales-matters";
import SalesMatterPanel from "./SalesMatterPanel";
import styles from "./sales-workbench.module.css";

const followups = "/dashboard/followups";
const inquiries = "/dashboard?view=inquiries";
const whatsapp = "/dashboard/customers?view=whatsapp";
const forwardPage = "/dashboard?view=forwards";
const pageSize = 20;
const dateTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", dateStyle: "short", timeStyle: "short", hour12: false,
});
const fullDate = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", dateStyle: "full",
});

type Forward = Awaited<ReturnType<typeof readSalesForwards>>[number];

const forwardThread = (page: number, id: string) => `${forwardPage}&page=${page}&thread=${id}#forward-mail-thread`;

function ForwardList({ messages, page }: { messages: Forward[]; page?: number }) {
  if (!messages.length) return <p className={styles.empty}>暂无来自运营邮箱的转发。</p>;
  return (
    <ul className={styles.rows}>
      {messages.map((item) => (
        <li key={item.id} id={page ? "forward-" + item.id : undefined}>
          <Link href={page ? withMailReturn(item.href, `${forwardPage}&page=${page}#forward-${item.id}`) : item.href}
            prefetch={false} className={styles.row}>
            <span className={styles.rowText}>
              <strong>{item.subject}</strong>
              <span>{item.sender} · {dateTime.format(item.receivedAt)}</span>
            </span>
            <span aria-hidden="true">→</span>
          </Link>
          {page && <SourceReturnLink className={styles.textLink}
            href={forwardThread(page, item.id)}>核对转发后的往来</SourceReturnLink>}
        </li>
      ))}
    </ul>
  );
}

export async function SalesForwardPage({ context, page, thread }: {
  context: TeamUserContext;
  page?: string;
  thread?: string;
}) {
  const messages = await readSalesForwards(context);
  const pages = Math.max(1, Math.ceil(messages.length / pageSize));
  const requested = typeof page === "string" && /^\d{1,6}$/.test(page) ? Number(page) : 1;
  const current = Math.min(pages, Math.max(1, requested));
  const selected = thread === undefined ? undefined : messages.find(item => item.id === thread);
  if (thread !== undefined && !selected) notFound();
  const position = selected ? Math.floor(messages.indexOf(selected) / pageSize) + 1 : current;
  const correspondence = selected ? await readPersonalForwardThread(context, BigInt(selected.id)) : null;
  const participating = !!correspondence && "participation" in correspondence;
  const scope = selected && !correspondence?.entries.length ? await readPersonalSentScope(context,BigInt(selected.id)) : null;
  const gap = selected && !correspondence?.entries.length
    ? participating ? "已采集邮件中尚未发现能核实的本人对外回复。" :
      await personalForwardGap(context, BigInt(selected.id)) : null;
  return (
    <section className={styles.workspace}>
      <Link href="/dashboard" className={styles.textLink}>← 我的工作台</Link>
      <header className={styles.pageHeading}>
        <h1>运营转发</h1>
        <Link className={styles.textLink} prefetch={false} href="/dashboard/mail/coverage">收件归档核对</Link>
        <p>共 {messages.length} 封 · 来自运营邮箱，已进入你的收件箱</p>
      </header>
      {selected && <section id="forward-mail-thread" aria-label="转发后的对客往来" className={styles.panel}>
        <h2 className="font-semibold">{selected.subject} · 转发后的对客往来</h2>
        <Link className={styles.textLink} prefetch={false}
          href={withMailReturn(selected.href, forwardThread(position, selected.id))}>查看收到的转发原件</Link>
        {correspondence?.inboxOnly && !!correspondence.entries.length &&
          <p className="my-3 border-l-2 border-[#EE9000] pl-2">未找到对应的收件归档副本。已用本人收件原件和运营发件核对下列往来。</p>}
        {correspondence && "participation" in correspondence && <p className="my-3 border-l-2 border-[#EE9000] pl-2">
          {correspondence.participation === "multiple" ? "你是多位直接收件人之一，主责待运营核对。" :
            correspondence.participation === "copy" ? "你是抄送人，按协助或知会处理。" : "你是本次转发的唯一主收件人，另有抄送。"}
          这里只列本人邮箱可核实的往来，客户归属保持不变。</p>}
        {correspondence && "websiteVerified" in correspondence && correspondence.websiteVerified === true && !!correspondence.entries.length &&
          <p className="my-3 border-l-2 border-[#EE9000] pl-2">官网表单已核对。首封发件的收件人与表单邮箱一致。请另核实客户收讫和后续交付。</p>}
        {gap ? <p className="my-3 border-l-2 border-[#EE9000] pl-2">{gap} 请核对原件，回复情况待确认。</p> :
          <ForwardCorrespondence participant={participating} thread={correspondence} returnTo={forwardThread(position, selected.id)} />}
        {!correspondence?.entries.length && <ForwardSentScope scope={scope} returnTo={forwardThread(position, selected.id)} />}
        <SourceReturnLink className={styles.textLink}
          href={`${forwardPage}&page=${position}#forward-${selected.id}`}>返回转发列表</SourceReturnLink>
      </section>}
      <section className={styles.panel} aria-label="转发邮件">
        <ForwardList messages={messages.slice((position - 1) * pageSize, position * pageSize)} page={position} />
      </section>
      {pages > 1 && (
        <nav className={styles.pagination} aria-label="转发邮件分页">
          {position > 1 && <Link href={`${forwardPage}&page=${position - 1}`}>上一页</Link>}
          <span>第 {position} / {pages} 页</span>
          {position < pages && <Link href={`${forwardPage}&page=${position + 1}`}>下一页</Link>}
        </nav>
      )}
    </section>
  );
}

export default async function SalesWorkbench({ context, year, matter, history, returnTo }: {
  context: TeamUserContext; year?: string; matter?: string; history?: string; returnTo?: string | null;
}) {
  const now = new Date();
  const today = shanghaiDay(now);
  const [work, firstContacts, forwards, whatsAppWork, calendar, mail, matters, historical] = await Promise.all([
    readFollowupWork(context, {}, now),
    readContactCounts(context),
    readSalesForwards(context),
    whatsAppWorklist(context),
    readDailyInquiries(context, undefined, undefined, { now, year }),
    readSalesMailActivity(context, { now }),
    readSalesMatters(context),
    getMatterHistory(context, history),
  ]);
  const waitingWhatsApp = whatsAppWork.items.filter((item) => item.canRespond);
  const todayForwards = forwards.filter((item) => shanghaiDay(item.receivedAt) === today).length;
  const cards = [
    { title: "待我接手", count: firstContacts.waiting, href: followups + "/first-contact?status=waiting", emphasis: true },
    { title: "待首联任务", count: firstContacts.assigned, href: followups + "/first-contact?status=assigned" },
    { title: "到期询盘跟进", count: firstContacts.due, href: followups + "/first-contact?status=due" },
    { title: "未来询盘预约", count: firstContacts.planned, href: followups + "/first-contact?status=planned" },
    { title: "今日收到转发", count: todayForwards, href: forwardPage, emphasis: true },
    { title: "到期跟进", count: work.counts.due, href: followups + "?queue=due" },
    { title: "待安排跟进", count: work.counts.unplanned, href: followups + "?queue=unplanned" },

  ];
  return (
    <section className={styles.workspace} aria-label="我的工作台">
      <header className={styles.hero}>
        <div>
          <h1>我的工作台</h1>
          <p>{fullDate.format(now)} · 北京时间</p>
        </div>
        <div className={styles.shortcuts}>
          {returnTo && <SourceReturnLink href={returnTo}>{returnTo.endsWith("#ranked-inquiries") ? "返回上榜企业询盘" :
            returnTo.endsWith("#inquiry-briefing") ? "返回询盘日报" : "返回询盘日历"}</SourceReturnLink>}
          <Link href={followups + "/handoffs"}>我的客户交接</Link>
          <Link href={inquiries}>每日询盘 <span aria-hidden="true">→</span></Link>
        </div>
      </header>
      <nav className={styles.cards} aria-label="我的工作队列">
        {cards.map(({ title, count, href, emphasis }) => (
          <Link key={title} className={styles.metric} data-emphasis={emphasis} href={href}>
            <span className={styles.metricLabel}>{title}</span>
            <strong>{count}</strong>
            <span className={styles.metricArrow} aria-hidden="true">→</span>
          </Link>
        ))}
      </nav>
      <SalesMatterPanel key={history ?? "matters"} data={matters} selectedId={matter} canIntake history={historical} />
      <section className={styles.panel} aria-label="近一年邮件往来">
        <header className={styles.panelHeader}>
          <div><h2>近一年邮件往来</h2><p>CRM 已采集及匹配的记录，共 {mail.counts.all} 封{mail.sentWithoutOriginal > 0 && `，含 ${mail.sentWithoutOriginal} 封未归档原件的本人发件`}</p></div>
          <Link href={salesMailHref("all", null, "all")} className={styles.textLink}>查看全年</Link>
        </header>
        <nav className={styles.mailFilters} aria-label="查看各类邮件">
          {(["received", "sent", "forwarded", "managed"] as const).map(view => (
            <Link key={view} href={salesMailHref(view, null, "all")} prefetch={false}>
              {salesMailViews[view]} <strong>{mail.counts[view]}</strong>
            </Link>
          ))}
        </nav>
      </section>
      <InquiryCalendar
        workbench
        sales
        channel={calendar.channel}
        days={calendar.days}
        selected={calendar.date}
        today={calendar.today}
        year={calendar.year}
        years={calendar.years}
      />
      <div className={styles.columns}>
        <section className={styles.panel} aria-labelledby="sales-forward-title">
          <header className={styles.panelHeader}>
            <div><h2 id="sales-forward-title">运营转发</h2><p>共 {forwards.length} 封 · 按收件时间排序</p></div>
            <Link href={forwardPage} className={styles.textLink}>查看全部</Link>
          </header>
          <ForwardList messages={forwards.slice(0, 5)} />
        </section>
        <div className={styles.stack}>
          {waitingWhatsApp.length > 0 && (
            <section className={styles.panel} aria-labelledby="sales-whatsapp-title">
              <header className={styles.panelHeader}>
                <div><h2 id="sales-whatsapp-title">WhatsApp 待接手</h2><p>{waitingWhatsApp.length} 项等待本人确认</p></div>
                <Link href={whatsapp} className={styles.textLink}>查看交接</Link>
              </header>
              <ul className={styles.rows}>
                {waitingWhatsApp.slice(0, 3).map((item) => (
                  <li className={styles.waitingRow} key={item.id}>{item.title}</li>
                ))}
              </ul>
            </section>
          )}
          <section className={styles.panel} aria-labelledby="sales-followup-title">
            <header className={styles.panelHeader}>
              <div><h2 id="sales-followup-title">到期跟进</h2><p>今天和此前到期的预约</p></div>
              <Link href={followups} className={styles.textLink}>跟进看板</Link>
            </header>
            {work.items.length ? (
              <ul className={styles.rows}>
                {work.items.slice(0, 5).map((item) => (
                  <li key={item.id}>
                    <Link href={item.href} prefetch={false} className={styles.row}>
                      <span className={styles.rowText}>
                        <strong>{item.title}</strong>
                        <span>{[item.appointment, item.plan].filter(Boolean).join(" · ")}</span>
                      </span>
                      <span aria-hidden="true">→</span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className={styles.empty}>
                暂无到期预约。{work.counts.unplanned > 0 && (
                  <Link className={styles.textLink} href={followups + "?queue=unplanned"}>
                    安排 {work.counts.unplanned} 位客户的下一步 ↗
                  </Link>
                )}
              </p>
            )}
          </section>
        </div>
      </div>
    </section>
  );
}
