import UnifiedLoginPage from "../_components/UnifiedLoginPage";

export default async function LoginPage({ searchParams }: {
  searchParams: Promise<{ deal?: string; view?: string; date?: string; year?: string; page?: string; channel?: string }>;
}) {
  const {deal, view, date, year, page, channel} = await searchParams;
  let path = "/dashboard";
  const query = new URLSearchParams();
  if (view === "followups" || deal === "won" || view === "board" || view === "whatsapp") {
    path = view === "followups" ? "/dashboard/followups" : "/dashboard/customers";
    if (deal === "won") query.set("deal", "won");
    else if (view === "board") query.set("view", "board");
    else if (view === "whatsapp") query.set("view", "whatsapp");
  } else {
    if (view === "inquiries" || view === "forwards") query.set("view", view);
    if (typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date)) query.set("date", date);
    if (typeof year === "string" && /^\d{4}$/.test(year)) query.set("year",year);
    if (typeof page === "string" && /^[1-9]\d{0,4}$/.test(page)) query.set("page", page);
  }
  if (channel === "platform" && (path === "/dashboard" || path === "/dashboard/followups")) query.set("channel", channel);
  return <UnifiedLoginPage wecomEnabled={!!process.env.CRM_WECOM_MEMBERS} workspacePath={path + (query.size ? "?" + query.toString() : "")} />;
}
