import Link from "next/link";
import { redirect } from "next/navigation";
import { getUserFromCookie } from "@/lib/auth";
import { formatMailTime } from "@/lib/customer-mail/original-navigation";
import { marketName } from "@/lib/customers/markets";
import { readProjectMarkets } from "@/lib/customers/project-markets";
import { getTeamUserContext } from "@/lib/team-permissions";
import ProjectMarketMap from "./ProjectMarketMap";

const path = "/dashboard/customers/project-markets";

export default async function ProjectMarkets({ searchParams }: {
  searchParams: Promise<{ q?: string; owner?: string; country?: string; page?: string; map?: string; deal?: string }>;
}) {
  const user = await getUserFromCookie();
  const context = user && await getTeamUserContext(user);
  if (!context) redirect("/login");
  const params = await searchParams;
  const data = await readProjectMarkets(context, params);
  const globe = params.map === "globe";
  const pageSize = 25;
  const pages = Math.max(1, Math.ceil(data.details.length / pageSize));
  const page = typeof params.page === "string" && /^[1-9]\d{0,8}$/.test(params.page) ? Math.min(Number(params.page), pages) : 1;
  const query = new URLSearchParams();
  if (data.q) query.set("q", data.q);
  if (data.owner) query.set("owner", data.owner);
  const listUrl = (number: number, country = data.country, won = data.wonOnly, useGlobe = globe) => {
    const selected = new URLSearchParams(query);
    if (country) selected.set("country", country);
    if (useGlobe) selected.set("map", "globe");
    if (won) selected.set("deal", "won");
    if (number > 1) selected.set("page", String(number));
    return path + (selected.size ? "?" + selected : "");
  };
  const company = new URLSearchParams({ view: "board" });
  if (data.q) company.set("q", data.q);
  if (data.owner) company.set("handler", `user:${data.owner}`);
  const rows = data.details.slice((page - 1) * pageSize, page * pageSize);
  return <main className="mx-auto max-w-6xl space-y-4">
    <Link href={`/dashboard/customers?${company}`} className="text-[#422874]">← 客户公司所在国家</Link>
    <form className="flex flex-wrap items-end gap-3" action={path}>
      <label className="grid gap-1">搜索客户或项目<input name="q" maxLength={100} defaultValue={data.q} className="rounded border px-2 py-1" /></label>
      <label className="grid gap-1">客户负责人<select name="owner" defaultValue={data.owner} className="rounded border px-2 py-1">
        <option value="">全部负责人</option>
        {data.owners.map(owner => <option key={owner.id} value={owner.id}>{owner.name}</option>)}
      </select></label>
      {data.country && <input type="hidden" name="country" value={data.country} />}
      {globe && <input type="hidden" name="map" value="globe" />}
      {data.wonOnly && <input type="hidden" name="deal" value="won" />}
      <button className="rounded bg-[#422874] px-3 py-1 text-white" type="submit">筛选</button>
    </form>
    <ProjectMarketMap buckets={data.buckets} summary={data.summary} query={query.toString()} globe={globe} wonOnly={data.wonOnly}
      allHref={listUrl(1, data.country, false)} wonHref={listUrl(1, data.country, true)}
      flatHref={listUrl(page, data.country, data.wonOnly, false)} globeHref={listUrl(page, data.country, data.wonOnly, true)} />
    <header className="flex flex-wrap items-center gap-3">
      <h2 className="text-lg font-semibold">{data.country ? `${marketName(data.country)} · ` : ""}
        {data.wonOnly ? "已成交项目" : "全部可见项目"} · {data.details.length} 个项目</h2>
      {data.country && <Link className="text-[#422874]" href={listUrl(1, "")}>清除国家筛选</Link>}
    </header>
    {rows.length ? <ul className="divide-y rounded border border-gray-200 bg-white px-4">
      {rows.map(project => <li className="space-y-1 py-3" key={project.id}>
        <Link className="font-semibold text-[#422874]" href={`/dashboard/customers/${project.customerId}?${new URLSearchParams({
          project: project.id, matter: project.matterId, returnTo: listUrl(page),
        })}`}>{project.title}</Link>
        {project.won && <span className="ml-2 text-sm text-[#422874]">已成交</span>}
        <p className="text-sm">{project.customer} · 客户负责人 {project.owner} · {project.countries.join("、")}</p>
        {project.locationConflict && <p className="text-sm">邮件中的落地国家待核对</p>}
        <p className="text-sm">{project.matters} 项采购需求 · {project.awaiting} 项待核对响应 · {project.actions} 项未结行动</p>
        {project.latest && <p className="text-sm">最近沟通 {formatMailTime(project.latest)} 北京时间</p>}
        {project.next && <p className="text-sm">下一动作 {project.next.title} · 等待{project.next.waitFor} · {formatMailTime(project.next.dueAt)} 北京时间</p>}
      </li>)}
    </ul> : <p>当前范围暂无可查看的项目。</p>}
    {pages > 1 && <nav className="flex gap-4" aria-label="项目分页">
      {page > 1 && <Link href={listUrl(page - 1)}>上一页</Link>}
      <span>第 {page} / {pages} 页</span>
      {page < pages && <Link href={listUrl(page + 1)}>下一页</Link>}
    </nav>}
  </main>;
}
