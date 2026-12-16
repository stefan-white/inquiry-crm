import Link from "next/link";
import { redirect } from "next/navigation";
import { getUserFromCookie } from "@/lib/auth";
import { getTeamUserContext } from "@/lib/team-permissions";
import { shanghaiDay } from "@/lib/customer-mail/inquiry-calendar";
import { formatMailTime, withMailReturn } from "@/lib/customer-mail/original-navigation";
import { departureStates, listSalesDepartures, readDepartureCustomers } from "@/lib/customer-mail/sales-departures";
import DepartureForm from "./DepartureForm";

const path = "/dashboard/operations/sales-departures";
const filters = { all: "全部客户", ...departureStates } as const;
type Filter = keyof typeof filters;

export default async function SalesDeparturesPage({ searchParams }: {
  searchParams: Promise<{ person?: string; status?: string; page?: string }>;
}) {
  const user = await getUserFromCookie();
  const context = user && await getTeamUserContext(user);
  if (!context) redirect("/login");
  if (!context.isCompanyManager) redirect("/dashboard");
  const { person, status, page } = await searchParams;
  const people = await listSalesDepartures(context);
  const registered = people.filter(entry => entry.day);
  const selected = registered.find(entry => entry.id === person) ?? registered[0];
  const filter = typeof status === "string" && Object.hasOwn(filters, status) ? status as Filter : "all";
  const requested = typeof page === "string" && /^[1-9]\d{0,8}$/.test(page) ? Number(page) : 1;
  const collection = selected && await readDepartureCustomers(context, BigInt(selected.id), filter, requested);
  const listHref = (selectedId: string, current: Filter = "all", index = 1) =>
    `${path}?${new URLSearchParams({ person: selectedId, status: current, page: String(index) })}`;
  const returnTo = collection && selected ? listHref(selected.id, filter, collection.page) : path;

  return <main className="mx-auto max-w-5xl space-y-4">
    <nav className="flex flex-wrap gap-3 text-[#422874]">
      <Link href="/dashboard/operations">← 运营工作台</Link>
      <Link href="/dashboard/followups/handoffs">查看客户交接回执</Link>
    </nav>
    <h1 className="text-2xl font-semibold">离职业务员客户交接</h1>
    <p className="text-sm">按登记时归属、现有归属及可核对的历史交接回执统计。登记会保留客户范围，实际转交和接手通过交接流程确认。</p>
    <DepartureForm people={people.filter(entry => !entry.day)} today={shanghaiDay(new Date())} />
    {!registered.length && <p>暂无已登记离职生效日期的业务员。</p>}
    {selected && collection && <>
      <nav aria-label="已登记人员" className="flex flex-wrap gap-3 text-[#422874]">
        {registered.map(entry => <Link key={entry.id} href={listHref(entry.id)}
          aria-current={entry.id === selected.id ? "page" : undefined}>{entry.name} · {entry.day}</Link>)}
      </nav>
      <section aria-label={`${selected.name}的客户交接`}>
        <h2 className="text-lg font-semibold">{selected.name} · {selected.day} 生效（北京时间）</h2>
        <nav aria-label="交接状态" className="my-3 flex flex-wrap gap-2">
          {(Object.entries(filters) as [Filter, string][]).map(([key, label]) =>
            <Link key={key} href={listHref(selected.id, key)} aria-current={filter === key ? "page" : undefined}
              className={filter === key ? "rounded bg-[#422874] px-2 py-1 text-white" : "rounded border px-2 py-1 text-[#422874]"}>
              {label} {key === "all" ? collection.total : collection.counts[key]}
            </Link>)}
        </nav>
        {!collection.items.length && <p>当前范围暂无客户。</p>}
        <ul className="divide-y">
          {collection.items.map(item => {
            const customer = `/dashboard/customers/${item.id}`;
            return <li key={String(item.id)} className="space-y-2 py-3">
              <Link className="font-semibold text-[#422874]" href={`${customer}?${new URLSearchParams({ returnTo })}`}>
                {item.companyName || item.customerName}
              </Link>
              <p className="text-sm" aria-label="客户交接状态">
                {departureStates[item.state]}{item.recipientName && ` · ${item.recipientName}`}
                {item.recordedAt && ` · ${formatMailTime(item.recordedAt)}`}
                {item.acceptedAt && ` · ${formatMailTime(item.acceptedAt)} 确认接手`}
              </p>
              {item.archiveId && <Link prefetch={false} className="text-sm text-[#422874]"
                href={withMailReturn(`/dashboard/mail/archive?id=${item.archiveId}`, returnTo)}>查看转发原件</Link>}
              <details>
                <summary>未结需求与行动（{item.matters.reduce((total, matter) => total + matter.actions.length, 0)} 项行动）</summary>
                <ul className="space-y-2 p-2">
                  {item.matters.map(matter => <li key={String(matter.id)}>
                    <Link className="text-[#422874]" href={matter.project
                      ? `${customer}?${new URLSearchParams({ project: String(matter.project.id), returnTo })}`
                      : `/dashboard/operations?${new URLSearchParams({ matter: String(matter.id), returnTo })}#team-sales-matters`}>
                      {matter.project ? `${matter.project.title} · ` : ""}{matter.title}
                    </Link>
                    <ul className="text-sm">
                      {matter.actions.map(action => <li key={String(action.id)}>
                        {action.kind} · {action.title} · 等待{action.waitFor} · {formatMailTime(action.dueAt)}
                      </li>)}
                    </ul>
                  </li>)}
                </ul>
              </details>
            </li>;
          })}
        </ul>
        {collection.pages > 1 && <nav aria-label="交接客户分页" className="flex gap-4 text-[#422874]">
          {collection.page > 1 && <Link href={listHref(selected.id, filter, collection.page - 1)}>上一页</Link>}
          <span>第 {collection.page} / {collection.pages} 页</span>
          {collection.page < collection.pages && <Link href={listHref(selected.id, filter, collection.page + 1)}>下一页</Link>}
        </nav>}
      </section>
    </>}
  </main>;
}
