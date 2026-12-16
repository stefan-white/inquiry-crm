import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { cookieOptions, loginURL, stateCookie } from "@/lib/wecom";

export function GET() {
  if (!process.env.CRM_WECOM_MEMBERS) return new Response("扫码登录尚未启用", { status: 503 });
  const state = randomBytes(32).toString("hex");
  const response = NextResponse.redirect(loginURL(state));
  response.headers.set("Cache-Control", "private, no-store");
  response.cookies.set(stateCookie, state, { ...cookieOptions, maxAge: 300 });
  return response;
}
