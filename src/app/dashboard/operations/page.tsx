import { GlobalOutlined, MailOutlined, NodeIndexOutlined, SwapOutlined, TeamOutlined, UserSwitchOutlined, RightOutlined, BarChartOutlined } from "../WorkspaceIcons";
import { readDailyInquiries } from "@/lib/customer-mail/daily";
import { inquiryDateHref } from "@/lib/customer-mail/inquiry-calendar";
import Link from "next/link";
import SourceReturnLink from "@/components/SourceReturnLink";
import { redirect } from "next/navigation";
import { getUserFromCookie } from "@/lib/auth";
import { getTeamUserContext } from "@/lib/team-permissions";
import { contactLabels, readContactCounts } from "@/lib/customer-mail/first-contact";
import { mailReturnPath } from "@/lib/customer-mail/original-navigation";
import { readSalesMatters } from "@/lib/sales-matters";
import SalesMatterPanel from "../SalesMatterPanel";
import styles from "../sales-workbench.module.css";

export default async function OperationsPage({ searchParams }: { searchParams: Promise<{ matter?: string; returnTo?: string }> }) {
  const user = await getUserFromCookie();
  const context = user && await getTeamUserContext(user);
  if (!context) redirect("/login");
  if (!context.isCompanyManager) redirect("/dashboard");
  const { matter, returnTo } = await searchParams;
  const returnPath = mailReturnPath(returnTo);
  const [counts, matters, daily] = await Promise.all([readContactCounts(context), readSalesMatters(context), readDailyInquiries(context)]);
  const days = daily.days.slice(-14);
  const peak = Math.max(1, ...days.map(day=>day.count));
  const tasks = [
    {label:"审核官网询盘", path:"/dashboard/leads", icon:<GlobalOutlined/>},
    {label:"核对邮件分析队列", path:"/dashboard/operations/mail-analysis", icon:<MailOutlined/>},
    {label:"核对首联判定冲突", path:"/dashboard/operations/inquiry-conflicts", icon:<NodeIndexOutlined/>},
    {label:"核对邮件转发记录", path:"/dashboard/operations/mail-forwards", icon:<SwapOutlined/>},
    {label:"核对历史客户归属", path:"/dashboard/operations/customer-ownership", icon:<TeamOutlined/>},
    {label:"核对离职客户交接", path:"/dashboard/operations/sales-departures", icon:<UserSwitchOutlined/>},
  ];

  return <main className={styles.workspace} aria-label="运营工作台">
    <header className={styles.hero}>
      <div><h1>运营工作台</h1><p>{daily.today} · 北京时间</p></div>
      <div className={styles.shortcuts}>
        {returnPath && <SourceReturnLink href={returnPath}>{returnPath.endsWith("#ranked-inquiries") ? "返回上榜企业询盘" :
          returnPath.startsWith("/dashboard/operations/sales-departures?") ? "返回离职交接" :
            returnPath.endsWith("#inquiry-briefing") ? "返回询盘日报" : "返回询盘日历"}</SourceReturnLink>}
        <Link href="#team-sales-matters">核对采购事项</Link>
        <Link href="/dashboard?view=inquiries">查看每日询盘</Link>
      </div>
    </header>
    <nav className={styles.cards} aria-label="团队询盘进度">
      {(["unassigned", "waiting", "assigned", "due", "planned", "done"] as const).map(state =>
        <Link key={state} className={styles.metric} data-emphasis={state === "unassigned"}
          href={"/dashboard/followups/first-contact?status=" + state}>
          <span>{contactLabels[state]}</span><strong>{counts[state]}</strong><RightOutlined className={styles.metricArrow} />
        </Link>)}
    </nav>
    <div className={styles.opsGrid}>
      <section className={styles.panel} aria-label="直接询盘趋势">
        <header className={styles.panelHeader}>
          <div><h2><BarChartOutlined /> 直接询盘趋势</h2><p>近 14 天 · 点击柱形查看当天询盘</p></div>
          <span className={styles.trendTotal}><b>{days.reduce((n,d)=>n+d.count,0)}</b> 条</span>
        </header>
        <div className={styles.chartArea}>
          <div className={styles.bars}>{days.map((d,i)=>
            <Link key={d.day} prefetch={false} aria-label={d.day+" 直接询盘 "+d.count+" 条"}
              href={inquiryDateHref(d.day,daily.today,null,1,"direct",false)+"#inquiry-details"}>
              <div style={{height: (d.count/peak*77)+"%"}} data-empty={!d.count}><b>{d.count}</b></div>
              <time dateTime={d.day}>{i===13?"今天":d.day.slice(5).replace("-","/")}</time>
            </Link>)}</div>
        </div>
      </section>
      <section className={styles.panel} aria-label="运营核对">
        <header className={styles.panelHeader}><h2>运营核对</h2></header>
        <nav className={styles.actions}>{tasks.map(task=><Link key={task.path} href={task.path} prefetch={false}>
          {task.icon}<span>{task.label}</span><RightOutlined/></Link>)}</nav>
      </section>
    </div>
    <SalesMatterPanel data={matters} selectedId={typeof matter === "string" ? matter : undefined} manager />
  </main>;
}
