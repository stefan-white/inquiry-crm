import UnifiedLoginPage from "./_components/UnifiedLoginPage";
import { redirect } from "next/navigation";
import { getUserFromCookie, getAdminFromCookie } from "@/lib/auth";

export default async function HomePage() {
  if (await getUserFromCookie()) redirect("/dashboard");
  if (await getAdminFromCookie()) redirect("/console");
  return <UnifiedLoginPage wecomEnabled={!!process.env.CRM_WECOM_MEMBERS} />;
}
