import { auditWecomWrite } from "@/lib/wecom-operation";
import { errorCategory } from "@/lib/safe-log";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { success, fail, unauthorized, getUserFromRequest } from "@/lib/api-utils";
import { z } from "zod";
import { imapTarget } from "@/lib/imap/target";
import { encrypt } from "@/lib/crypto";

const UpdateSchema = z.object({
  email: z.string().email().max(128).optional(),
  imapHost: z.string().min(1).max(255).optional(),
  imapPort: z.number().int().min(1).max(65535).optional(),
  imapSecure: z.boolean().optional(),
  password: z.string().min(1).max(255).optional(),
});

async function getAccount(id: string, userId: string) {
  return prisma.mailAccount.findFirst({
    where: {
      id: BigInt(id),
      userId: BigInt(userId),
      deletedAt: null,
    },
  });
}

async function handlePUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getUserFromRequest(request);
  if (!user) return unauthorized();

  const { id } = await params;
  const account = await getAccount(id, user.userId);
  if (!account) return fail("邮箱账号不存在", 404);

  try {
    const body = await request.json();
    const parsed = UpdateSchema.safeParse(body);
    if (!parsed.success) {
      return fail(parsed.error.issues[0].message);
    }

    const data = parsed.data;
    const changedTarget =
      (data.email !== undefined && data.email !== account.email) ||
      (data.imapHost !== undefined && data.imapHost !== account.imapHost) ||
      (data.imapPort !== undefined && data.imapPort !== account.imapPort) ||
      (data.imapSecure !== undefined && Number(data.imapSecure) !== account.imapSecure);
    if (changedTarget && !data.password) return fail("更改邮箱或 IMAP 连接设置时，请重新输入密码或授权码");
    if (changedTarget || data.password) {
      try { await imapTarget(data.imapHost ?? account.imapHost, data.imapPort ?? account.imapPort); } catch { return fail("IMAP 地址不在允许的网络范围，或无法安全解析"); }
    }
    const password = data.password;
    if (!password) return success({ id, email: account.email });

    const changed = await prisma.$transaction(async tx => {
      const saved = await tx.mailAccount.updateMany({
      where: { id: account.id, userId: account.userId, deletedAt: null, connectionVersion: account.connectionVersion },
      data: {
        email: data.email, imapHost: data.imapHost, imapPort: data.imapPort,
        imapSecure: data.imapSecure === undefined ? undefined : Number(data.imapSecure),
        password: encrypt(password), connectionVersion: { increment: 1 },
        ...(changedTarget ? { archiveGeneration: {increment:1}, uidValidity: null, lastSyncUid: 0, lastSyncAt: null } : {}),
      },
    });
      if (!saved.count) return null;
      const plan = await tx.collectionPlan.updateMany({
        where: { accountId: account.id, userId: account.userId, enabled: true, connectionVersion: account.connectionVersion },
        data: changedTarget
          ? { enabled: false, claim: null, result: "paused" }
          : { connectionVersion: account.connectionVersion + 1, claim: null, result: "waiting", failures: 0, nextRunAt: new Date() },
      });
      return { collectionPaused: changedTarget && plan.count > 0 };
    });
    if (!changed) return fail("邮箱设置已变更，请刷新后重试", 409);
    return success({ id, email: data.email ?? account.email, ...changed });
  } catch (error) {
    console.error("Update mail account error:", errorCategory(error));
    return fail("更新邮箱失败", 500);
  }
}

async function handleDELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getUserFromRequest(request);
  if (!user) return unauthorized();

  const { id } = await params;
  const account = await getAccount(id, user.userId);
  if (!account) return fail("邮箱账号不存在", 404);

  await prisma.mailAccount.update({
    where: { id: BigInt(id) },
    data: { deletedAt: new Date() },
  });

  return success(null, "删除成功");
}

export const PUT = auditWecomWrite(handlePUT);
export const DELETE = auditWecomWrite(handleDELETE);
