import { NextRequest } from "next/server";
import { auditWecomWrite } from "@/lib/wecom-operation";
import { fail, forbidden, getUserFromRequest, success, unauthorized } from "@/lib/api-utils";
import { authorizeWebsiteHumanOrigin } from "@/lib/website-lead-http";
import { changeWhatsAppFollowup } from "@/lib/customer-mail/whatsapp-followup";
import { WhatsAppConflict, workflowCommand, workflowId } from "@/lib/customer-mail/whatsapp-workflow";
import { Prisma } from "@/generated/prisma/client";

async function handlePOST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try { authorizeWebsiteHumanOrigin(request); } catch { return forbidden(); }
  if (!request.headers.get("content-type")?.startsWith("application/json")) return fail("需要 JSON 请求", 415);
  const user = await getUserFromRequest(request);
  if (!user) return unauthorized();
  const { id } = await params;
  const command = workflowCommand.safeParse(await request.json().catch(() => null));
  if (!workflowId.safeParse(id).success || !command.success) return fail("请核对回执内容", 400);
  try { return success(await changeWhatsAppFollowup(user, BigInt(id), command.data)); }
  catch (error) {
    if (error instanceof WhatsAppConflict) return fail(error.message, 409);
    if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2034", "P2002"].includes(error.code))
      return fail("记录已变化，请刷新后核对", 409);
    return fail("未能保存回执，请刷新核对", 500);
  }
}
export const POST = auditWecomWrite(handlePOST);
