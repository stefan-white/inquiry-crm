import { NextRequest, NextResponse } from "next/server";
import { createUserToken, setUserCookie } from "@/lib/auth";
import { audit, cookieOptions, exchange, origin, stateCookie } from "@/lib/wecom";
import { prisma } from "@/lib/prisma";

function finish(response: NextResponse) {
  response.headers.set("Cache-Control", "private, no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  response.cookies.set(stateCookie, "", { ...cookieOptions, maxAge: 0 });
  return response;
}

export async function GET(request: NextRequest) {
  const state = request.nextUrl.searchParams.get("state") || "";
  const code = request.nextUrl.searchParams.get("code");
  if (!/^[a-f0-9]{64}$/.test(state) || request.cookies.get(stateCookie)?.value !== state || !code || code.length > 512)
    return finish(new NextResponse("授权已失效，请返回 CRM 重新扫码。", { status: 400 }));
  try {
    const member = await exchange(code);
    const user = member && await prisma.user.findFirst({ where: { id: BigInt(member.userId), role: "user", status: 1, deletedAt: null },
      select: { id: true, username: true, email: true, sessionVersion: true, role: true } });
    if (!member || !user) return finish(new NextResponse("该成员尚未绑定可用的 CRM 账号。", { status: 403 }));
    const token = await createUserToken({ userId: member.userId, username: user.username, email: user.email,
      sessionVersion: user.sessionVersion, role: user.role, wecomMemberId: member.memberId });
    await audit(member, { action: "login" });
    await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    await setUserCookie(token);
    return finish(NextResponse.redirect(new URL("/dashboard", origin)));
  } catch {
    return finish(new NextResponse("企业微信登录暂时不可用，请返回 CRM 重试。", { status: 503 }));
  }
}
