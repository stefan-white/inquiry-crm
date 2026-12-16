import { Fragment } from "react";
import { dispositionLabels } from "@/lib/customer-mail/disposition-options";
import { shanghaiDay } from "@/lib/customer-mail/inquiry-calendar";
import { inquiryExcerpts } from "@/lib/customer-mail/inquiry-excerpts";
import { recipientName } from "@/lib/customer-mail/operator-forwards";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getUserFromCookie } from "@/lib/auth";
import { getTeamUserContext } from "@/lib/team-permissions";
import {
  queueNames,
  readFollowupWork,
  type Queue,
  type WorkParams,
} from "@/lib/customer-mail/followup-work";
import type { CustomerListFilters } from "@/lib/customer-mail/types";
import CustomerWorkspace from "../customers/CustomerWorkspace";
import styles from "./work.module.css";
import DispositionEditor from "./DispositionEditor";
import DeepReviewButton from "./DeepReviewButton";
import InquiryReviewButtons from "@/components/InquiryReviewButtons";
import InquiryChannels from "../InquiryChannels";
import { whatsAppWorklist } from "@/lib/customer-mail/whatsapp-followup";

const path = "/dashboard/followups";
const descriptions: Record<Queue, string> = {
  all: "客户直接来信、官网询盘和已核对的 WhatsApp 需求，按最早收到的日期归属。",
  missing:
    "运营邮箱收到询盘后，系统还没有匹配到转发原件。展开核对详情，查看客户需求、原件和跟进记录，再判断是否需要补转。",
  decisions:
    "处理待核验、待补转和接收人待核实的询盘。匹配到转发原件和业务员后，补转事项自动移出。",
  completed: "已完成的运营事项，可查阅处理备注和邮件依据。",
  forwarded:
    "已识别接收业务员，等待确认接手。展开询盘可查看交接依据和客户往来。",
  review: "查看仍需核对经办人的记录。离职人员的历史交接已单独列出。",
  former: "点击「查看资料并交接」，核对该客户的邮件和跟进记录后，再选择接手业务员。",
  unplanned: "本人负责且尚无有效预约的客户。打开档案可以补充资料、登记跟进或预约下一步。",
  due: "今天及以前到期的预约，最早到期的排在前面。",
  scheduled: "按预约日期从近到远排列。",
};

export default async function Followups({
  searchParams,
}: {
  searchParams: Promise<CustomerListFilters & WorkParams>;
}) {
  const params = await searchParams;
  if (
    !params.queue && !params.channel &&
    (params.deal ||
      params.follow ||
      params.q ||
      params.handler ||
      params.page ||
      params.sort)
  ) {
    return <CustomerWorkspace searchParams={searchParams} followMode />;
  }
  const user = await getUserFromCookie();
  const context = user && (await getTeamUserContext(user));
  if (!context) redirect("/login");
  const data = await readFollowupWork(context, params);
  const whatsappTasks = await whatsAppWorklist(context);
  const selected = data.selected;
  const excerpts = await inquiryExcerpts(context.userId, data.manager
    ? data.items.flatMap(item => item.transfers && item.source ? [item.source] : [])
    : []);
  const scope = {
    channel: data.channel,
    queue: selected,
    period: data.period,
    status: data.status,
    page: data.page,
    q: data.q,
    handler: data.handler,
  };
  function href(queue: Queue, page = 1, channel = data.channel, clear = false) {
    const query = new URLSearchParams({ queue });
    if (channel === "platform") query.set("channel", channel);
    if (!clear && data.q) query.set("q", data.q);
    if (!clear && data.handler) query.set("handler", data.handler);
    if (!clear && queue === "all" && data.period) query.set("period", data.period);
    if (!clear && queue === "all" && data.status) query.set("status", data.status);
    if (page > 1) query.set("page", String(page));
    return path + "?" + query.toString();
  }
  const groups: { title: string; queues: Queue[] }[] = data.manager
    ? [
        { title: "询盘总览", queues: ["all"] },
        {
          title: "询盘交接",
          queues: ["missing", "decisions", "forwarded", "review", "former"],
        },
        ...(data.channel === "direct" ? [{ title: "跟进预约", queues: ["due", "scheduled"] as Queue[] }] : []),
      ]
    : [{ title: "我的客户工作", queues: data.queues }];
  return (
    <section aria-label="跟进看板" className={styles.work}>
      <header className={styles.header}>
        <div>
          <h1>跟进看板</h1>
          <p>
            {data.manager ? "团队跟进" : "我的跟进"} · {data.today}
          </p>
        </div>
        <nav aria-label="成交范围">
          <Link href={path + "/first-contact"}>首联任务</Link>
          {whatsappTasks.items.length > 0 && <Link href="/dashboard/customers?view=whatsapp">WhatsApp 接手与结果（{whatsappTasks.items.length}）</Link>}
          <Link href={path + "/handoffs"}>{data.manager?"交接回执":"我的客户交接"}</Link>
          <Link href={path + "?follow=全部"}>
            全部客户 <b>{data.total}</b>
          </Link>
          <Link href={path + "?deal=won"}>
            已成交 <b>{data.wonCount}</b>
          </Link>
        </nav>
      </header>
      {data.manager && <InquiryChannels channel={data.channel} counts={data.channelCounts}
        directHref={href("all", 1, "direct")} platformHref={href("all", 1, "platform")} />}
      <nav aria-label="工作队列" className={styles.queues}>
        {groups.map((group) => (
          <div key={group.title} className={group.queues.includes("former") ? `${styles.queueGroup} ${styles.handoffGroup}` : styles.queueGroup}>
            <h2>{group.title}</h2>
            <div>
              {group.queues.map((k) => (
                <Link
                  key={k}
                  className={k === "former" ? styles.formerCard : undefined}
                  href={href(k, 1, data.channel, k === "all")}
                  prefetch={false}
                  scroll={false}
                  aria-current={
                    selected === k ||
                    (selected === "completed" && k === "decisions")
                      ? "page"
                      : undefined
                  }
                >
                  <span>{queueNames[k]}</span>
                  <b>{k === "all" ? data.inquiryTotal : data.counts[k]}</b>
                </Link>
              ))}
            </div>
          </div>
        ))}
      </nav>
      <section className={styles.panel} aria-label="工作清单">
        <header>
          <h2>
            {queueNames[selected]} <small>{data.counts[selected]} 项</small>
          </h2>
          <p>{selected === "all" && data.channel === "platform" ? "阿里巴巴国际站和中国制造网的买家询价，展开可查平台通知原件和交接记录。" : descriptions[selected]}</p>
          {selected === "decisions" && (
            <Link className={styles.historyLink} href={href("completed")}>
              查看已办（{data.counts.completed}）
            </Link>
          )}
          {selected === "completed" && (
            <Link className={styles.historyLink} href={href("decisions")}>
              返回运营待办
            </Link>
          )}
        </header>
        <form
          key={[data.channel, selected, data.q, data.handler, data.period, data.status].join(
            "/",
          )}
          action={path}
          className={styles.filters}
        >
          <input type="hidden" name="queue" value={selected} />
          {data.channel === "platform" && <input type="hidden" name="channel" value="platform" />}
          {selected === "all" && (
            <>
              <select
                aria-label="询盘时间"
                name="period"
                defaultValue={data.period}
              >
                <option value="">全部时间</option>
                <option value="30">近 30 天</option>
                {data.years.map((year) => (
                  <option key={year} value={year}>
                    {year} 年（{data.yearCounts[year]}）
                  </option>
                ))}
              </select>
              <select
                aria-label="交接状态"
                name="status"
                defaultValue={data.status}
              >
                <option value="">全部交接状态</option>
                {data.statuses.map((status) => (
                  <option key={status}>{status}</option>
                ))}
              </select>
            </>
          )}
          <input
            type="search"
            name="q"
            maxLength={100}
            aria-label="搜索客户或项目"
            placeholder="搜索客户或项目"
            defaultValue={data.q}
          />
          {data.manager && (
            <select
              name="handler"
              aria-label="筛选经办人"
              defaultValue={data.handler}
            >
              <option value="">全部经办人</option>
              {data.owners.map(([key, name]) => (
                <option key={key} value={key}>
                  {name}
                </option>
              ))}
            </select>
          )}
          <button>筛选</button>
          {data.manager && (
            <DeepReviewButton
              key={JSON.stringify([
                selected,
                data.page,
                data.q,
                data.handler,
                data.items.map((t) => t.id),
              ])}
              scope={scope}
              choices={data.items.map(
                ({ id, title, when, need, transfers, disposition }) => ({
                  id,
                  title,
                  when,
                  need,
                  editable:
                    !!transfers &&
                    (!transfers.some((p) => p.people.length) ||
                      disposition?.action === "verify"),
                  matched: !!transfers?.some((p) => p.people.length),
                  disposition,
                }),
              )}
            />
          )}
          {(data.handler || data.q || data.period || data.status) && (
            <Link href={href(selected, 1, data.channel, true)}>清除筛选</Link>
          )}
        </form>
        {selected === "all" && data.mailState !== "ready" && (
          <p role="status">
            邮件询盘{data.mailState === "pending" ? "正在整理" : "尚未绑定"}
            ，当前清单可能不完整。
          </p>
        )}
        {data.items.length>0 && selected!=="former" && selected!=="missing" &&
          <div className={styles.columnHead} aria-hidden="true">
            <span>客户与需求</span><span>跟进状态</span><span>经办人</span><span>相关日期</span>
          </div>}
        {data.items.map((t) => {
          const handoff = selected === "former" && data.manager && t.handoffId;
          const inquiryReview = data.manager && t.transfers !== undefined;
          const original = t.source ? excerpts.get(t.source) : undefined;
          const Row = handoff ? "article" : Fragment;
          return (
          <Row key={selected + "/" + t.id} {...(handoff ? {className: styles.handoffRow} : {})}>
          {handoff && <header className={styles.handoffHeader}>
            <div>
              <h3>{t.title}</h3>
              <p>{t.need || "询盘需求待补充"}</p>
              {t.handoffSummary && <small>{t.handoffSummary}</small>}
            </div>
            <Link href={path + "/handoffs/" + handoff} prefetch={false}>查看资料并交接 →</Link>
          </header>}
          <details className={selected === "missing" ? styles.reviewRow + " " + styles.row : styles.row}>
            <summary>
              {handoff ? <span>跟进摘要与来源</span> : <>
              <span className={styles.identity}>
                <strong>{t.title}</strong>
                <span>{t.need || "项目待补充"}</span>
              </span>
              <span className={styles.reason}>
                {t.reason}
                {(selected === "due" || selected === "scheduled") && t.plan && (
                  <small className={styles.plan}>{t.plan}</small>
                )}
              </span>
              <span className={styles.owner}>{t.owner}</span>
              <time
                title={
                  t.forwardedAt
                    ? "最近一次转给业务员的日期"
                    : t.transfers || selected === "forwarded"
                      ? "询盘或建档依据日期"
                      : selected === "review" || selected === "former" || selected === "unplanned"
                        ? "参考日期"
                        : "预约日期"
                }
              >
                {t.forwardedAt
                  ? shanghaiDay(new Date(t.forwardedAt)) + " 转交"
                  : t.when || "日期待核实"}
              </time>
              {selected === "missing" && <span className={styles.toggle}>
                <span>查看核对详情 ↓</span><span>收起详情 ↑</span>
              </span>}
              </>}
            </summary>
            <div className={styles.detail}>
              {inquiryReview && (
                <section className={styles.evidence} aria-label="询盘核对详情">
                  <header>
                    <h3>询盘核对详情</h3>
                    {t.source && <a className={styles.proofAction} href={t.source} target="_blank" rel="noreferrer">查看询盘依据 ↗</a>}
                  </header>
                  <dl>
                    <div><dt>客户或联系人</dt><dd>{t.peer || t.title}</dd></div>
                    <div><dt>询盘来源</dt><dd>{t.receivedVia || "待核实"}</dd></div>
                    {original && <div><dt>原件发件人</dt><dd>{original.sender || "未提供"}</dd></div>}
                    <div><dt>{original ? "原件时间" : "询盘日期"}</dt><dd>{original ? new Date(original.at).toLocaleString("zh-CN", {timeZone: "Asia/Shanghai", hour12: false}) : t.when}</dd></div>
                    {(original?.subject || t.originalSubject) && <div className={styles.wide}><dt>原件主题</dt><dd>{original?.subject || t.originalSubject}</dd></div>}
                  </dl>
                  <h4>客户需求</h4>
                  <p>{t.need || "尚无需求摘要"}</p>
                  <h4>原件正文摘录</h4>
                  <p className={styles.excerpt}>{original?.text || (t.source ? "暂无可预览的正文，可打开询盘依据核对。" : "尚未关联询盘原件。")}</p>
                  <h4>转发核验</h4>
                  <p>{t.transfers?.length
                    ? "已匹配 " + t.transfers.length + " 封转发原件，可逐封核对下方的接收人和转发时间。"
                    : "已归档的运营发件中，尚未匹配到这条询盘的转发原件。"}
                    {selected === "missing" && "请结合原件和实际跟进记录，判断是否需要补转。"}
                  </p>
                </section>
              )}
              {t.transfers?.map((proof) => (
                <p key={proof.id}>
                  <a
                    href={"/dashboard/mail/archive?id=" + proof.id}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {new Date(proof.at).toLocaleString("zh-CN", {
                      timeZone: "Asia/Shanghai",
                      hour12: false,
                    })}{" "}
                    · {proof.from} →{" "}
                    {proof.people.map(recipientName).join("、") ||
                      "接收人待核实"}{" "}
                    · 查看转发原件 ↗
                  </a>
                  {proof.primary && proof.people.includes(proof.primary) && <> · 主收件人 {recipientName(proof.primary)}</>}
                  {!!proof.notified.length && <> · 抄送知会 {proof.notified.map(recipientName).join("、")}</>}
                </p>
              ))}
              {!inquiryReview && t.disposition && <p>邮件记录 · {t.status}</p>}
              <dl>
                {t.forwardedAt && (
                  <div>
                    <dt>询盘日期</dt>
                    <dd>{t.when}</dd>
                  </div>
                )}
                {!inquiryReview && t.receivedVia && (
                  <div>
                    <dt>询盘来源</dt>
                    <dd>{t.receivedVia}</dd>
                  </div>
                )}
                <div>
                  <dt>人工跟进计划</dt>
                  <dd>{t.plan || "尚未记录"}</dd>
                </div>
                <div>
                  <dt>最近实际联系</dt>
                  <dd>{t.contact || "暂无记录"}</dd>
                </div>
                <div>
                  <dt>预约跟进</dt>
                  <dd>{t.appointment || "尚未预约"}</dd>
                </div>
                {t.won && (
                  <div>
                    <dt>成交状态</dt>
                    <dd>已成交</dd>
                  </div>
                )}
              </dl>
              {t.disposition &&
              t.disposition.action !== "automatic" &&
              t.recipientKeys?.length &&
              t.disposition.action !== "verify" ? (
                <p className={styles.historyNote}>
                  运营登记 ·{" "}
                  {t.disposition.action === "missed"
                    ? "曾确认漏转"
                    : t.disposition.action === "sent"
                      ? "曾登记补转"
                      : dispositionLabels[t.disposition.action]}
                  {t.disposition.note && " · " + t.disposition.note}
                  {" · "}
                  {new Date(t.disposition.at).toLocaleDateString("zh-CN", {
                    timeZone: "Asia/Shanghai",
                  })}
                </p>
              ) : null}
              {data.manager &&
                t.transfers &&
                (!t.recipientKeys?.length ||
                  t.disposition?.action === "verify") && (
                  <DispositionEditor
                    key={t.disposition?.revision || 0}
                    id={t.id}
                    scope={scope}
                    current={t.disposition}
                    matched={!!t.recipientKeys?.length}
                  />
                )}
              {data.manager && t.review && <InquiryReviewButtons {...t.review} />}
              <div className={styles.links}>
                {!handoff && data.manager && t.handoffId && <Link href={path+"/handoffs/"+t.handoffId}>核对并指定接手人</Link>}
                {t.href !== t.source && (
                  <a href={t.href} target="_blank" rel="noreferrer">
                    {t.href.startsWith("/dashboard/customers/")
                      ? "打开客户档案"
                      : "查看询盘登记"}{" "}
                    ↗
                  </a>
                )}
                {!inquiryReview && t.source && (
                  <a href={t.source} target="_blank" rel="noreferrer">
                    查看询盘依据 ↗
                  </a>
                )}
                {t.whatsappHref && (
                  <a href={t.whatsappHref} target="_blank" rel="noreferrer">查看 WhatsApp 对话依据 ↗</a>
                )}
              </div>
            </div>
          </details>
          </Row>
          );
        })}
        {!data.items.length && (
          <div className={styles.empty}>
            {data.q || data.handler || data.period || data.status
              ? "当前筛选下没有匹配的事项"
              : "当前没有" + queueNames[selected] + "事项"}
          </div>
        )}
        {data.pages > 1 && (
          <nav className={styles.pager} aria-label="工作清单分页">
            {data.page > 1 && (
              <Link href={href(selected, data.page - 1)}>上一页</Link>
            )}
            <span>
              第 {data.page} / {data.pages} 页
            </span>
            {data.page < data.pages && (
              <Link href={href(selected, data.page + 1)}>下一页</Link>
            )}
          </nav>
        )}
      </section>
    </section>
  );
}
