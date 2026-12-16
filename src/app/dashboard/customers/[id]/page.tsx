import { reviewedWhatsApp } from "@/lib/customer-mail/whatsapp";
import { WhatsAppEvidence } from "../WhatsAppRecords";
import { notFound, redirect } from "next/navigation";
import { getUserFromCookie } from "@/lib/auth";
import { getTeamUserContext } from "@/lib/team-permissions";
import { readMailProfile, reviewedSaleForKey } from "@/lib/customer-mail/query";
import Link from "next/link";
import SaleDetail from "../SaleDetail";
import CustomerMailDetail from "../CustomerMailDetail";
import RegisteredCustomer from "./RegisteredCustomer";
import SalesMatterPanel from "../../SalesMatterPanel";
import { readSalesMatters } from "@/lib/sales-matters";
import { mailReturnPath } from "@/lib/customer-mail/original-navigation";
import SourceReturnLink from "@/components/SourceReturnLink";

export default async function CustomerPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ ep?: string; mailView?: string; project?: string; returnTo?: string; matter?: string }>;
}) {
  const { id } = await params;
  if (!/^(?:[1-9]\d{0,18}|mail-[a-f0-9]{24,64}|history-[a-z0-9-]{1,80})$/.test(id)) notFound();
  const user = await getUserFromCookie();
  const context = user && (await getTeamUserContext(user));
  if (!context) redirect("/login");
  if (id.startsWith("history-")) {
    const sale = await reviewedSaleForKey(context, id);
    if (!sale) notFound();
    return <><Link href="/dashboard/followups?deal=won">← 返回成交名单</Link><SaleDetail sale={sale} />
      {sale.crmId && <Link href={"/dashboard/customers/" + sale.crmId}>打开登记档案</Link>}</>;
  }
  const wa = /^\d+$/.test(id) ? await reviewedWhatsApp(context, BigInt(id)) : [];
  const matterData = /^\d+$/.test(id) ? await readSalesMatters(context, BigInt(id)) : null;
  const { ep, mailView, project, returnTo, matter } = await searchParams;
  const customerMatters = matterData?.matters.filter(matter => matter.customerHref);
  const selectedProject = typeof project === "string" ? customerMatters?.find(matter => matter.project?.id === project)?.project : null;
  const matters = selectedProject ? customerMatters?.filter(matter => matter.project?.id === selectedProject.id) : customerMatters;
  const returnPath = mailReturnPath(returnTo);
  const backToProjects = returnPath && returnPath.split("?")[0] === "/dashboard/customers/project-markets" ? returnPath : null;
  const backLabel = returnPath?.endsWith("#ranked-inquiries") ? "返回上榜企业询盘" :
    context.isCompanyManager && returnPath?.startsWith("/dashboard/operations/sales-departures?") ? "返回离职交接" :
      context.isCompanyManager && returnPath?.startsWith("/dashboard/operations/customer-ownership?") ? "返回历史客户归属" : null;
  const backToList = backLabel && returnPath ? <SourceReturnLink className="text-[#422874]" href={returnPath}>{backLabel}</SourceReturnLink> : null;
  const salesMatters = matterData && matters && (matters.length || matterData.assignment?.sources.length)
    ? <>{selectedProject && <div className="mt-4 flex flex-wrap items-center gap-3">
      <h2 className="font-semibold">{selectedProject.title}</h2>
      {backToProjects && <Link className="text-[#422874]" href={backToProjects}>返回项目落地国家</Link>}
      <Link className="text-[#422874]" href={`/dashboard/customers/${id}`}>查看该客户全部采购事项</Link>
    </div>}<SalesMatterPanel compact manager={context.isCompanyManager} selectedId={typeof matter === "string" ? matter : undefined}
      evidenceReturnTo={`/dashboard/customers/${id}?${new URLSearchParams({
        ...(selectedProject ? { project: selectedProject.id } : {}),
        ...(returnPath ? { returnTo: returnPath } : {}),
        ...(typeof matter === "string" ? { matter } : {}),
      })}`} data={{
      ...matterData, matters, assignment: selectedProject ? null : matterData.assignment,
    }} /></> : null;
  const profile = await readMailProfile(context, id, ep);
  if (!profile) {
    if (id.startsWith("mail-")) notFound();
    const review = await reviewedSaleForKey(context, id);
    return <>{backToList}<WhatsAppEvidence rows={wa} />{review && <SaleDetail sale={review} />}{salesMatters}<RegisteredCustomer id={id} showMatchedFirst={context.teamRole === "sales"} /></>;
  }
  if (profile.item.key !== id)
    redirect(`/dashboard/customers/${profile.item.key}${ep ? "?ep=" + encodeURIComponent(ep) : ""}`);
  return (
    <>
      {backToList}
      <WhatsAppEvidence rows={wa} />
      {profile.item.sale && <SaleDetail sale={profile.item.sale} />}
      <CustomerMailDetail detail={profile} />
      {salesMatters}
      {profile.item.kind === "crm" && (
        <details className="mt-5" open={mailView === "archive" || undefined}>
          <summary className="cursor-pointer font-medium">登记资料与人工跟进</summary>
          <RegisteredCustomer id={id} embedded />
        </details>
      )}
    </>
  );
}
