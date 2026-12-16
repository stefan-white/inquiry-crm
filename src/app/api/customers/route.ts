import { auditWecomWrite } from "@/lib/wecom-operation";
import { errorCategory } from "@/lib/safe-log";
import { canAssignCustomer } from "@/lib/customer-mail/identity";
import { NextRequest } from "next/server";
import { Prisma } from "@/generated/prisma/client";
import {
  fail,
  getPagination,
  getTeamFromRequest,
  success,
  unauthorized,
} from "@/lib/api-utils";
import { createRegisteredCustomer, CreateSchema } from "@/lib/customers/create";
import { serializeContact, serializeCustomer } from "@/lib/customers/service";
import { prisma } from "@/lib/prisma";
import {
  getCustomerAccessWhere,
  getDepartmentUserIds,
  mergeCustomerWhere,
  parseOptionalBigInt,
  type TeamUserContext,
} from "@/lib/team-permissions";

type CustomerRecord = Awaited<ReturnType<typeof prisma.customer.findMany>>[number];

async function ownerScope(
  context: TeamUserContext,
  scope: string,
  ownerIdValue: string | null,
  departmentIdValue: string | null
): Promise<Prisma.CustomerWhereInput | undefined> {
  if (!context.isCompanyManager) return undefined;
  if (scope === "mine") return { OR: [{ ownerId: context.userId }, { ownerId: null, userId: context.userId }] };
  const ownerId = parseOptionalBigInt(ownerIdValue);
  if (ownerId) return { OR: [{ ownerId }, { ownerId: null, userId: ownerId }] };
  const departmentId = parseOptionalBigInt(departmentIdValue);
  if (!departmentId) return undefined;
  const userIds = await getDepartmentUserIds(departmentId);
  return { OR: [{ ownerId: { in: userIds } }, { ownerId: null, userId: { in: userIds } }] };
}

async function serializeCustomers(list: CustomerRecord[]) {
  if (!list.length) return [];
  const customerIds = list.map((item) => item.id);
  const ownerIds = [...new Set(list.map((item) => (item.ownerId || item.userId).toString()))].map(BigInt);
  const [contacts, owners, collaboratorLinks] = await Promise.all([
    prisma.customerContact.findMany({
      where: { customerId: { in: customerIds }, isPrimary: 1, deletedAt: null },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    }),
    prisma.user.findMany({
      where: { id: { in: ownerIds }, deletedAt: null },
      select: { id: true, username: true, nickname: true, departmentId: true },
    }),
    prisma.customerCollaborator.findMany({
      where: { customerId: { in: customerIds }, deletedAt: null },
      select: { customerId: true, userId: true },
    }),
  ]);
  const collaboratorUserIds = [...new Set(collaboratorLinks.map((item) => item.userId.toString()))].map(BigInt);
  const collaboratorUsers = collaboratorUserIds.length
    ? await prisma.user.findMany({
        where: { id: { in: collaboratorUserIds }, deletedAt: null },
        select: { id: true, username: true, nickname: true, departmentId: true },
      })
    : [];
  const contactByCustomer = new Map<string, (typeof contacts)[number]>();
  for (const contact of contacts) if (!contactByCustomer.has(contact.customerId.toString())) contactByCustomer.set(contact.customerId.toString(), contact);
  const ownerById = new Map(owners.map((item) => [item.id.toString(), item]));
  const collaboratorById = new Map(collaboratorUsers.map((item) => [item.id.toString(), item]));
  return list.map((customer) => ({
    ...serializeCustomer(customer),
    primaryContact: contactByCustomer.has(customer.id.toString())
      ? serializeContact(contactByCustomer.get(customer.id.toString())!)
      : null,
    owner: (() => {
      const owner = ownerById.get((customer.ownerId || customer.userId).toString());
      return owner ? { ...owner, id: owner.id.toString(), departmentId: owner.departmentId?.toString() ?? null } : null;
    })(),
    collaborators: collaboratorLinks
      .filter((link) => link.customerId === customer.id)
      .flatMap((link) => {
        const item = collaboratorById.get(link.userId.toString());
        return item ? [{ ...item, id: item.id.toString(), departmentId: item.departmentId?.toString() ?? null }] : [];
      }),
  }));
}

export async function GET(request: NextRequest) {
  const context = await getTeamFromRequest(request);
  if (!context) return unauthorized();
  const params = request.nextUrl.searchParams;
  const { page, pageSize, skip } = getPagination(request);
  const keyword = (params.get("keyword") || "").trim().slice(0, 100);
  const status = (params.get("status") || "").trim();
  const base = mergeCustomerWhere(
    await getCustomerAccessWhere(context),
    await ownerScope(context, params.get("scope") || "", params.get("ownerId"), params.get("departmentId"))
  );
  const filter: Prisma.CustomerWhereInput = {
    ...(status ? { status } : {}),
    ...(keyword
      ? { OR: [
          { customerName: { contains: keyword } },
          { companyName: { contains: keyword } },
          { contactName: { contains: keyword } },
          { email: { contains: keyword } },
          { phone: { contains: keyword } },
        ] }
      : {}),
  };
  const where = mergeCustomerWhere(base, filter);
  const [list, total] = await Promise.all([
    prisma.customer.findMany({ where, skip, take: pageSize, orderBy: [{ lastActivityAt: "desc" }, { id: "desc" }] }),
    prisma.customer.count({ where }),
  ]);
  return success({ list: await serializeCustomers(list), total, page, pageSize });
}

async function handlePOST(request: NextRequest) {
  const context = await getTeamFromRequest(request);
  if (!context) return unauthorized();
  try {
    const parsed = CreateSchema.safeParse(await request.json());
    if (!parsed.success) return fail(parsed.error.issues[0].message);
    const data = parsed.data;
    const requestedOwnerId = parseOptionalBigInt(data.ownerId);
    const ownerId = context.isCompanyManager && requestedOwnerId ? requestedOwnerId : context.userId;
    const owner = await prisma.user.findFirst({
      where: { id: ownerId, role: "user", status: 1, deletedAt: null },
      select: { id: true, email: true },
    });
    if (!owner || !canAssignCustomer(owner.email)) return fail("该账号不可接收新分配", 400);
    const collaboratorIds = context.isCompanyManager
      ? [...new Set((data.collaboratorIds || [])
          .map(parseOptionalBigInt)
          .filter((value): value is bigint => value !== null && value !== ownerId)
          .map(String))].map(BigInt)
      : [];
    const collaborators = collaboratorIds.length
      ? await prisma.user.findMany({
          where: { id: { in: collaboratorIds }, role: "user", status: 1, deletedAt: null },
          select: { id: true },
        })
      : [];
    if (collaborators.length !== collaboratorIds.length) return fail("包含无效协作人", 400);

    const customer = await prisma.$transaction(tx =>
      createRegisteredCustomer(tx, data, ownerId, context.userId, collaborators),
    );
    return success({ id: customer.id.toString(), customerName: customer.customerName });
  } catch (error) {
    console.error("Create customer error:", errorCategory(error));
    return fail("创建客户失败", 500);
  }
}

export const POST = auditWecomWrite(handlePOST);
