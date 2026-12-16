import Link from "next/link";
import type { TeamUserContext } from "@/lib/team-permissions";
import { inquiryCalendarModes, inquiryDateHref, type InquiryCalendarMode } from "@/lib/customer-mail/inquiry-calendar";
import type { InquiryChannel } from "@/lib/customer-mail/inquiry-channel";
import { readInquiryBusinessCalendar } from "@/lib/customer-mail/inquiry-business-calendar";
import { formatMailTime, withInquiryReturn, withMailReturn } from "@/lib/customer-mail/original-navigation";
import DailyControls from "./DailyControls";
import InquiryCalendar from "./InquiryCalendar";
import styles from "./daily.module.css";

export function InquiryCalendarTabs({ mode, date, today, year, sales, channel }: {
  mode: InquiryCalendarMode; date: string; today: string; year: string | null; sales: boolean; channel: InquiryChannel;
}) {
  return <nav aria-label="询盘日历模式" className={styles.modeTabs}>
    {(Object.keys(inquiryCalendarModes) as InquiryCalendarMode[]).map(value =>
      <Link key={value} aria-current={mode === value ? "page" : undefined}
        href={inquiryDateHref(date > today && value !== "due" ? today : date, today,
          value !== "due" && year && year > today.slice(0, 4) ? null : year, 1, channel, sales, value)}
        >
        {inquiryCalendarModes[value]}
      </Link>)}
  </nav>;
}

export default async function InquiryBusinessCalendar({ context, mode, channel, date, year, page }: {
  context: TeamUserContext; mode: "communication" | "due"; channel: InquiryChannel; date?: string; year?: string; page?: string;
}) {
  const data = await readInquiryBusinessCalendar(context, mode, { date, year, page });
  const sales = context.teamRole === "sales";
  const title = inquiryCalendarModes[mode];
  const pageHref = (index: number) => inquiryDateHref(data.date, data.today, data.year, index, channel, sales, mode);
  const returnTo = pageHref(data.page) + "#business-calendar-detail";
  return <section className={styles.board} aria-label="每日询盘">
    <header className={styles.title}>
      <div><h1>每日询盘</h1><p>{data.date} · 北京时间</p></div>
      <DailyControls day={data.date} today={data.today} latest={data.latest} year={data.year} sales={sales} channel={channel} mode={mode} />
    </header>
    <InquiryCalendarTabs mode={mode} date={data.date} today={data.today} year={data.year} sales={sales} channel={channel} />
    <InquiryCalendar days={data.days} selected={data.date} today={data.today} year={data.year} years={data.years}
      channel={channel} sales={sales} mode={mode} />
    <section className={styles.list} id="business-calendar-detail" aria-label={`${title}明细`}>
      <header><h2>{title} · {data.date}</h2><span>共 {data.total} {mode === "due" ? "项" : "条"}</span></header>
      <p className={styles.method}>{mode === "due" ? "按采购行动、首联响应和跟进预约的期限归日。核实回复或登记联系后移除首联提醒。预约和采购行动显示当前完成状态。" : "按登记的实际沟通时间和已匹配原信的邮件收发时间归日。"}</p>
      {data.groups.length > 0 && <dl className="flex flex-wrap gap-3 text-sm">
        {data.groups.map(group => <div key={group.name} className="flex gap-1"><dt>{group.name}</dt><dd>{group.count}</dd></div>)}
      </dl>}
      {data.rows.length ? <ul className={styles.cards}>
        {data.rows.map(entry => {
          const workbench = sales ? "/dashboard" : "/dashboard/operations";
          const params = new URLSearchParams({ matter: String(entry.matterId), returnTo });
          if (sales) params.set("view", "workbench");
          return <li key={entry.id} className={styles.card}>
            <p className={styles.meta}>{entry.group} · {formatMailTime(entry.at)}</p>
            <h3>{entry.label}</h3>
            <p>{[entry.customer, entry.project?.title, entry.matter, entry.person].filter(Boolean).join(" · ")}</p>
            <p className={styles.need}>{entry.note}</p>
            {entry.matterId && <Link className="text-[#422874]" href={`${workbench}?${params}#${sales ? "sales-matters" : "team-sales-matters"}`}>
              打开采购事项
            </Link>}
            {entry.taskId && <Link className="text-[#422874]" href={withInquiryReturn(`/dashboard/followups/first-contact?task=${entry.taskId}`, returnTo)}>
              打开首联任务
            </Link>}
            {entry.sourceHref && <Link className="ml-3 text-[#422874]" href={withMailReturn(entry.sourceHref, returnTo)} prefetch={false}>
              查看往来原件
            </Link>}
          </li>;
        })}
      </ul> : <p className={styles.empty}>当天暂无已登记的{title}。</p>}
      {data.pages > 1 && <nav className={styles.pager} aria-label={`${title}分页`}>
        {data.page > 1 && <Link href={pageHref(data.page - 1) + "#business-calendar-detail"}>上一页</Link>}
        <span>第 {data.page} / {data.pages} 页</span>
        {data.page < data.pages && <Link href={pageHref(data.page + 1) + "#business-calendar-detail"}>下一页</Link>}
      </nav>}
    </section>
  </section>;
}
