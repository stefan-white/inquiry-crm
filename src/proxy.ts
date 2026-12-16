import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { verifyAdminToken, verifyUserToken } from "@/lib/auth";

export async function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname;
  if (path === "/console/login") return NextResponse.next();
  const admin = path === "/console" || path.startsWith("/console/");
  const cookie = admin ? "crm_admin_token" : "crm_user_token";
  const token = request.cookies.get(cookie)?.value;
  if (token && await (admin ? verifyAdminToken(token) : verifyUserToken(token))) return NextResponse.next();
  const login = new URL(admin ? "/console/login" : "/login", request.url);
  if ((path === "/dashboard/customers" || path === "/dashboard/followups") && request.nextUrl.searchParams.get("deal") === "won") {
    login.searchParams.set("deal", "won");
  }
  if (path === "/dashboard/followups") login.searchParams.set("view", "followups");
  if ((path === "/dashboard" || path === "/dashboard/followups") && request.nextUrl.searchParams.get("channel") === "platform")
    login.searchParams.set("channel", "platform");
  if (path === "/dashboard/customers" && request.nextUrl.searchParams.get("view") === "board") login.searchParams.set("view", "board");
  if (path === "/dashboard/customers" && request.nextUrl.searchParams.get("view") === "whatsapp") login.searchParams.set("view", "whatsapp");
  if (path === "/dashboard") {
    const view = request.nextUrl.searchParams.get("view");
    if (view === "inquiries" || view === "forwards") login.searchParams.set("view", view);
    const date = request.nextUrl.searchParams.get("date") || "";
    const page = request.nextUrl.searchParams.get("page") || "";
    const year = request.nextUrl.searchParams.get("year") || "";
    if (/^\d{4}-\d{2}-\d{2}$/.test(date)) login.searchParams.set("date", date);
    if (/^\d{4}$/.test(year)) login.searchParams.set("year", year);
    if (/^[1-9]\d{0,4}$/.test(page)) login.searchParams.set("page", page);
  }
  const response = NextResponse.redirect(login);
  if (token) response.cookies.delete(cookie);
  return response;
}

export const config = {
  matcher: ["/dashboard/:path*", "/console/:path*"],
};
