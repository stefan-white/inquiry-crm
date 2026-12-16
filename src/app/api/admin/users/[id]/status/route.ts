import { NextRequest } from "next/server";
import { errorCategory } from "@/lib/safe-log";
import { prisma } from "@/lib/prisma";
import { success, fail, unauthorized, getAdminFromRequest } from "@/lib/api-utils";
import { z } from "zod";

const StatusSchema = z.object({
  status: z.number().int().min(0).max(1),
});

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const admin = await getAdminFromRequest(request);
  if (!admin) return unauthorized();

  const { id } = await params;
  const user = await prisma.user.findFirst({
    where: { id: BigInt(id), deletedAt: null },
  });
  if (!user) return fail("用户不存在", 404);

  try {
    const body = await request.json();
    const parsed = StatusSchema.safeParse(body);
    if (!parsed.success) {
      return fail("无效的状态值");
    }

    await prisma.user.update({
      where: { id: BigInt(id) },
      data: { status: parsed.data.status, ...(parsed.data.status === 0 ? { sessionVersion: { increment: 1 } } : {}) },
    });

    return success(null, parsed.data.status === 1 ? "已启用" : "已禁用");
  } catch (error) {
    console.error("Update user status error:", errorCategory(error));
    return fail("操作失败", 500);
  }
}
