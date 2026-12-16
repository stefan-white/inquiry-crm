import { getUserFromCookie } from "@/lib/auth";
import { success, unauthorized } from "@/lib/api-utils";
import {
  getTeamUserContext,
  serializeTeamUserContext,
} from "@/lib/team-permissions";

export async function GET() {
  const user = await getUserFromCookie();
  if (!user) {
    return unauthorized();
  }
  const context = await getTeamUserContext(user);
  if (!context) return unauthorized();

  return success(serializeTeamUserContext(context));
}
