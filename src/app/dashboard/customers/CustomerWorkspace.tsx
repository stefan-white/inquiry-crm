import Link from "next/link";
import { reviewedWhatsApp } from "@/lib/customer-mail/whatsapp";
import { WhatsAppDirectory } from "./WhatsAppRecords";
import { redirect } from "next/navigation";
import { getUserFromCookie } from "@/lib/auth";
import { getTeamUserContext } from "@/lib/team-permissions";
import { operationsAccess, ownedMailScope, readUnifiedCustomers } from "@/lib/customer-mail/query";
import type { CustomerListFilters } from "@/lib/customer-mail/types";
import { readRankedInquiries } from "@/lib/customer-mail/global-500";
import Global500Panel from "./Global500Panel";
import UnifiedCustomerList from "./UnifiedCustomerList";
import WhatsAppFollowup from "./WhatsAppFollowup";
import { whatsAppWorklist } from "@/lib/customer-mail/whatsapp-followup";

export default async function CustomerWorkspace({ searchParams, followMode = false }: { searchParams: Promise<CustomerListFilters>; followMode?: boolean }) {
  const user = await getUserFromCookie();
  if (!user) redirect("/login");
  const context = await getTeamUserContext(user);
  if (!context) redirect("/login");
  const params = await searchParams;
  if (!followMode && params.view === "whatsapp") {
    const data = await whatsAppWorklist(context);
    const rows = await reviewedWhatsApp(context);
    if (!data.items.length) return <WhatsAppDirectory rows={rows} />;
    return <>
      <WhatsAppFollowup data={data} candidateLabel={process.env.CRM_CANDIDATE_LABEL} />
      <details><summary className="cursor-pointer py-3">查看原 WhatsApp 与邮件核对目录</summary><WhatsAppDirectory rows={rows} /></details>
    </>;
  }
  const scope = await operationsAccess(context);
  const whatsappTasks = followMode ? await whatsAppWorklist(context) : null;
  const data = await readUnifiedCustomers(context, scope, followMode ? {
    ...params, follow: params.follow || (params.deal === "won" || params.q || params.handler ? "全部" : "待交接"), view: undefined,
  } : params);
  const review = data.board && !followMode && !data.q && !data.handler && (scope || context.teamRole === "sales")
    ? await readRankedInquiries(context, scope?.own ?? (await ownedMailScope(context)).own) : null;
  return <UnifiedCustomerList key={data.q} data={data} followMode={followMode}>
    {whatsappTasks && whatsappTasks.items.length > 0 && <Link className="block rounded-lg border border-[#ddd6ef] bg-[#f5f2fb] p-3 text-[#36205d] underline" href="/dashboard/customers?view=whatsapp">WhatsApp 接手与结果 · {whatsappTasks.items.length} 项，其中 {whatsappTasks.items.filter(row => row.review.handoff.state === "requested").length} 项等待本人回执 ↗</Link>}
    {!followMode && data.board && <Link className="underline" href="/dashboard/customers?view=whatsapp">WhatsApp 客户与邮件核对 ↗</Link>}
    {review && <Global500Panel review={review} selection={{
      mode: params.rankMode, group: params.rankGroup, market: params.rankMarket,
    }} />}
  </UnifiedCustomerList>;
}
