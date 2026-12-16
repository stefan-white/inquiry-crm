import { imapTarget } from "./target";
import { fail, success } from "@/lib/api-utils";
import { encrypt } from "@/lib/crypto";
import { prisma } from "@/lib/prisma";
import { authorizeWebsiteHumanOrigin } from "@/lib/website-lead-http";
import { NextRequest } from "next/server";
import { Resolver } from "node:dns/promises";
import { domainToASCII } from "node:url";
import { z } from "zod";

export function emailDomain(value: string) {
  const ascii = domainToASCII(value.trim().toLowerCase());
  if (!ascii || ascii.length > 253 || !/^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z][a-z\d-]{1,62}$/.test(ascii))
    return null;
  return /\.(?:internal|local|localhost|test|invalid|example|onion)$/.test(ascii) ? null : ascii;
}

const providerDirectory = [
  {
    name: "网易企业邮箱",
    imapHost: "imaphz.qiye.163.com",
    mx: /^(?:qiye163mx\d+\.mxmail\.netease\.com|mx\d*\.qiye\.163\.com)$/,
  },
  {
    name: "阿里邮箱",
    imapHost: "imap.qiye.aliyun.com",
    mx: /^(?:mx[a-z\d]*\.mxhichina\.com|mx\d+\.qiye\.aliyun\.com)$/,
  },
  {
    name: "腾讯企业邮箱",
    imapHost: "imap.exmail.qq.com",
    mx: /^mxbiz[12]\.qq\.com$/,
  },
];

type MX = { priority: number; exchange: string };

function imapFromMx(rows: MX[]) {
  if (!rows.length) return null;
  const best = Math.min(...rows.map((r) => r.priority));
  const candidates = rows
    .filter((r) => r.priority === best)
    .map((r) => providerDirectory.find((p) => p.mx.test(r.exchange.toLowerCase().replace(/\.$/, ""))));
  const first = candidates[0];
  if (!first || !candidates.every((c) => c === first)) return null;
  return {
    provider: first.name,
    imapHost: first.imapHost,
    imapPort: 993,
    imapSecure: true,
  };
}

export async function lookupImap(domain: string) {
  const safe = emailDomain(domain);
  if (!safe) return null;
  const resolver = new Resolver({ timeout: 1600, tries: 1 });
  const timer = setTimeout(() => resolver.cancel(), 2200);
  try {
    return imapFromMx(await resolver.resolveMx(safe));
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const settings = z.object({
  email: z.string().trim().email().max(128),
  imapHost: z.string().trim().min(1).max(255),
  imapPort: z.number().int().min(1).max(65535).default(993),
  imapSecure: z.boolean().default(true),
  password: z.string().min(1).max(255),
  collect: z.boolean().default(false),
});

export async function provisionMailbox(req: NextRequest, userId: bigint) {
  try {
    authorizeWebsiteHumanOrigin(req);
  } catch {
    return fail("来源不匹配", 403);
  }
  const parsed = settings.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail("请核对邮箱、服务器、端口和授权码");
  try {
    await imapTarget(parsed.data.imapHost, parsed.data.imapPort);
  } catch {
    return fail("IMAP 地址不在允许的网络范围，或无法安全解析");
  }
  const { password, collect, imapSecure, ...fields } = parsed.data;
  try {
    return await prisma.$transaction(async (tx) => {
      const owners = await tx.$queryRaw<
        { id: bigint }[]
      >`SELECT id FROM users WHERE id=${userId} AND status=1 AND role='user' AND deleted_at IS NULL FOR UPDATE`;
      if (!owners.length) return fail("业务员不存在或已停用", 404);
      if (
        await tx.mailAccount.count({
          where: { userId, email: fields.email, deletedAt: null },
        })
      )
        return fail("该邮箱已添加", 409);
      const box = await tx.mailAccount.create({
        data: {
          ...fields,
          password: encrypt(password),
          userId,
          imapSecure: imapSecure ? 1 : 0,
        },
      });
      const now = new Date();
      if (collect)
        await tx.collectionPlan.create({
          data: {
            userId,
            accountId: box.id,
            enabled: true,
            enabledAt: now,
            nextRunAt: now,
            connectionVersion: box.connectionVersion,
            replayAt: new Date(+now + 86400000),
          },
        });
      return success({ id: String(box.id), email: box.email });
    });
  } catch {
    return fail("添加邮箱失败", 500);
  }
}
