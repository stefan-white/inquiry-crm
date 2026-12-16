import { canAssignCustomer } from "@/lib/customer-mail/identity";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { getTeamFromRequest, success, unauthorized } from "@/lib/api-utils";
import {
  getTeamOptionUsers,
} from "@/lib/team-permissions";

function serializeBigInt(value: bigint | null | undefined) {
  return value?.toString() ?? null;
}

export async function GET(request: NextRequest) {
  const ctx = await getTeamFromRequest(request);
  if (!ctx) return unauthorized();

  const [users, departments] = await Promise.all([
    getTeamOptionUsers(ctx),
    prisma.department.findMany({
      where: ctx.isCompanyManager
        ? { status: 1, deletedAt: null }
        : {
            id: ctx.departmentId ?? BigInt(0),
            status: 1,
            deletedAt: null,
          },
      select: {
        id: true,
        name: true,
        parentId: true,
        managerId: true,
      },
      orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
    }),
  ]);

  return success({
    currentUser: {
      userId: ctx.userId.toString(),
      username: ctx.username,
      teamRole: ctx.teamRole,
      departmentId: serializeBigInt(ctx.departmentId),
      managerId: serializeBigInt(ctx.managerId),
      isCompanyManager: ctx.isCompanyManager,
    },
    users: users.map((item) => ({
      id: item.id.toString(),
      username: item.username,
      nickname: item.nickname,
      email: item.email,
      canOwn: canAssignCustomer(item.email),
      teamRole: item.teamRole,
      departmentId: serializeBigInt(item.departmentId),
      managerId: serializeBigInt(item.managerId),
    })),
    departments: departments.map((item) => ({
      id: item.id.toString(),
      name: item.name,
      parentId: serializeBigInt(item.parentId),
      managerId: serializeBigInt(item.managerId),
    })),
  });
}
