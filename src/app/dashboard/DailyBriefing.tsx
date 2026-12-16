import Link from "next/link";
import { formatMailTime, withInquiryReturn, withMailReturn } from "@/lib/customer-mail/original-navigation";
import { inquiryDateHref } from "@/lib/customer-mail/inquiry-calendar";
import { readInquiryBusinessCalendar } from "@/lib/customer-mail/inquiry-business-calendar";
import { readInquiryQueueCounts } from "@/lib/customer-mail/inquiry-queue-view";
import { platformReviewDay } from "@/lib/customer-mail/platform-review";
import type { TeamUserContext } from "@/lib/team-permissions";
import type { Inquiry } from "@/lib/customer-mail/daily";
import BriefingSections, {
  ReadOutlined,
  FlagOutlined,
  ExclamationCircleOutlined,
} from "./BriefingSections";
import {
  readBriefingHistory,
  readEditorialNote,
  type Briefing,
} from "@/lib/customer-mail/briefing";
import s from "./briefing.module.css";

const time = (at: string) =>
  new Date(at).toLocaleTimeString("zh-CN", {
    timeZone: "Asia/Shanghai",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });

export default async function DailyBriefing({
  report,
  highlights = [],
  today,
  detailsHref,
  context,
  canReview,
}: {
  report: Briefing;
  highlights?: Inquiry[];
  today: boolean;
  detailsHref: string;
  context: TeamUserContext;
  canReview: boolean;
}) {
  const dayOptions = { date: report.day, dayOnly: true };
  const [history, manual, ai, supplement, communication, due, queue, platform] = await Promise.all([
    readBriefingHistory(report),
    readEditorialNote(report),
    readEditorialNote(report, "ai-morning.json"),
    readEditorialNote(report, "reconciled.json"),
    readInquiryBusinessCalendar(context, "communication", dayOptions),
    readInquiryBusinessCalendar(context, "due", dayOptions),
    canReview ? readInquiryQueueCounts(context.userId, report.day) : null,
    canReview ? platformReviewDay(context, report.day) : [],
  ]);
  const editions = manual?.primary ? [manual, ai] : [ai, manual];
  if(supplement) editions.push(supplement);
  const note = editions.find((edition) => edition?.inquiryChannel === "direct" && edition.points.length);
  const at = ai?.generatedAt ?? ai?.source.match(/生成于 (\d{4}-\d{2}-\d{2} \d{2}:\d{2})$/)?.[1]?.replace(" ","T").concat(":59+08:00");
  const recovered = today && ai?.points[0]?.title === "收信覆盖待核对" && at && report.allCheckedAfter && report.allCheckedAfter > Date.parse(at);
  const top = !note && report.items[0];
  const { counts } = report;
  const returnTo = detailsHref.replace(/#inquiry-details$/, "#inquiry-briefing");
  const sections = [];
  // Keep current task state out of archived reports and model inputs.
  const progress = new Map(highlights.flatMap(item =>
    item.contactProgress && item.firstContactHref ? [[item.href, {
      ...item.contactProgress, task: item.firstContactHref,
    }] as const] : []));
  function currentProgress(href: string) {
    const row = progress.get(href);
    if (!row) return null;
    const nextAt = row.followed ? null : row.appointment ?? row.deadline;
    return <div className="mt-1 border-l-2 border-[#EE9000] pl-2 text-sm">
      <p>当前进度 · {row.person} · {row.response}</p>
      <p>{row.next}{nextAt && " · " + formatMailTime(nextAt) + "（北京时间）"}</p>
      {href !== row.task && <Link href={withInquiryReturn(row.task, returnTo)} prefetch={false}>查看首联任务</Link>}
      {row.source && href !== row.source && <Link href={withMailReturn(row.source, returnTo)} prefetch={false}>查看收件原件</Link>}
    </div>;
  }
  for (const edition of editions) {
    if (!edition?.points.length) continue;
    sections.push({
      label: edition === supplement ? (ai ? "早报差异复核" : "历史补报") : edition === note ? "项目早报" : edition.inquiryChannel !== "direct"
        ? (edition === ai ? "历史自动早报（原口径）" : "历史摘记（原口径）")
        : edition === ai ? "自动生成原稿" : "上传摘记",
      count: edition.points.length,
      content: (
        <>
          <p className={s.source}>
            {edition.source} · {edition.window}
          </p>
          <ul className={s.notes}>
            {edition.points.map((p, i) => (
              <li key={i}>
                <h3>{recovered && edition===ai && i===0 ? "生成时收信异常 · 现已恢复" : p.title}</h3>
                <p>{p.action}</p>
                {Boolean(p.references?.length) && <details className={s.evidence}><summary>查看依据（{p.references?.length}）</summary>
                {p.references?.map((ref) => (
                  <Link key={ref.href} prefetch={false} href={withMailReturn(ref.href, returnTo)}>
                    {ref.label} ↗　
                  </Link>
                ))}</details>}
              </li>
            ))}
          </ul>
        </>
      ),
    });
  }
  for (const [mode, data, label] of [
    ["communication", communication, "采购沟通动态"], ["due", due, "采购到期事项"],
  ] as const) {
    sections.push({
      label, count: data.total,
      content: <>
        {data.rows.length ? <ul className={s.records}>{data.rows.map(item => {
          const workbench = context.isCompanyManager ? "/dashboard/operations?" : "/dashboard?view=workbench&";
          const href = item.taskId ? withInquiryReturn(`/dashboard/followups/first-contact?task=${item.taskId}`, returnTo)
            : workbench + new URLSearchParams({ matter: String(item.matterId), returnTo });
          return <li key={item.id}>
            <span className={s.tag}>{item.group}</span>
            <div>
              <Link href={href}>
                {item.label}{item.matter ? ` · ${item.matter}` : ""}
              </Link>
              <p>{[item.customer, item.project?.title, item.person, formatMailTime(item.at)].filter(Boolean).join(" · ")}</p>
              <p>{item.note}</p>
              {item.sourceHref && <Link href={withMailReturn(item.sourceHref, returnTo)} prefetch={false}>查看往来原件 ↗</Link>}
            </div>
          </li>;
        })}</ul> : <p>当日暂无可见的{label}。</p>}
        <Link href={inquiryDateHref(report.day, data.today, data.year, 1, "direct", !context.isCompanyManager, mode)}>
          在日历中查看全部{label}
        </Link>
      </>,
    });
  }
  sections.push(
    {
      label: "业务记录",
      count: report.items.length,
      content: (
        <>
          {report.items.length ? (
            <ul className={s.records}>
              {report.items.map((item, i) => (
                <li key={item.href + i}>
                  <span className={s.tag}>{item.label}</span>
                  <div>
                    <Link href={withInquiryReturn(item.href, returnTo)} prefetch={false}>
                      {item.title} ↗
                    </Link>
                    <p>{item.detail}</p>
                    {currentProgress(item.href)}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p>当日暂无可见业务记录。</p>
          )}
          <Link href={detailsHref} prefetch={false}>
            查看当日询盘明细 ↓
          </Link>
        </>
      ),
    },
    {
      label: "当日留档",
      count: history.length,
      content: history.length ? (
        <ol className={s.timeline}>
          {history.map((entry, i) => (
            <li key={entry.at}>
              <details open={i === 0}>
                <summary>
                  <time dateTime={entry.at}>{time(entry.at)}</time>
                  <span>{entry.inquiryChannel ? "" : "原统计口径 · "}{entry.summary}</span>
                </summary>
                <ul>
                  {entry.reminders.map((text) => (
                    <li key={text}>{text}</li>
                  ))}
                </ul>
                <div className={s.refs}>
                  {entry.references.map(({ label, href }, n) => (
                    <Link key={n} href={withMailReturn(href, returnTo)} prefetch={false}>
                      {label} ·{" "}
                      {report.items.find((item) => item.href === href)?.title ||
                        "查看留档依据"}{" "}
                      ↗
                    </Link>
                  ))}
                </div>
              </details>
            </li>
          ))}
        </ol>
      ) : (
        <p>
          {today
            ? "采集服务每小时保存一次当时的摘要。"
            : "这一天没有留档，当前摘要根据现存记录回看。"}
        </p>
      ),
    },
  );
  return (
    <section id="inquiry-briefing" aria-label="询盘日报" className={s.brief}>
      <header className={s.header}>
        <h2>
          <ReadOutlined aria-hidden />
          询盘日报
        </h2>
        <span>{context.isCompanyManager ? "运营范围" : "本人业务范围"}</span>
        <time dateTime={report.day}>{report.day.replaceAll("-", " / ")}</time>
      </header>
      <div className={s.overview}>
        <div className={s.numbers}>
          <dl aria-label="询盘数量">
            <div className={s.total}>
              <dt>{today ? "今日直接询盘" : "当日直接询盘"}</dt>
              <dd>
                {counts.total}
                <small>条</small>
              </dd>
            </div>
            <div>
              <dt>网站表单</dt>
              <dd>{counts.web}</dd>
            </div>
            <div>
              <dt>邮件询盘</dt>
              <dd>{counts.mail}</dd>
            </div>
            {counts.whatsapp > 0 && <div><dt>WhatsApp</dt><dd>{counts.whatsapp}</dd></div>}
          </dl>
          <p className={s.scope}>
            北京时间 00:00 起 · 按已入库记录统计
            {counts.forwarded > 0 && (
              <strong>另有 {counts.forwarded} 条转发线索</strong>
            )}
          </p>
        </div>
        {top && (
          <div className={s.focus}>
            <span>
              <FlagOutlined aria-hidden />{" "}
              优先查看
            </span>
            <h3>
              {(
                <Link href={withInquiryReturn(top.href, returnTo)} prefetch={false}>
                  {top.title} ↗
                </Link>
              )}
            </h3>
            <p>{top.detail}</p>
          </div>
        )}
      </div>
      {Boolean(recovered) && <p className={s.recovered}>收信已恢复 · 全部启用邮箱均已完成收件和已发送文件夹检查。 <Link href="/dashboard/mail/settings">查看邮箱状态 ↗</Link></p>}
      {report.coverageAlerts.length > 0 && (
        <aside className={s.warning}>
          <ExclamationCircleOutlined aria-hidden />
          <div>
            <strong>收信覆盖提醒</strong>
            <ul>
              {report.coverageAlerts.map((text) => (
                <li key={text}>{text}</li>
              ))}
            </ul>
          </div>
          <Link href="/dashboard/mail/settings">邮箱状态 ↗</Link>
        </aside>
      )}
      {report.activityReminders.length > 0 && (
        <ul className={s.activity}>
          {report.activityReminders.map((text) => (
            <li key={text}>{text}</li>
          ))}
        </ul>
      )}
      {queue && <p className={s.scope}>
        当日邮件待分析 {String(queue.pending)} 封 · 待重试 {String(queue.retry)} 封 · 已停止重试 {String(queue.stopped)} 封 ·{" "}
        <Link href={"/dashboard/operations/mail-analysis?date=" + report.day}>查看处理队列 ↗</Link>
        {(platform === null || platform.length > 0) && <> · <Link prefetch={false}
          href={"/dashboard/operations/mail-analysis?date=" + report.day + "#platform-review"}>
          {platform === null ? "平台待核数量未知" : `平台待核 ${platform.length} 封`} ↗
        </Link></>}
      </p>}
      <BriefingSections key={report.day} sections={sections} initial={note ? "项目早报" : null} />
    </section>
  );
}
