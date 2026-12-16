import Link from "next/link";
import { readSalesMailActivity } from "@/lib/customer-mail/sales-mail-activity";
import { salesMailHref, salesMailViews, type SalesMailView } from "@/lib/customer-mail/sales-mail-period";
import type { TeamUserContext } from "@/lib/team-permissions";
import InquiryCalendar from "./InquiryCalendar";
import styles from "./sales-workbench.module.css";

const time = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", dateStyle: "short", timeStyle: "short", hour12: false,
});
const number = new Intl.NumberFormat("zh-CN");
const filters = Object.keys(salesMailViews) as SalesMailView[];

export default async function SalesMailPage({ context, year, date, kind, page }: {
  context: TeamUserContext; year?: string; date?: string; kind?: string; page?: string;
}) {
  const data = await readSalesMailActivity(context, { year, date, kind, page, history: true });
  const listedDate = data.wholePeriod ? "all" : data.date;
  return (
    <section className={styles.workspace} aria-label="我的邮件往来">
      <Link className={styles.textLink} href="/dashboard">← 我的工作台</Link>
      <header className={styles.pageHeading}>
        <h1>我的邮件往来</h1>
        <p>按北京时间统计 CRM 已采集的本人收发件和已匹配的托管往来。运营转发计入本人收件。</p>
        <p>{data.hasMailbox ? data.lastSyncAt ? `本人收件最近同步于 ${time.format(data.lastSyncAt)}` : "本人邮箱尚无收件同步记录" : "本人邮箱尚未绑定"}</p>
        {data.hasMailbox && <p>本区间本人发件有 {data.counts.sent - data.sentWithoutOriginal} 封已归档原件，{data.sentWithoutOriginal} 封仅有发件记录。完整历史以本人邮箱为准。</p>}
      </header>
      <nav className={styles.mailFilters} aria-label="邮件类型">
        {filters.map(view => (
          <Link key={view} prefetch={false} href={salesMailHref(view, data.year, date === listedDate ? listedDate : undefined)}
            aria-current={view === data.view ? "page" : undefined}>
            {salesMailViews[view]} <strong>{number.format(data.counts[view])}</strong>
          </Link>
        ))}
      </nav>
      <InquiryCalendar mailView={data.view} days={data.days} selected={data.date}
        today={data.today} year={data.year} years={data.years} />
      <section className={styles.panel} id="mail-details" aria-label="邮件明细">
        <header className={styles.panelHeader}>
          <div>
            <h2>{data.wholePeriod ? "区间邮件明细" : `${data.date} 邮件明细`}</h2>
            <p>{salesMailViews[data.view]} · 共 {number.format(data.total)} 封</p>
          </div>
          <Link className={styles.textLink} prefetch={false}
            href={salesMailHref(data.view, data.year, data.wholePeriod ? data.date : "all") + "#mail-details"}>
            {data.wholePeriod ? "返回单日" : "查看整个区间"}
          </Link>
        </header>
        {data.rows.length ? (
          <ul className={styles.rows}>
            {data.rows.map(row => {
              const content = <>
                  <span className={styles.rowText}>
                    <strong>{row.subject}</strong>
                    <span>{[row.label, row.correspondent, time.format(row.at)].filter(Boolean).join(" · ")}</span>
                  </span>
                  <span className={styles.mailAction}>{row.href ? (row.isManaged ? "客户档案 →" : "邮件原件 →") : "原件未归档"}</span>
              </>;
              return <li key={row.id}>
                {row.href ? <Link href={row.href} className={styles.row} prefetch={false}>{content}</Link> :
                  <div className={styles.row}>{content}</div>}
              </li>;
            })}
          </ul>
        ) : <p className={styles.empty}>所选时间暂无这类已同步邮件。</p>}
        {data.pages > 1 && (
          <nav className={styles.pagination} aria-label="邮件分页">
            {data.page > 1 && <Link href={salesMailHref(data.view, data.year, listedDate, data.page - 1) + "#mail-details"}>上一页</Link>}
            <span>第 {data.page} / {data.pages} 页</span>
            {data.page < data.pages && <Link href={salesMailHref(data.view, data.year, listedDate, data.page + 1) + "#mail-details"}>下一页</Link>}
          </nav>
        )}
      </section>
    </section>
  );
}
