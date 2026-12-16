import { auditWecomWrite } from "@/lib/wecom-operation";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { success, fail, unauthorized, getUserFromRequest } from "@/lib/api-utils";
import { decryptWithMetadata, encrypt } from "@/lib/crypto";
import { testConnection } from "@/lib/imap/client";

async function handlePOST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getUserFromRequest(request);
  if (!user) return unauthorized();

  const { id } = await params;
  const account = await prisma.mailAccount.findFirst({
    where: {
      id: BigInt(id),
      userId: BigInt(user.userId),
      deletedAt: null,
    },
  });

  if (!account) return fail("邮箱账号不存在", 404);

  try {
    const { plaintext: password, shouldReencrypt } = decryptWithMetadata(
      account.password
    );

    if (shouldReencrypt) {
      await prisma.mailAccount.updateMany({
        where: { id: account.id, connectionVersion: account.connectionVersion, password: account.password, deletedAt: null },
        data: { password: encrypt(password) },
      });
    }

    await testConnection({
      host: account.imapHost,
      port: account.imapPort,
      secure: account.imapSecure === 1,
      user: account.email,
      password,
    });

    return success(null, "连接成功");
  } catch (error) {
    return fail(
      error instanceof Error ? error.message : "连接测试失败",
      400
    );
  }
}

export const POST = auditWecomWrite(handlePOST);
