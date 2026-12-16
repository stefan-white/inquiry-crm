import Link from "next/link";
import { redirect } from "next/navigation";
import { getUserFromCookie } from "@/lib/auth";
import { getTeamUserContext } from "@/lib/team-permissions";
import { readHandoffReceipts } from "@/lib/customer-mail/dossier-handoff";
import HandoffForm from "./HandoffForm";
const date = (value: Date) =>
  value.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  const user = await getUserFromCookie();
  const ctx = user && (await getTeamUserContext(user));
  if (!ctx) redirect("/login");
  const page = parseInt((await searchParams).page || "1", 10) || 1;
  const { rows, pages, current } = await readHandoffReceipts(ctx, page);
  return (
    <section className="grid max-w-3xl gap-3">
      <Link href="/dashboard/followups">返回跟进看板</Link>
      <h1 className="text-2xl font-semibold">
        {ctx.isCompanyManager ? "客户交接回执" : "我的客户交接"}
      </h1>
      {!rows.length && <p>暂无客户交接记录。</p>}
      {rows.map((r) => (
        <article
          key={String(r.id)}
          className="rounded-lg border border-gray-200 bg-white p-4"
        >
          <Link href={"/dashboard/customers/" + r.customerId}>
            {r.title} · 打开客户档案
          </Link>
          <p>
            {r.owner} · 指定于 {date(r.assigned)}
          </p>
          <p>
            {r.superseded
              ? "已改派"
              : r.accepted
                ? "已接手 · " + date(r.accepted)
                : "等待业务员接手"}
          </p>
          {!ctx.isCompanyManager && !r.accepted && (
            <HandoffForm receipt={String(r.id)} />
          )}
        </article>
      ))}
      {pages > 1 && (
        <nav aria-label="交接分页">
          {current > 1 && <Link href={"?page=" + (current - 1)}>上一页</Link>}{" "}
          第 {current}/{pages} 页{" "}
          {current < pages && (
            <Link href={"?page=" + (current + 1)}>下一页</Link>
          )}
        </nav>
      )}
    </section>
  );
}
