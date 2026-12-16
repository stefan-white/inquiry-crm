import { NextRequest } from "next/server";
import {
  getUserFromRequest,
  getAdminFromRequest,
  success,
  unauthorized,
  fail,
} from "@/lib/api-utils";
import { emailDomain, lookupImap } from "@/lib/imap/accounts";
import { prisma } from "@/lib/prisma";
export async function GET(request: NextRequest) {
  const owner = request.nextUrl.searchParams.get("owner");
  let uid: bigint | undefined;
  if (owner !== null) {
    if (!(await getAdminFromRequest(request))) return unauthorized();
    if (!/^[1-9]\d{0,18}$/.test(owner)) return fail("无效的业务员");
    uid = BigInt(owner);
  } else {
    const user = await getUserFromRequest(request);
    if (!user && !(await getAdminFromRequest(request))) return unauthorized();
    if (user) uid = BigInt(user.userId);
  }
  const raw = request.nextUrl.searchParams.get("domain") || "";
  if (raw.length > 253 || raw.includes("@")) return fail("请提供邮箱域名");
  const domain = emailDomain(raw);
  let result = null;
  if (domain && uid) {
    // Reuse only this owner's successfully synchronized, unambiguous TLS endpoint
    // on the organization's own domain. Never redirect credentials to arbitrary saved hosts.
    const rows = await prisma.mailAccount.findMany({
      where: {
        userId: uid,
        status: 1,
        deletedAt: null,
        lastSyncAt: { not: null },
        email: { endsWith: "@" + domain },
      },
      distinct: ["imapHost", "imapPort", "imapSecure"],
      select: { imapHost: true, imapPort: true, imapSecure: true },
    });
    if (rows.length === 1) {
      const row = rows[0],
        host = emailDomain(row.imapHost);
      if (
        row.imapSecure === 1 &&
        host &&
        (host === domain || host.endsWith("." + domain))
      )
        result = {
          provider: "同域已验证邮箱",
          imapHost: host,
          imapPort: row.imapPort,
          imapSecure: true,
        };
    }
  }
  if (!result && domain) result = await lookupImap(domain);
  const response = success(result);
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
