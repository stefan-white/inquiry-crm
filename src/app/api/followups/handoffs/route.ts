import { auditWecomWrite } from "@/lib/wecom-operation";
import { NextRequest } from "next/server";
import { z } from "zod";
import {
  fail,
  forbidden,
  getUserFromRequest,
  success,
  unauthorized,
} from "@/lib/api-utils";
import { getTeamUserContext } from "@/lib/team-permissions";
import { authorizeWebsiteHumanOrigin } from "@/lib/website-lead-http";
import {
  acceptHandoff,
  assignDossier,
  HandoffConflict,
} from "@/lib/customer-mail/dossier-handoff";
import { Prisma } from "@/generated/prisma/client";

const id = z.string().regex(/^[1-9]\d{0,18}$/);
const action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("accept"), id }),
  z.object({
    action: z.literal("assign"),
    dossierId: z.string().regex(/^[a-f0-9]{24,64}$/),
    stamp: z.string().regex(/^[a-f0-9]{64}$/),
    customerId: id.nullable(),
    previousOwner: id.nullable(),
    previousReceipt: id.nullable(),
    target: id,
    operationKey: z.uuid(),
  }),
]);
async function handlePOST(req: NextRequest) {
  try {
    authorizeWebsiteHumanOrigin(req);
  } catch {
    return forbidden();
  }
  if (!req.headers.get("content-type")?.startsWith("application/json"))
    return fail("需要 JSON 请求", 415);
  const user = await getUserFromRequest(req);
  const ctx = user && (await getTeamUserContext(user));
  if (!ctx) return unauthorized();
  const body = action.safeParse(await req.json().catch(() => null));
  if (!body.success) return fail("请核对交接信息");
  try {
    if (body.data.action === "accept")
      return (await acceptHandoff(ctx, BigInt(body.data.id)))
        ? success()
        : forbidden();
    if (!ctx.isCompanyManager) return forbidden();
    return success({ customerId: await assignDossier(ctx, body.data) });
  } catch (error) {
    if (error instanceof HandoffConflict) return fail(error.message, 409);
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      ["P2034", "P2002"].includes(error.code)
    )
      return fail("交接记录已变化，请刷新后核对", 409);
    return fail("未能确认交接结果，请刷新记录", 500);
  }
}

export const POST = auditWecomWrite(handlePOST);
