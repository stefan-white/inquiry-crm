import { getAdminFromCookie } from "@/lib/auth";
import { success, unauthorized } from "@/lib/api-utils";

export async function GET() {
  const admin = await getAdminFromCookie();
  if (!admin) {
    return unauthorized();
  }
  return success(admin);
}
