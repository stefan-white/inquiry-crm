import { Prisma } from "@/generated/prisma/client";
import type { UserPayload } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export const TEAM_ROLE_OPTIONS = ["owner", "admin", "sales"] as const;

export type TeamRole = (typeof TEAM_ROLE_OPTIONS)[number];

export type TeamUserContext = {
  userId: bigint;
  username: string;
  email: string;
  authRole: string;
  teamRole: TeamRole;
  departmentId: bigint | null;
  managerId: bigint | null;
  isCompanyManager: boolean;
};

export type TeamOptionUser = {
  id: bigint;
  username: string;
  nickname: string | null;
  email: string;
  teamRole: string;
  departmentId: bigint | null;
  managerId: bigint | null;
};

export function normalizeTeamRole(role?: string | null): TeamRole {
  return TEAM_ROLE_OPTIONS.includes(role as TeamRole)
    ? (role as TeamRole)
    : "sales";
}

export function canManageCompany(ctx: Pick<TeamUserContext, "teamRole">) {
  return ctx.teamRole === "owner" || ctx.teamRole === "admin";
}

export async function getTeamUserContext(
  user: UserPayload, db: Pick<Prisma.TransactionClient, "user"> = prisma
): Promise<TeamUserContext | null> {
  const dbUser = await db.user.findFirst({
    where: {
      id: BigInt(user.userId),
      deletedAt: null,
      status: 1,
    },
    select: {
      id: true,
      username: true,
      email: true,
      role: true,
      teamRole: true,
      departmentId: true,
      managerId: true,
    },
  });

  if (!dbUser) return null;

  const teamRole = normalizeTeamRole(dbUser.teamRole);
  return {
    userId: dbUser.id,
    username: dbUser.username,
    email: dbUser.email,
    authRole: dbUser.role,
    teamRole,
    departmentId: dbUser.departmentId,
    managerId: dbUser.managerId,
    isCompanyManager: canManageCompany({ teamRole }),
  };
}

export function serializeTeamUserContext(ctx: TeamUserContext) {
  return {
    userId: ctx.userId.toString(),
    username: ctx.username,
    email: ctx.email,
    role: ctx.authRole,
    teamRole: ctx.teamRole,
    departmentId: ctx.departmentId?.toString() ?? null,
    managerId: ctx.managerId?.toString() ?? null,
    isCompanyManager: ctx.isCompanyManager,
  };
}

export function mergeCustomerWhere(
  ...wheres: Array<Prisma.CustomerWhereInput | undefined>
): Prisma.CustomerWhereInput {
  const filtered = wheres.filter(
    (where): where is Prisma.CustomerWhereInput =>
      !!where && Object.keys(where).length > 0
  );
  if (filtered.length === 0) return {};
  if (filtered.length === 1) return filtered[0];
  return { AND: filtered };
}

export function ownedCustomerWhere(userId: bigint): Prisma.CustomerWhereInput {
  return { deletedAt: null, publicSeaStatus: "private", OR: [{ ownerId: userId }, { ownerId: null, userId }] };
}

export async function getCustomerAccessWhere(
  ctx: TeamUserContext, db: Prisma.TransactionClient = prisma
): Promise<Prisma.CustomerWhereInput> {
  if (ctx.isCompanyManager) {
    return { deletedAt: null };
  }

  const collaborations = await db.customerCollaborator.findMany({
    where: { userId: ctx.userId, deletedAt: null },
    select: {customerId:true},
  });
  const owned = ownedCustomerWhere(ctx.userId);
  if (!collaborations.length) return owned;
  return { ...owned, OR: [...(owned.OR ?? []), { id: { in: collaborations.map(c => c.customerId) } }] };
}

export async function getDepartmentTreeIds(rootId: bigint) {
  const departments = await prisma.department.findMany({
    where: { deletedAt: null, status: 1 },
    select: { id: true, parentId: true },
  });

  const ids = new Set<string>([rootId.toString()]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const department of departments) {
      const parentKey = department.parentId?.toString();
      const idKey = department.id.toString();
      if (parentKey && ids.has(parentKey) && !ids.has(idKey)) {
        ids.add(idKey);
        changed = true;
      }
    }
  }

  return [...ids].map((id) => BigInt(id));
}

export async function getDepartmentUserIds(departmentId: bigint) {
  const departmentIds = await getDepartmentTreeIds(departmentId);
  const users = await prisma.user.findMany({
    where: {
      role: "user",
      status: 1,
      deletedAt: null,
      departmentId: { in: departmentIds },
    },
    select: { id: true },
  });

  return users.map((user) => user.id);
}

export async function getTeamOptionUsers(
  ctx: TeamUserContext
): Promise<TeamOptionUser[]> {
  return prisma.user.findMany({
    where: ctx.isCompanyManager
      ? { role: "user", status: 1, deletedAt: null }
      : { id: ctx.userId, status: 1, deletedAt: null },
    select: {
      id: true,
      username: true,
      nickname: true,
      email: true,
      teamRole: true,
      departmentId: true,
      managerId: true,
    },
    orderBy: [{ teamRole: "asc" }, { id: "asc" }],
  });
}

export function getOwnedLeadWhere(ctx: TeamUserContext): Prisma.LeadWhereInput {
  if (ctx.isCompanyManager) {
    return { deletedAt: null };
  }

  return {
    deletedAt: null,
    OR: [{ receiverId: ctx.userId }, { userId: ctx.userId }],
  };
}

export function parseOptionalBigInt(value: unknown) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isInteger(value)) return BigInt(value);
  if (typeof value === "string" && /^\d+$/.test(value)) return BigInt(value);
  return null;
}
