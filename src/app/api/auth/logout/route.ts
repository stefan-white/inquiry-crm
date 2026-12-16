import { clearUserCookie } from "@/lib/auth";
import { success } from "@/lib/api-utils";

export async function POST() {
  await clearUserCookie();
  return success(null, "已退出登录");
}
