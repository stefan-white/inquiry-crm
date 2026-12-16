import { getTeamUserContext } from "./team-permissions";
import { parsePagination } from "./pagination";
import { NextRequest } from "next/server";
import { verifyUserToken, verifyAdminToken } from "./auth";
import type { UserPayload, AdminPayload } from "./auth";

export function success(data: unknown = null, message = "ok") {
  return Response.json({ code: 0, message, data });
}

export function fail(message: string, code = 400) {
  return Response.json({ code, message, data: null }, { status: code });
}

export function unauthorized(message = "未登录或登录已过期") {
  return Response.json({ code: 401, message, data: null }, { status: 401 });
}

export function forbidden(message = "无权限") {
  return Response.json({ code: 403, message, data: null }, { status: 403 });
}

const requestUsers = new WeakMap<NextRequest, Promise<UserPayload | null>>();

export async function getUserFromRequest(
  request: NextRequest
): Promise<UserPayload | null> {
  const token = request.cookies.get("crm_user_token")?.value;
  if (!token) return null;
  const cached = requestUsers.get(request);
  if (cached) return cached;
  const user = verifyUserToken(token);
  requestUsers.set(request, user);
  return user;
}

export async function getTeamFromRequest(request: NextRequest) {
  const user = await getUserFromRequest(request);
  return user && getTeamUserContext(user);
}

export async function getAdminFromRequest(
  request: NextRequest
): Promise<AdminPayload | null> {
  const token = request.cookies.get("crm_admin_token")?.value;
  if (!token) return null;
  return verifyAdminToken(token);
}

export function getPagination(request: NextRequest) {
  return parsePagination(request.nextUrl.searchParams);
}
