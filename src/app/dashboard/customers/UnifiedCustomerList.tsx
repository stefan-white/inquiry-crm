"use client";

import { useState, type ReactNode, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button, Input, Pagination, Select } from "antd";
import {
  ArrowLeftOutlined, ArrowRightOutlined, CalendarOutlined, CheckCircleFilled,
  DownOutlined, MailOutlined, SearchOutlined, SortAscendingOutlined, SortDescendingOutlined, UserOutlined,
} from "@ant-design/icons";
import type { ArchiveReview, CustomerListFilters, FollowGroup, UnifiedCustomerListItem as Customer, UnifiedCustomerPage } from "@/lib/customer-mail/types";
import { followupStatuses, type FollowupStatus } from "@/lib/customers/service";
import CustomerMarketMap from "./CustomerMarketMap";
import { marketName } from "@/lib/customers/markets";
import { NewCustomerButton } from "./CustomerFormModal";
import styles from "./dossiers.module.css";

const reviewLabels: Record<ArchiveReview, string> = { companyPending: "公司待核实", ambiguous: "邮件关联待核实" };
const groups: FollowGroup[] = [...followupStatuses, "全部"];
const tones: Record<FollowupStatus, string> = {
  待交接: styles.pending, 跟进中: styles.active, 沉默: styles.quiet, 已丢: styles.lost,
};
const dateFormat = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" });
const numbers = new Intl.NumberFormat("zh-CN");
const directoryPath = "/dashboard/customers";
const profile = (key: string) => directoryPath + "/" + encodeURIComponent(key);

function CustomerCard({ row }: { row: Customer }) {
  const identity = [...new Set([row.contact, row.email].filter((text) => text && text !== row.title))].join(" · ");
  const waiting = row.progress === "待交接";
  const known = row.handler && !["待交接", "负责人待核实"].includes(row.handler);
  const history = [
    waiting && known ? (row.kind === "crm" ? "登记 " : "") + row.handler : "",
    row.historical.length ? "历史 " + row.historical.join("、") : "",
  ].filter(Boolean).join(" · ");

  return (
    <article className={styles.card} data-customer-key={row.key}>
      <Link className={styles.cardLink} href={profile(row.key)} prefetch={false} aria-label={row.title}>
        <h3 title={row.title}>{row.title}</h3>
        {identity && <p className={styles.identity} title={identity}>{identity}</p>}
        <div className={styles.flags}>
          {<span className={styles.tag + " " + tones[row.progress as FollowupStatus]}>{row.progress}</span>}
          {row.commercial === "已成交" && <span className={styles.wonTag}><CheckCircleFilled /> 已成交</span>}
          {row.ambiguous && <span className={styles.noteTag}>关联待核实</span>}
          {row.companyPending && <span className={styles.noteTag}>公司待核实</span>}
        </div>
        <dl className={styles.fields}>
          <div><dt>项目</dt><dd title={row.need || row.sale?.project || undefined}>{row.need || row.sale?.project || "待补充"}</dd></div>
          {row.commercial === "已成交" && <div><dt>成交依据</dt><dd>{row.sale?.outcome || "CRM 成交登记，原件待补"}</dd></div>}
          <div><dt>下一步</dt><dd title={row.nextAction || undefined}>{row.nextAction || "尚未记录"}</dd></div>
        </dl>
        <div className={styles.cardFooter}>
          <div className={styles.handler}>
            <UserOutlined /><span><span className={styles.sr}>负责人 </span>{waiting ? "待交接" : row.handler}</span>
            {history && <small title={history}>{history}</small>}
          </div>
          <div className={styles.trace}>
            <span title="最近实际沟通"><CalendarOutlined /><span className={styles.sr}>最近沟通 </span>{row.latestAt ? <time dateTime={row.latestAt}>{dateFormat.format(new Date(row.latestAt))}</time> : "暂无沟通日期"}</span>
            <span data-mail-count title="往来邮件"><MailOutlined />{numbers.format(row.messageCount)} 封</span>
          </div>
        </div>
      </Link>
    </article>
  );
}

export default function UnifiedCustomerList({ data, followMode, children }: { data: UnifiedCustomerPage; followMode: boolean; children?: ReactNode }) {
  const router = useRouter();
  const [draft, setDraft] = useState(data.q);
  const listPath = followMode ? "/dashboard/followups" : directoryPath;

  function href(change: CustomerListFilters) {
    const values = {
      review: data.review, country: data.country, q: data.q, handler: data.handler, follow: data.follow, deal: data.wonOnly ? "won" : "",
      view: data.board ? "board" : "", sort: data.sort, page: "1", ...change,
    };
    const params = new URLSearchParams();
    if (values.q) params.set("q", values.q);
    if (values.handler) params.set("handler", values.handler);
    if (values.view === "board") {
      params.set("view", "board");
    } else {
      if (values.review) params.set("review", values.review);
      if (values.country) params.set("country", values.country);
      if (values.deal === "won") params.set("deal", "won");
      if (values.follow && (values.follow !== "全部" || values.deal !== "won")) params.set("follow", values.follow);
      if (values.page !== "1") params.set("page", values.page);
    }
    if (values.sort === "asc") params.set("sort", "asc");
    return (values.view === "board" ? directoryPath : listPath) + (params.size ? "?" + params.toString() : "");
  }
  const navigate = (change: CustomerListFilters) => router.push(href(change), { scroll: false });
  const browse = (follow: FollowGroup) => href({ view: "", follow });
  const wonHref = href({ view: "", deal: "won", follow: "全部" });
  const filterOwner = (handler: string) => navigate({ handler, view: "", follow: followMode ? data.follow : "全部" });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    navigate({ q: draft.trim(), view: "", follow: followMode ? data.follow : "全部" });
  };
  const resultTitle = data.wonOnly ? "已成交客户" : data.follow === "全部" ? "全部客户" : data.follow + "客户";
  const projectFilters = new URLSearchParams();
  if (data.q) projectFilters.set("q", data.q);
  if (data.handler?.startsWith("user:")) projectFilters.set("owner", data.handler.slice(5));
  const projectMarkets = "/dashboard/customers/project-markets" + (projectFilters.size ? "?" + projectFilters : "");

  return (
    <section className={styles.board} aria-label={followMode ? "跟进看板" : "客户档案"}>
      <header className={styles.heading}>
        <h1>{followMode ? "跟进看板" : "客户档案"}</h1>
        <NewCustomerButton />
      </header>
      {followMode && <nav className={styles.dealTabs} aria-label="成交范围">
        <Link href={href({ view: "", deal: "", follow: "全部" })} aria-current={!data.wonOnly ? "page" : undefined} scroll={false}>
          全部客户 <b>{numbers.format(data.allCount)}</b>
        </Link>
        <Link href={wonHref} aria-current={data.wonOnly ? "page" : undefined} scroll={false}>
          <CheckCircleFilled /> 已成交 <b>{numbers.format(data.wonCount)}</b>
        </Link>
      </nav>}
      <div className={styles.tools}>
        <form className={styles.filters} onSubmit={submit}>
          <Input name="q" aria-label="搜索客户、邮箱或需求" placeholder="搜索客户、邮箱或需求"
            prefix={<SearchOutlined />} value={draft} onChange={(e) => setDraft(e.target.value)}
            allowClear onClear={() => navigate({ q: "", follow: followMode ? data.follow : "全部" })} maxLength={100} />
          <Button htmlType="submit" aria-label="搜索">搜索</Button>
        </form>
        <Select aria-label="负责人筛选" placeholder="全部负责人" allowClear value={data.handler || undefined}
          onChange={(value) => filterOwner(value || "")} popupMatchSelectWidth={false}
          showSearch={{ optionFilterProp: "label" }}
          options={[{ value: "", label: "全部负责人" }, ...data.handlers.map((h) => ({ value: h.key, label: h.name }))]} />
        <button className={styles.sort} type="button" aria-label="切换最近沟通排序"
          onClick={() => navigate({ sort: data.sort === "asc" ? "desc" : "asc" })}>
          {data.sort === "asc" ? <SortAscendingOutlined /> : <SortDescendingOutlined />}
          最近沟通 · {data.sort === "asc" ? "最早优先" : "最近优先"}
        </button>
      </div>
      {followMode && <Link href="/dashboard/followups" className={styles.textLink}><ArrowLeftOutlined /> 返回工作清单</Link>}
      {data.handlers.length > 0 && (
        <details className={styles.people}>
          <summary>负责人进度 <DownOutlined /></summary>
          <nav aria-label="负责人进度">
            {data.handlers.map((h) => <button key={h.key} type="button" aria-pressed={data.handler === h.key}
              onClick={() => filterOwner(data.handler === h.key ? "" : h.key)}>
              <b>{h.name}</b><span>跟进中 {h.counts.跟进中}</span><span>沉默 {h.counts.沉默}</span>
            </button>)}
          </nav>
        </details>
      )}

      {data.reconciled.length > 0 && (data.board || data.wonOnly) && <details className={styles.compare}>
        <summary>旧看板成交核对 · {data.reconciled.length} 项</summary>
        <ul>{data.reconciled.map(r => <li key={r.slug}><Link href={profile("history-" + r.slug)} prefetch={false}>
          <strong>{r.label}</strong><span>{r.verdict}</span>
        </Link></li>)}</ul>
      </details>}
      {data.board ? (
        <>
          <Link className={styles.textLink} href={projectMarkets} prefetch={false}>查看项目落地国家 <ArrowRightOutlined /></Link>
          <CustomerMarketMap markets={data.markets} href={(country, won) => href({ country, view: "", deal: won ? "won" : "", follow: "全部" })} />
          {children}
          <section className={styles.archiveIndex} aria-label="客户档案索引">
            <div className={styles.sectionHead}>
              <h2>客户档案索引</h2>
              <Link href={browse("全部")} prefetch={false} className={styles.textLink}>
                全部客户档案 <b>{numbers.format(data.allCount)}</b> <ArrowRightOutlined />
              </Link>
            </div>
            <div className={styles.indexGrid}>
              {[
                { label: "国家待补充", count: data.markets.find(m => m.code === "unknown")?.count ?? 0,
                  detail: "尚未确定客户所在国家或地区", filter: { country: "unknown" } },
                { label: reviewLabels.companyPending, count: data.reviewCounts.companyPending,
                  detail: "公司名称缺失或尚未核实", filter: { review: "companyPending" } },
                { label: reviewLabels.ambiguous, count: data.reviewCounts.ambiguous,
                  detail: "往来邮箱匹配到多个客户档案", filter: { review: "ambiguous" } },
              ].map(({ label, count, detail, filter }) => (
                <Link key={label} href={href({ view: "", follow: "全部", ...filter })} prefetch={false}>
                  <span>{label}</span><b>{numbers.format(count)}</b>
                  <small>{detail}</small><ArrowRightOutlined aria-hidden="true" />
                </Link>
              ))}
            </div>
            <p className={styles.indexNote}>同一份档案可能出现在多个待核实名单中。</p>
          </section>
        </>
      ) : (
        <section className={styles.results} aria-label="客户名册">
          <div className={styles.sectionHead}>
            <h2>{data.wonOnly && <CheckCircleFilled className={styles.wonIcon} />}{data.country && marketName(data.country) + " · "}{data.review && reviewLabels[data.review] + " · "}{resultTitle} <span className={styles.total}>{numbers.format(data.total)}</span></h2>
            <Link className={styles.textLink} href={followMode ? "/dashboard" : href({ view: "board", deal: "", follow: "" })} prefetch={false}><ArrowLeftOutlined /> {followMode ? "返回每日询盘" : "返回看板"}</Link>
          </div>
          <div className={followMode ? styles.followWorkspace : undefined}><div className={styles.facets}>
            <nav aria-label="跟进状态" className={styles.followFilters}>{groups.map((group) => (
              <Link key={group} data-follow={group} href={browse(group)} prefetch={false} scroll={false}
                aria-current={data.follow === group ? "page" : undefined}>{group} <b>{numbers.format(data.counts[group])}</b></Link>
            ))}</nav>
            {!followMode && <Link className={styles.wonFilter} aria-label={data.wonOnly ? "查看所有成交状态" : "只看已成交客户"}
              href={data.wonOnly ? href({ view: "", deal: "", follow: data.follow }) : wonHref} prefetch={false} scroll={false}>
              <CheckCircleFilled /> {data.wonOnly ? "查看所有成交状态" : "只看已成交"}{!data.wonOnly && <b>{data.wonCount}</b>}
            </Link>}
          </div>
          <div>{data.rows.length ? <div className={styles.grid}>
            {data.rows.map((row) => <CustomerCard key={row.key} row={row} />)}
          </div> : <p className={styles.emptyResult} role="status">没有符合当前条件的客户</p>}
          {data.pages > 1 && <nav className={styles.pager} aria-label="客户分页">
            <span>第 {data.page} / {data.pages} 页</span>
            <Pagination current={data.page} total={data.total} pageSize={20} showSizeChanger={false}
              showLessItems size="small" onChange={(page) => navigate({ page: String(page) })} />
          </nav>}</div></div>
        </section>
      )}
    </section>
  );
}
