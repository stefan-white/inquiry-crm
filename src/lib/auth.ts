import { findMember } from "./wecom";
import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { prisma } from "./prisma";
import { getJwtSecret } from "./jwt-secret";

const USER_COOKIE = "crm_user_token";
const ADMIN_COOKIE = "crm_admin_token";

function getUserSecret() {
  return getJwtSecret("JWT_SECRET");
}

function getAdminSecret() {
  return getJwtSecret("JWT_ADMIN_SECRET");
}

export interface UserPayload {
  wecomMemberId?: string;
  userId: string;
  sessionVersion?: number;
  username: string;
  email: string;
  role: string;
  teamRole?: string;
  departmentId?: string | null;
  managerId?: string | null;
}

export interface AdminPayload {
  userId: string;
  sessionVersion?: number;
  username: string;
  role: "admin";
}

export async function createUserToken(payload: UserPayload): Promise<string> {
  return new SignJWT({ ...payload })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(payload.wecomMemberId ? "1h" : "7d")
    .sign(getUserSecret());
}

export async function createAdminToken(payload: AdminPayload): Promise<string> {
  return new SignJWT({ ...payload })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("12h")
    .sign(getAdminSecret());
}

async function currentAccount(token: string, role: "user" | "admin") {
  let claims;
  try {
    ({ payload: claims } = await jwtVerify(token, role === "admin" ? getAdminSecret() : getUserSecret(), {
      algorithms: ["HS256"], requiredClaims: ["exp", "userId", "role"],
    }));
  } catch {
    return null;
  }
  if (claims.role !== role || typeof claims.userId !== "string" || !/^[1-9]\d{0,19}$/.test(claims.userId)) return null;
  // Tokens issued before this migration belong to generation zero.
  const version = claims.sessionVersion === undefined ? 0 : claims.sessionVersion;
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 0 || version > 0xffffffff) return null;
  const id = BigInt(claims.userId);
  if (id > BigInt("18446744073709551615")) return null;
  let memberId: string | undefined;
  if (claims.wecomMemberId !== undefined) {
    if (role !== "user" || typeof claims.wecomMemberId !== "string") return null;
    const member = await findMember(claims.wecomMemberId);
    if (!member || member.userId !== claims.userId) return null;
    memberId = member.memberId;
  }
  const row = await prisma.user.findFirst({
    where: { id, role, status: 1, deletedAt: null, sessionVersion: version },
    select: { id: true, username: true, email: true, teamRole: true, departmentId: true, managerId: true },
  });
  return row && { ...row, memberId };
}

export async function verifyUserToken(token: string): Promise<UserPayload | null> {
  const row = await currentAccount(token, "user");
  return row && { userId: row.id.toString(), username: row.username, email: row.email, role: "user", wecomMemberId: row.memberId,
    teamRole: row.teamRole, departmentId: row.departmentId?.toString() ?? null, managerId: row.managerId?.toString() ?? null };
}

export async function verifyAdminToken(token: string): Promise<AdminPayload | null> {
  const row = await currentAccount(token, "admin");
  return row && { userId: row.id.toString(), username: row.username, role: "admin" };
}

export async function setUserCookie(token: string) {
  const cookieStore = await cookies();
  cookieStore.set(USER_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 60 * 60 * 24 * 7,
    path: "/",
  });
}

export async function setAdminCookie(token: string) {
  const cookieStore = await cookies();
  cookieStore.set(ADMIN_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 60 * 60 * 12,
    path: "/",
  });
}

export async function getUserFromCookie(): Promise<UserPayload | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(USER_COOKIE)?.value;
  if (!token) return null;
  return verifyUserToken(token);
}

export async function getAdminFromCookie(): Promise<AdminPayload | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(ADMIN_COOKIE)?.value;
  if (!token) return null;
  return verifyAdminToken(token);
}

export async function clearUserCookie() {
  const cookieStore = await cookies();
  cookieStore.delete(USER_COOKIE);
}

export async function clearAdminCookie() {
  const cookieStore = await cookies();
  cookieStore.delete(ADMIN_COOKIE);
}
