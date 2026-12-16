import { NextRequest } from "next/server";
import { errorCategory } from "@/lib/safe-log";
import { Prisma } from "@/generated/prisma/client";
import { hash } from "bcryptjs";
import { z } from "zod";
import { fail, getAdminFromRequest, getPagination, success, unauthorized } from "@/lib/api-utils";
import { prisma } from "@/lib/prisma";
import { normalizeTeamRole, parseOptionalBigInt } from "@/lib/team-permissions";

const CreateUserSchema = z.object({
  username: z.string().min(3).max(64),
  email: z.string().email().max(128),
  nickname: z.string().max(64).optional(),
  phone: z.string().max(32).optional(),
  teamRole: z.enum(["owner", "admin", "sales"]).default("sales"),
  departmentId: z.string().optional().nullable(),
  managerId: z.string().optional().nullable(),
  initialPassword: z.string().min(6).max(64),
});

export async function GET(request: NextRequest) {
  const admin = await getAdminFromRequest(request);
  if (!admin) return unauthorized();
  const { page, pageSize, skip } = getPagination(request);
  const keyword = request.nextUrl.searchParams.get("keyword") || "";
  const where: Prisma.UserWhereInput = { deletedAt: null, role: "user" };
  if (keyword) {
    where.OR = [
      { username: { contains: keyword } },
      { email: { contains: keyword } },
      { nickname: { contains: keyword } },
    ];
  }
  const [users, total] = await Promise.all([
    prisma.user.findMany({
      where,
      skip,
      take: pageSize,
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        username: true,
        email: true,
        nickname: true,
        phone: true,
        status: true,
        role: true,
        teamRole: true,
        departmentId: true,
        managerId: true,
        lastLoginAt: true,
        createdAt: true,
      },
    }),
    prisma.user.count({ where }),
  ]);
  const departmentIds = [...new Set(users.flatMap((user) => user.departmentId ? [user.departmentId.toString()] : []))].map(BigInt);
  const managerIds = [...new Set(users.flatMap((user) => user.managerId ? [user.managerId.toString()] : []))].map(BigInt);
  const [departments, managers] = await Promise.all([
    departmentIds.length
      ? prisma.department.findMany({ where: { id: { in: departmentIds }, deletedAt: null }, select: { id: true, name: true } })
      : [],
    managerIds.length
      ? prisma.user.findMany({ where: { id: { in: managerIds }, deletedAt: null }, select: { id: true, username: true, nickname: true } })
      : [],
  ]);
  const departmentById = new Map(departments.map((item) => [item.id.toString(), item.name]));
  const managerById = new Map(managers.map((item) => [item.id.toString(), item.nickname || item.username]));
  return success({
    list: users.map((user) => ({
      ...user,
      id: user.id.toString(),
      teamRole: normalizeTeamRole(user.teamRole),
      departmentId: user.departmentId?.toString() ?? null,
      departmentName: user.departmentId ? departmentById.get(user.departmentId.toString()) || null : null,
      managerId: user.managerId?.toString() ?? null,
      managerName: user.managerId ? managerById.get(user.managerId.toString()) || null : null,
    })),
    total,
    page,
    pageSize,
  });
}

export async function POST(request: NextRequest) {
  const admin = await getAdminFromRequest(request);
  if (!admin) return unauthorized();
  try {
    const parsed = CreateUserSchema.safeParse(await request.json());
    if (!parsed.success) return fail(parsed.error.issues[0].message);
    const { username, email, nickname, phone, teamRole, departmentId, managerId, initialPassword } = parsed.data;
    const parsedDepartmentId = parseOptionalBigInt(departmentId);
    const parsedManagerId = parseOptionalBigInt(managerId);
    const existing = await prisma.user.findFirst({
      where: { deletedAt: null, OR: [{ username }, { email }] },
      select: { username: true },
    });
    if (existing) return fail(existing.username === username ? "用户名已存在" : "邮箱已被注册");
    if (parsedDepartmentId && !(await prisma.department.count({ where: { id: parsedDepartmentId, deletedAt: null, status: 1 } }))) {
      return fail("部门不存在或已停用");
    }
    if (parsedManagerId && !(await prisma.user.count({ where: { id: parsedManagerId, deletedAt: null, status: 1 } }))) {
      return fail("直属上级不存在或已停用");
    }
    const user = await prisma.user.create({
      data: {
        username,
        email,
        nickname: nickname || username,
        phone: phone || null,
        passwordHash: await hash(initialPassword, 12),
        role: "user",
        teamRole,
        departmentId: parsedDepartmentId,
        managerId: parsedManagerId,
        status: 1,
      },
    });
    return success({
      id: user.id.toString(),
      username: user.username,
      email: user.email,
      nickname: user.nickname,
      phone: user.phone,
      teamRole: user.teamRole,
      departmentId: user.departmentId?.toString() ?? null,
      managerId: user.managerId?.toString() ?? null,
    }, "用户创建成功");
  } catch (error) {
    console.error("Create admin user error:", errorCategory(error));
    return fail("创建用户失败", 500);
  }
}
