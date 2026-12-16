import { prisma } from "@/lib/prisma";
import { errorCategory } from "@/lib/safe-log";
import { compare } from "bcryptjs";
import { createAdminToken, setAdminCookie } from "@/lib/auth";
import { success, fail } from "@/lib/api-utils";
import {
  checkLoginRateLimit,
  clearLoginFailures,
  recordLoginFailure,
} from "@/lib/login-rate-limit";
import { z } from "zod";

const LoginSchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
});

export async function POST(request: Request) {
  try {
    const blocked = checkLoginRateLimit("admin", request);
    if (blocked) {
      return blocked;
    }

    const body = await request.json();
    const parsed = LoginSchema.safeParse(body);
    if (!parsed.success) {
      return fail("请输入用户名和密码");
    }

    const { username, password } = parsed.data;

    const user = await prisma.user.findFirst({
      where: {
        deletedAt: null,
        username,
        role: "admin",
      },
    });
    if (!user) {
      return recordLoginFailure("admin", request) ?? fail("用户名或密码错误");
    }

    if (user.status === 0) {
      return fail("账号已被禁用");
    }

    const valid = await compare(password, user.passwordHash);
    if (!valid) {
      return recordLoginFailure("admin", request) ?? fail("用户名或密码错误");
    }

    clearLoginFailures("admin", request);

    await prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });

    const token = await createAdminToken({
      userId: user.id.toString(),
      sessionVersion: user.sessionVersion,
      username: user.username,
      role: "admin",
    });
    await setAdminCookie(token);

    return success({
      id: user.id.toString(),
      username: user.username,
      nickname: user.nickname,
    });
  } catch (error) {
    console.error("Admin login error:", errorCategory(error));
    return fail("登录失败，请稍后再试", 500);
  }
}
