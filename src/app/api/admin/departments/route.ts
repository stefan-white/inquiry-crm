import { NextRequest } from "next/server";
import { errorCategory } from "@/lib/safe-log";
import { z } from "zod";
import {
  fail,
  getAdminFromRequest,
  success,
  unauthorized,
} from "@/lib/api-utils";
import { parseOptionalBigInt } from "@/lib/team-permissions";
import { prisma } from "@/lib/prisma";

const DepartmentSchema = z.object({
  name: z.string().min(1).max(128),
  parentId: z.string().optional().nullable(),
  managerId: z.string().optional().nullable(),
  sortOrder: z.number().int().min(0).max(9999).optional(),
});

function serializeDepartment(
  department: Awaited<ReturnType<typeof prisma.department.findMany>>[number]
) {
  return {
    ...department,
    id: department.id.toString(),
    parentId: department.parentId?.toString() ?? null,
    managerId: department.managerId?.toString() ?? null,
  };
}

export async function GET(request: NextRequest) {
  const admin = await getAdminFromRequest(request);
  if (!admin) return unauthorized();

  const departments = await prisma.department.findMany({
    where: { deletedAt: null },
    orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
  });

  return success({
    list: departments.map(serializeDepartment),
  });
}

export async function POST(request: NextRequest) {
  const admin = await getAdminFromRequest(request);
  if (!admin) return unauthorized();

  try {
    const body = await request.json();
    const parsed = DepartmentSchema.safeParse(body);
    if (!parsed.success) return fail(parsed.error.issues[0].message);

    const parentId = parseOptionalBigInt(parsed.data.parentId);
    const managerId = parseOptionalBigInt(parsed.data.managerId);

    if (parentId) {
      const parent = await prisma.department.findFirst({
        where: { id: parentId, deletedAt: null },
        select: { id: true },
      });
      if (!parent) return fail("上级部门不存在");
    }

    if (managerId) {
      const manager = await prisma.user.findFirst({
        where: { id: managerId, deletedAt: null, status: 1 },
        select: { id: true },
      });
      if (!manager) return fail("负责人不存在或已停用");
    }

    const department = await prisma.department.create({
      data: {
        name: parsed.data.name,
        parentId,
        managerId,
        sortOrder: parsed.data.sortOrder ?? 0,
      },
    });

    return success(serializeDepartment(department), "部门创建成功");
  } catch (error) {
    console.error("Create department error:", errorCategory(error));
    return fail("创建部门失败", 500);
  }
}
