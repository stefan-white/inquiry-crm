"use client";

import { useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { ArrowRightOutlined, BankOutlined, FileTextOutlined } from "@ant-design/icons";
import type { readRankedInquiries } from "@/lib/customer-mail/global-500";
import { formatMailTime, withMailReturn } from "@/lib/customer-mail/original-navigation";
import styles from "./global-500.module.css";

type Review = NonNullable<Awaited<ReturnType<typeof readRankedInquiries>>>;
type World = NonNullable<Review["world"]>;
type National = NonNullable<Review["national"]>;
type Need = World["needs"][number];
type Market = National["markets"][number];
type Card = Need | Market["companies"][number];
type Selection = { mode?: string; group?: string; market?: string };
const pendingReason = {
  missing: "来件公司与集团关系缺少依据",
  conflict: "来件当天有多条冲突的集团关系",
  outside_period: "已有集团关系未覆盖来件日期",
  rank_pending: "对应榜单版本的集团排名待核",
  need_pending: "独立采购范围待核",
};
const relationLabel = { parent: "所属集团上榜", listed_company: "来件公司直接上榜", joint_venture: "合资方上榜" };
const dates = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" });
const keyOf = (n: Need) => n.year + "/" + n.groupKey;
const marketKey = (market: Market) => `${market.country}/${market.edition ?? ""}/${market.list}`;
const verifiedCards = <T extends Card>(cards: T[]) => cards.filter(card => card.relationshipVerified);
const unitCount = (cards: Card[]) => new Set(cards.map(card => card.buyerKey)).size;
const needCount = (cards: Card[]) => new Set(cards.filter(card => card.needVerified).map(card =>
  card.linked ? card.needKey : JSON.stringify([card.buyerKey, card.needKey]))).size;

function boardLink(selection: Selection) {
  const query = new URLSearchParams({ view: "board", rankMode: selection.mode ?? "world" });
  if (selection.group) query.set("rankGroup", selection.group);
  if (selection.market) query.set("rankMarket", selection.market);
  return `/dashboard/customers?${query}#ranked-inquiries`;
}

function LinkedPurchase({ entry, back }: { entry: Card; back: string }) {
  const linked = entry.linked;
  return <>
    {entry.relation && <small>{relationLabel[entry.relation]}
      {entry.relationshipSource && <> · <a href={entry.relationshipSource} target="_blank" rel="noreferrer">关系依据 ↗</a></>}
    </small>}
    {!entry.relationshipVerified && <small>集团关系待核</small>}
    {entry.relationshipVerified && !entry.needVerified && <small>独立采购范围待核</small>}
    {entry.relationshipPeriod && <small>
      {entry.relationshipPeriod.from} 起{entry.relationshipPeriod.until && `，至 ${entry.relationshipPeriod.until} 前适用`} · 核对于 {entry.relationshipPeriod.reviewedOn}
    </small>}
    {linked && <div className={styles.proof}>
      <p>{[linked.customer, linked.project, linked.assignee].filter(Boolean).join(" · ")}</p>
      {linked.lastAt && <p>最近沟通 {formatMailTime(linked.lastAt)}</p>}
      {linked.next && <p>{linked.next.title} · 等待{linked.next.waitFor} · {formatMailTime(linked.next.dueAt)}</p>}
      <Link href={`${linked.workbench}${linked.workbench.includes("?") ? "&" : "?"}${new URLSearchParams({ matter: linked.id, returnTo: back })}`}>
        打开采购事项 <ArrowRightOutlined />
      </Link>
    </div>}
    {entry.customerHref && <div className={styles.proof}>
      <Link href={`${entry.customerHref}?${new URLSearchParams({ returnTo: back })}`}>
        打开客户档案 <ArrowRightOutlined />
      </Link>
    </div>}
  </>;
}

function OriginalLinks({ entry, back, national = false }: { entry: Card; back: string; national?: boolean }) {
  const label = national ? entry.group : entry.buyer + " · " + entry.need;
  if (!entry.originals.length) return <time dateTime={entry.date}>{dates.format(new Date(entry.date))}</time>;
  return entry.originals.map((original, index) => <div className={styles.original} key={original.id}>
    <time dateTime={original.date}>{dates.format(new Date(original.date))}</time>
    <Link href={withMailReturn("/dashboard/mail/archive?id=" + original.id, back)} prefetch={false}
      aria-label={label + " · 邮件原件" + (index ? ` ${index + 1}` : "")}>
      <FileTextOutlined /> 邮件原件{index > 0 && ` ${index + 1}`} <ArrowRightOutlined />
    </Link>
  </div>);
}

function groupNeeds(needs: Need[]) {
  const groups = new Map<string, Need[]>();
  for (const need of needs) {
    const key = keyOf(need);
    const group = groups.get(key);
    if (group) group.push(need);
    else groups.set(key, [need]);
  }
  return [...groups.values()].sort((a, b) => b[0].year - a[0].year || (a[0].rank ?? 501) - (b[0].rank ?? 501));
}

function WorldView({ review, selected, setSelected }: {
  review: World; selected: string; setSelected: (value: string) => void;
}) {
  const { edition, reviewedOn, needs } = review;
  const current = needs.filter(n => n.year === edition);
  const groups = groupNeeds(current);
  const history = groupNeeds(needs.filter(n => n.year < edition));
  const confirmed = verifiedCards(current);
  const historical = history.some(g => keyOf(g[0]) === selected) || !groups.length;
  const directory = historical ? history : groups;
  const active = directory.find(g => keyOf(g[0]) === selected) ?? directory[0];
  if (!active) return null;
  const company = active[0];
  const source = review.sources.find(entry => entry.year === company.year);
  const back = boardLink({ mode: "world", group: keyOf(company) });

  return <>
    <header className={styles.header}>
      <p>{edition} 年《财富》世界 500 强榜单 <span>·</span> 核实于 {reviewedOn}</p>
      <dl className={styles.metrics}>
        <div><dt>本届已关联上榜集团</dt><dd>{new Set(confirmed.map(n => n.groupKey)).size}<small> 家</small></dd></div>
        <div><dt>已核来件单位或团队</dt><dd>{unitCount(confirmed)}<small> 个</small></dd></div>
        <div><dt>已核实独立需求</dt><dd>{needCount(confirmed)}<small> 项</small></dd></div>
      </dl>
    </header>
    <div className={styles.workspace}>
      <div className={styles.directory}>
        <div className={styles.switcher} role="group" aria-label="榜单范围">
          {[{ list: groups, label: "本届上榜", past: false }, { list: history, label: "历史上榜", past: true }].map(({ list, label, past }) => {
            return list.length > 0 && <button key={label} type="button" aria-pressed={historical === past}
              onClick={() => setSelected(keyOf(list[0][0]))}>{label} <b>{list.length}</b></button>;
          })}
        </div>
        <div className={styles.list} role="group" aria-label="选择集团">
          {directory.map(([g]) => <button type="button" key={keyOf(g)} aria-pressed={keyOf(g) === keyOf(company)}
            onClick={() => setSelected(keyOf(g))}>
            <span className={styles.rank} aria-label={'第 ' + g.rank + ' 位'}>#{g.rank}</span><strong>{g.group}</strong>
          </button>)}
        </div>
        <select className={styles.select} aria-label="选择集团" value={keyOf(company)} onChange={e => setSelected(e.target.value)}>
          {directory.map(([g]) => <option key={keyOf(g)} value={keyOf(g)}>第 {g.rank} 位　{g.group}</option>)}
        </select>
      </div>
      <article className={styles.detail} aria-label={company.group + "询盘明细"}>
        <div className={styles.title}>
          <div><p>{company.year} 年榜单 · 第 {company.rank} 位{source && <> · <a href={source.url}
            target="_blank" rel="noreferrer">Fortune ↗</a> · 核对于 {source.reviewedOn}</>}</p><h3>{company.group}</h3>
            {company.publishedName && company.publishedName !== company.group && <p>发布方显示名 {company.publishedName}</p>}</div>
          <span>{needCount(verifiedCards(active))} 项需求{active.some(record => !record.relationshipVerified) && " · 有关系待核记录"}</span>
        </div>
        <ul className={styles.needs}>{active.map((n, i) => <li key={JSON.stringify([n.buyerKey, n.needKey])}>
          <div>{active[i - 1]?.buyerKey !== n.buyerKey && <span>{n.buyer}</span>}<p>{n.need}</p>
            <LinkedPurchase entry={n} back={back} /></div>
          <div className={styles.proof}><OriginalLinks entry={n} back={back} /></div>
        </li>)}</ul>
      </article>
    </div>
    <footer>集团归属以来件时为准。同一需求的催复、改价和补充资料合计一项。</footer>
  </>;
}

function NationalView({ review, selection, setSelection }: {
  review: National; selection: string; setSelection: (value: string) => void;
}) {
  const { markets } = review;
  const active = markets.find(m => marketKey(m) === selection) ?? markets[0];
  const back = boardLink({ mode: "national", market: marketKey(active) });
  const general = markets.filter(m => !m.industrial);
  const groupCount = (market: Market) => new Set(verifiedCards(market.companies).map(company => company.groupKey)).size;
  const categories = [
    { label: "综合企业榜", markets: general },
    { label: "工业企业榜", markets: markets.filter(m => m.industrial) },
  ].filter(group => group.markets.length);

  return <>
    <header className={styles.header}>
      <p>按上榜企业所在市场归类 <span>·</span> 核实于 {review.reviewedOn}</p>
      <dl className={styles.metrics}>
        <div><dt>综合榜覆盖国家</dt><dd>{new Set(general.map(market => market.country)).size}<small> 个</small></dd></div>
        <div><dt>综合榜已关联企业或集团</dt><dd>{new Set(general.flatMap(market => verifiedCards(market.companies).map(company => company.groupKey))).size}<small> 家</small></dd></div>
      </dl>
    </header>
    <div className={styles.marketWorkspace}>
      <div className={styles.directory}>
        <div className={styles.marketPicker}>
          {categories.map(category => <div key={category.label}>
            <h3>{category.label}</h3>
            <div className={styles.list} role="group" aria-label={category.label}>
              {category.markets.map(m => <button key={marketKey(m)} type="button" aria-pressed={marketKey(active) === marketKey(m)}
                onClick={() => setSelection(marketKey(m))}><strong>{m.country}{m.edition && ` · ${m.edition}`}</strong><span>{groupCount(m)} 家</span></button>)}
            </div>
          </div>)}
        </div>
        <select className={styles.select} value={marketKey(active)} aria-label="选择国家榜单" onChange={e => setSelection(e.target.value)}>
          {categories.map(c => <optgroup key={c.label} label={c.label}>{c.markets.map(m =>
            <option key={marketKey(m)} value={marketKey(m)}>{m.country}{m.edition && ` · ${m.edition}`} · {groupCount(m)} 家{m.industrial ? "（工业榜）" : ""}</option>)}</optgroup>)}
        </select>
      </div>
      <article className={styles.marketDetail} aria-label={active.country + "上榜企业询盘"}>
        <div className={styles.title}>
          <div><a className={styles.source} href={active.url} target="_blank" rel="noreferrer">{active.list} ↗</a><h3>{active.country}</h3>
            <p>{active.publisher || "发布方待核"} · {active.edition ? `${active.edition} ${active.fiscal ? "财年" : "届"}` : "年份待核"} · 核对于 {active.reviewedOn}</p></div>
          <span>{groupCount(active)} 家企业 · {unitCount(verifiedCards(active.companies))} 个单位或团队 · {needCount(verifiedCards(active.companies))} 项需求</span>
        </div>
        <ul className={styles.companies}>{active.companies.map(c => <li key={JSON.stringify([c.groupKey, c.buyerKey, c.needKey])}>
          <div className={styles.identity}>
            <span className={styles.mark} aria-hidden="true">
              {c.logo ? <Image unoptimized src={c.logo} width={44} height={36} alt="" /> : <BankOutlined />}
            </span>
            <div><h4>{c.group}</h4><small>{c.rank ? "第 " + c.rank + " 位" : "已入榜"}</small>
              {c.publishedName && c.publishedName !== c.group && <p>发布方显示名 {c.publishedName}</p>}</div>
          </div>
          <div className={styles.inquiry}><span>来询方 · {c.buyer}</span><p>{c.need}</p><LinkedPurchase entry={c} back={back} /></div>
          <div className={styles.cardFoot}><OriginalLinks entry={c} back={back} national /></div>
        </li>)}</ul>
      </article>
    </div>
    <footer>工业榜单列。同一集团可出现在不同国家、年份和榜单中。</footer>
  </>;
}

export default function Global500Panel({ review, selection }: { review: Review; selection: Selection }) {
  const [selected, setSelected] = useState(selection);
  const mode = selected.mode === "national" || !review.world ? "national" : "world";
  const worldActive = !!review.world && (mode === "world" || !review.national);
  function select(next: Selection) {
    setSelected(next);
    window.history.replaceState(null, "", boardLink(next));
  }
  return <section className={styles.panel} aria-labelledby="ranked-title" id="ranked-inquiries">
    <div className={styles.heading}>
      <h2 id="ranked-title">上榜企业询盘</h2>
      {(review.world || review.national) && <div className={styles.modes} role="group" aria-label="选择榜单">
        {review.world && <button type="button" aria-pressed={worldActive} onClick={() => select({ ...selected, mode: "world" })}>世界 500 强</button>}
        {review.national && <button type="button" aria-pressed={!worldActive} onClick={() => select({ ...selected, mode: "national" })}>各国 500 强</button>}
      </div>}
    </div>
    {worldActive && review.world ? <WorldView review={review.world} selected={selected.group ?? ""}
      setSelected={group => select({ ...selected, mode: "world", group })} /> : review.national && <NationalView review={review.national}
      selection={selected.market ?? ""} setSelection={market => select({ ...selected, mode: "national", market })} />}
    {review.pending.length > 0 && <details>
      <summary className="cursor-pointer px-4 py-3 font-semibold text-[#422874]">
        {review.pending.some(record => record.reason === "need_pending") ? "榜单来件待核" : "集团关系待核"}（{review.pending.length} 条）
      </summary>
      <ul id="ranked-reconciliation" className="divide-y px-4 text-sm">
        {review.pending.map(record => <li key={JSON.stringify([record.id, record.group, record.reason])} className="space-y-1 py-3">
          <p>{record.buyer} · 拟关联 {record.group}</p>
          <p>{pendingReason[record.reason]} · {dates.format(new Date(record.date))}</p>
          <Link className="text-[#422874]" prefetch={false}
            href={withMailReturn(`/dashboard/mail/archive?id=${record.id}`, boardLink(selected).replace("#ranked-inquiries", "#ranked-reconciliation"))}>
            核对邮件原件
          </Link>
        </li>)}
      </ul>
    </details>}
  </section>;
}
