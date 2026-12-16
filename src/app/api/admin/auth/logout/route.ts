import { clearAdminCookie } from "@/lib/auth";
import { success } from "@/lib/api-utils";

export async function POST() {
  await clearAdminCookie();
  return success(null, "已退出登录");
}
