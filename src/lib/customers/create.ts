import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { createCustomerActivity } from "./timeline";

export const CreateSchema = z.object({
  customerName: z.string().min(1).max(128),
  companyName: z.string().max(255).optional(),
  contactName: z.string().max(128).optional(),
  email: z.string().max(128).optional(),
  phone: z.string().max(64).optional(),
  whatsapp: z.string().max(64).optional(),
  website: z.string().max(255).optional(),
  country: z.string().max(64).optional(),
  city: z.string().max(64).optional(),
  sourceChannel: z.string().max(32).optional(),
  customerSource: z.string().max(64).optional(),
  interestedProduct: z.string().max(255).optional(),
  status: z.string().max(32).optional(),
  followupStatus: z.string().max(32).optional().nullable(),
  nextAction: z.string().trim().max(255).optional().nullable(),
  level: z.string().max(16).optional(),
  category: z.string().max(64).optional(),
  remark: z.string().optional(),
  nextFollowupAt: z.string().optional(),
  ownerId: z.string().optional().nullable(),
  collaboratorIds: z.array(z.string().min(1)).max(20).optional(),
});

export async function createRegisteredCustomer(
  tx: Prisma.TransactionClient, data: z.infer<typeof CreateSchema>, ownerId: bigint,
  actorId: bigint, collaborators: { id: bigint }[] = [],
) {
  const saved = await tx.customer.create({
    data: {
      userId: ownerId,
      ownerId,
      customerName: data.customerName,
      companyName: data.companyName,
      contactName: data.contactName,
      email: data.email,
      phone: data.phone,
      whatsapp: data.whatsapp,
      website: data.website,
      country: data.country,
      city: data.city,
      sourceChannel: data.sourceChannel,
      customerSource: data.customerSource || data.sourceChannel,
      interestedProduct: data.interestedProduct,
      status: data.status || "新客户",
      followupStatus: data.followupStatus,
      nextAction: data.nextAction || null,
      level: data.level,
      category: data.category,
      remark: data.remark,
      nextFollowupAt: data.nextFollowupAt ? new Date(data.nextFollowupAt) : undefined,
      lastActivityAt: new Date(),
      activitySummary: "新建客户",
    },
  });
  if (data.contactName || data.email || data.phone || data.whatsapp) {
    await tx.customerContact.create({
      data: {
        userId: ownerId,
        customerId: saved.id,
        name: data.contactName || data.email || data.phone || "主联系人",
        email: data.email,
        phone: data.phone,
        whatsapp: data.whatsapp,
        isPrimary: 1,
      },
    });
  }
  if (collaborators.length) {
    await tx.customerCollaborator.createMany({
      data: collaborators.map((item) => ({ customerId: saved.id, userId: item.id, createdBy: actorId })),
      skipDuplicates: true,
    });
  }
  await createCustomerActivity(tx, {
    userId: actorId,
    customerId: saved.id,
    activityType: "customer",
    title: "新建客户",
  });
  return saved;
}
