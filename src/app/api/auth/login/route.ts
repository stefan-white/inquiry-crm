import { prisma } from "@/lib/prisma";
import { errorCategory } from "@/lib/safe-log";
import { compare } from "bcryptjs";
import { createUserToken, setUserCookie } from "@/lib/auth";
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
    const blocked = checkLoginRateLimit("user", request);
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
        OR: [{ username }, { email: username }],
      },
    });
    if (!user) {
      return recordLoginFailure("user", request) ?? fail("用户名或密码错误");
    }

    if (user.status === 0) {
      return fail("账号已被禁用，请联系管理员");
    }

    if (user.role !== "user") {
      return fail("请使用用户账号登录");
    }

    const valid = await compare(password, user.passwordHash);
    if (!valid) {
      return recordLoginFailure("user", request) ?? fail("用户名或密码错误");
    }

    clearLoginFailures("user", request);

    await prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });

    const token = await createUserToken({
      userId: user.id.toString(),
      sessionVersion: user.sessionVersion,
      username: user.username,
      email: user.email,
      role: user.role,
      teamRole: user.teamRole,
      departmentId: user.departmentId?.toString() ?? null,
      managerId: user.managerId?.toString() ?? null,
    });
    await setUserCookie(token);

    return success({
      id: user.id.toString(),
      username: user.username,
      email: user.email,
      nickname: user.nickname,
      avatarUrl: user.avatarUrl,
      role: user.role,
      teamRole: user.teamRole,
      departmentId: user.departmentId?.toString() ?? null,
      managerId: user.managerId?.toString() ?? null,
    });
  } catch (error) {
    console.error("Login error:", errorCategory(error));
    return fail("登录失败，请稍后再试", 500);
  }
}
