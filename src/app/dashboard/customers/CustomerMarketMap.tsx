"use client";

import { useState } from "react";
import Link from "next/link";
import { CompassOutlined, GlobalOutlined } from "@ant-design/icons";
import MarketGlobe from "./MarketGlobe";
import { marketPoint, type MarketCount } from "@/lib/customers/markets";
import styles from "./market-map.module.css";

export default function CustomerMarketMap({ markets, href, projectSummary, projectFilters, initialGlobe = false }: {
  markets: MarketCount[];
  href: (country: string, wonOnly: boolean, globe: boolean) => string;
  projectSummary?: { known: number; total: number; customers: number };
  projectFilters?: { wonOnly: boolean; allHref: string; wonHref: string; flatHref: string; globeHref: string };
  initialGlobe?: boolean;
}) {
  const [wonOnly, setWonOnly] = useState(false);
  const [showRanking, setShowRanking] = useState(false);
  const [companyGlobe, setGlobe] = useState(initialGlobe);
  const globe = projectFilters ? initialGlobe : companyGlobe;
  const [active, setActive] = useState("");
  const metric = wonOnly ? "won" : "count";
  const ranked = markets.filter(m => m.code !== "unknown" && m[metric] > 0)
    .sort((a, b) => b[metric] - a[metric]);
  const known = ranked.reduce((sum, m) => sum + m[metric], 0);
  const unknown = markets.find(m => m.code === "unknown")?.[metric] ?? 0;
  const maximum = ranked[0]?.[metric] || 1;
  const focused = ranked.find(m => m.code === active);
  const description = (m: MarketCount) => `${m.label} · ${m[metric]}` +
    (projectSummary ? ` 个项目 · ${m.customers ?? 0} 家客户` : wonOnly ? " 家已成交客户" : " 家客户");
  function markers(project: (p: { x: number; y: number }) => { x: number; y: number } | null) {
    return ranked.map(m => {
      const flat = marketPoint(m.code);
      const point = flat && project(flat);
      if (!point) return null;
      const relative = Math.sqrt(m[metric] / maximum);
      return <a key={m.code} href={href(m.code, wonOnly, globe)} aria-label={description(m)}
        onFocus={() => setActive(m.code)} onBlur={() => setActive("")}
        onMouseEnter={() => setActive(m.code)} onMouseLeave={() => setActive("")}>
        <title>{description(m)}</title>
        <circle cx={point.x} cy={point.y} r={globe ? 3.8 + 5.8 * relative : 4 + 8 * relative}
          className={active === m.code ? styles.activeDot : styles.dot} fillOpacity={0.42 + relative * 0.5} />
      </a>;
    });
  }
  const title = projectSummary ? "项目落地国家" : "客户国家分布";
  return <section className={styles.panel} aria-label={title}>
    <header className={styles.head}>
      <div><h2>{title}</h2>{projectSummary ?
        <p>覆盖 <b>{ranked.length}</b> 个国家和地区 · 已定位 <b>{projectSummary.known}</b> / {projectSummary.total} 个项目 · 对应 {projectSummary.customers} 家客户</p> :
        <p>覆盖 <b>{ranked.length}</b> 个国家和地区 · 已定位 <b>{known}</b> / {known + unknown} 家客户</p>}</div>
      <div className={styles.controls}>
        <div className={styles.switcher} role="group" aria-label="地图统计范围">
          {projectFilters ? <>
            <Link href={projectFilters.allHref} aria-current={projectFilters.wonOnly ? undefined : "page"}>全部项目</Link>
            <Link href={projectFilters.wonHref} aria-current={projectFilters.wonOnly ? "page" : undefined}>已成交项目</Link>
          </> :
          [false, true].map(won => <button key={String(won)} type="button" aria-pressed={won === wonOnly}
            onClick={() => { setWonOnly(won); setActive(""); }}>{won ? "已成交" : "全部客户"}</button>)}
        </div>
        <div className={styles.switcher} role="group" aria-label="地图视图">
          {projectFilters ? <>
            <Link href={projectFilters.flatHref} aria-current={!globe ? "page" : undefined}><CompassOutlined aria-hidden="true" /> 平面地图</Link>
            <Link href={projectFilters.globeHref} aria-current={globe ? "page" : undefined}><GlobalOutlined aria-hidden="true" /> 地球仪</Link>
          </> : <>
            <button type="button" aria-pressed={!globe} onClick={() => { setGlobe(false); setActive(""); }}><CompassOutlined aria-hidden="true" /> 平面地图</button>
            <button type="button" aria-pressed={globe} onClick={() => { setGlobe(true); setActive(""); }}><GlobalOutlined aria-hidden="true" /> 地球仪</button>
          </>}
        </div>
      </div>
    </header>
    <div className={styles.body}>
      <div className={styles.ranking} id="market-country-ranking" data-open={showRanking}>
        <div className={styles.columns}><span>国家 / 地区</span><span>{projectSummary ? "项目" : "客户数"}</span><span>{projectSummary ? "客户" : "占已定位"}</span></div>
        <ol aria-label="国家排名">
          {ranked.map((m,index) => <li key={m.code}><Link href={href(m.code, wonOnly, globe)} prefetch={false}
            data-active={active === m.code} onMouseEnter={() => setActive(m.code)} onMouseLeave={() => setActive("")}
            onFocus={() => setActive(m.code)} onBlur={() => setActive("")}>
            <span className={styles.country}><i aria-hidden="true">{String(index+1).padStart(2,"0")}</i>{m.label}</span><b>{m[metric]}</b><i className={styles.share} aria-hidden style={{width:`${100*m[metric]/maximum}%`}}/><small>{projectSummary ? m.customers ?? 0 : `${(100 * m[metric] / known).toFixed(1)}%`}</small>
          </Link></li>)}
        </ol>
        {!ranked.length && <p className={styles.empty}>{projectSummary ? "当前范围暂无已定位项目" : "当前范围暂无已定位客户"}</p>}
      </div>
      <div className={styles.chart}>
        <div className={styles.stage}>
          {globe ? <MarketGlobe markers={markers} /> : <svg className={styles.flat} viewBox="0 0 900 365" role="group" aria-label="世界地图">
            <image href="/customer-world.svg" width="900" height="365" aria-hidden="true" />
            {markers(p => p)}
          </svg>}
        </div>
        <div className={styles.legend}>{focused ? description(focused) : <><i /><i /><i /> {projectSummary ? "项目数由少到多" : "客户数由少到多"}</>}</div>
      </div>
    </div>
    <footer className={styles.foot}>
      <span className={styles.countNote}>{projectSummary ? "跨国项目在各落地国分别计入，总项目数按项目去重。" : "按客户档案统计，每家计一次。"}</span>
      <button className={styles.mobileRank} type="button" aria-expanded={showRanking} aria-controls="market-country-ranking"
        onClick={() => setShowRanking(open => !open)}>{showRanking ? "收起国家排名" : "查看国家排名"}</button>
      {unknown > 0 ? <Link href={href("unknown", wonOnly, globe)} prefetch={false}>国家待补充 <b>{unknown}</b> →</Link> : <span>国家待补充 0</span>}
    </footer>
  </section>;
}
