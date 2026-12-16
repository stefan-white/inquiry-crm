import type { NextRequest } from "next/server";
import { fail, forbidden, getTeamFromRequest, success, unauthorized } from "@/lib/api-utils";
import {
  assignSalesMatter, attachHistoricalContact, changeSalesMatter, matterAssignment, matterHistory,
  matterIntake, matterRequest, recordDirectMatter,
} from "@/lib/sales-matters";
import { authorizeWebsiteHumanOrigin } from "@/lib/website-lead-http";
import { auditWecomWrite } from "@/lib/wecom-operation";

export const POST = auditWecomWrite(async (request: NextRequest) => {
  try { authorizeWebsiteHumanOrigin(request); } catch { return forbidden(); }
  if (!request.headers.get("content-type")?.startsWith("application/json")) return fail("需要 JSON 请求", 415);
  const context = await getTeamFromRequest(request);
  if (!context) return unauthorized();
  const body: unknown = await request.json().catch(() => null);
  const intake = matterIntake.safeParse(body);
  const history = matterHistory.safeParse(body);
  const assignment = matterAssignment.safeParse(body);
  const created = intake.success ? await recordDirectMatter(context, intake.data)
    : history.success ? await attachHistoricalContact(context, history.data)
    : assignment.success ? await assignSalesMatter(context, assignment.data) : null;
  if (created) return "id" in created ? success({ id: created.id }, created.message) : fail(created.message, created.status);
  const input = matterRequest.safeParse(body);
  if (!input.success) return fail("请核对事项、时间及行动依据");
  const result = await changeSalesMatter(context, input.data);
  return result.status === 200 ? success(null, result.message) : fail(result.message, result.status);
});
