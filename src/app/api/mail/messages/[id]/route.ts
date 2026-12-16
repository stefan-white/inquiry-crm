import { auditWecomWrite } from "@/lib/wecom-operation";
import { errorCategory } from "@/lib/safe-log";
import { NextRequest } from "next/server";
import { fail, getUserFromRequest, success, unauthorized } from "@/lib/api-utils";
import { prisma } from "@/lib/prisma";

import { bodyText } from "@/lib/customer-mail/original-evidence";
import { currentInboxIds } from "@/lib/customers/timeline";

async function getMessage(id: string, userId: string) {
  if (!/^[1-9]\d{0,19}$/.test(id) || BigInt(id) > BigInt("18446744073709551615")) return null;
  if (!(await currentInboxIds(BigInt(userId), [BigInt(id)])).size) return null;
  return prisma.mailMessage.findFirst({
    where: { id: BigInt(id), userId: BigInt(userId), deletedAt: null },
  });
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getUserFromRequest(request);
  if (!user) return unauthorized();
  const { id } = await params;
  const message = await getMessage(id, user.userId);
  if (!message) return fail("邮件不存在", 404);

  const [account, customer, conversation] = await Promise.all([
    prisma.mailAccount.findFirst({
      where: { id: message.accountId, userId: message.userId, deletedAt: null },
      select: { email: true, archiveGeneration: true },
    }),
    message.customerId
      ? prisma.customer.findFirst({
          where: { id: message.customerId, deletedAt: null },
          select: { id: true, customerName: true, companyName: true },
        })
      : null,
    prisma.mailMessage.findMany({
      where: {
        userId: message.userId,
        accountId: message.accountId,
        fromAddress: message.fromAddress,
        normalizedSubject: message.normalizedSubject,
        deletedAt: null,
      },
      select: { id: true, subject: true, receivedAt: true, isRead: true },
      orderBy: { receivedAt: "desc" },
      take: 8,
    }),
  ]);

  if (!account) return fail("邮件不存在", 404);
  const visible = await currentInboxIds(message.userId, conversation.map(item => item.id));
  return success({
    id: message.id.toString(),
    accountId: message.accountId.toString(),
    accountEmail: account.email,
    generation: account.archiveGeneration,
    body: bodyText(message.textContent, message.htmlContent),
    customerId: message.customerId?.toString() || null,
    customer: customer
      ? { id: customer.id.toString(), name: customer.companyName || customer.customerName }
      : null,
    fromAddress: message.fromAddress,
    fromName: message.fromName,
    toAddress: message.toAddress,
    ccAddress: message.ccAddress,
    subject: message.subject,
    textContent: message.textContent,
    htmlContent: message.htmlContent,
    receivedAt: message.receivedAt.toISOString(),
    deliveryAt: message.deliveryAt?.toISOString() ?? null,
    dateHeader: message.dateHeader,
    attachmentCount: message.attachmentCount,
    attachmentDetails: message.attachmentDetails,
    isRead: message.isRead,
    recentConversationMessages: conversation.filter(item => visible.has(item.id)).map((item) => ({
      id: item.id.toString(),
      subject: item.subject,
      receivedAt: item.receivedAt.toISOString(),
      isRead: item.isRead,
    })),
  });
}

async function handlePUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getUserFromRequest(request);
  if (!user) return unauthorized();
  const { id } = await params;
  const message = await getMessage(id, user.userId);
  if (!message) return fail("邮件不存在", 404);
  try {
    const body = await request.json();
    if (typeof body.isRead !== "boolean") return fail("读取状态无效", 400);
    const updated = await prisma.mailMessage.update({
      where: { id: message.id },
      data: { isRead: body.isRead ? 1 : 0 },
    });
    return success({ id: updated.id.toString(), isRead: updated.isRead });
  } catch (error) {
    console.error("Update mail message error:", errorCategory(error));
    return fail("更新失败", 500);
  }
}

export const PUT = auditWecomWrite(handlePUT);
