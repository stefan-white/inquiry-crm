import { NextRequest } from "next/server";
import { z } from "zod";
import { fail, forbidden, getUserFromRequest, success, unauthorized } from "@/lib/api-utils";
import { getTeamUserContext } from "@/lib/team-permissions";
import { auditWecomWrite } from "@/lib/wecom-operation";
import { authorizeWebsiteHumanOrigin } from "@/lib/website-lead-http";
import { recordSalesDeparture } from "@/lib/customer-mail/sales-departures";

const input = z.object({ userId: z.string().regex(/^[1-9]\d{0,18}$/), day: z.iso.date() });

async function handlePOST(request: NextRequest) {
  try {
    authorizeWebsiteHumanOrigin(request);
  } catch {
    return forbidden();
  }
  const user = await getUserFromRequest(request);
  const context = user && await getTeamUserContext(user);
  if (!context) return unauthorized();
  if (!context.isCompanyManager) return forbidden();
  if (!request.headers.get("content-type")?.startsWith("application/json"))
    return fail("需要 JSON 请求", 415);
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail("请选择人员并填写有效日期");
  try {
    const result = await recordSalesDeparture(context, BigInt(parsed.data.userId), parsed.data.day);
    if (result === "saved") return success();
    if (result === "conflict") return fail("该人员已有其他生效日期的离职登记，请先核对", 409);
    if (result === "missing_user") return fail("未找到该业务员账号", 404);
    if (result === "forbidden") return forbidden();
    return fail("离职生效日期须为北京时间今天或之前");
  } catch {
    return fail("保存结果待核实，请刷新后重试", 500);
  }
}

export const POST = auditWecomWrite(handlePOST);
