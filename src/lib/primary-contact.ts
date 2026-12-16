import type { CustomerContact, Prisma } from "@/generated/prisma/client";

type PrimaryContact = Pick<CustomerContact, "customerId" | "name" | "email" | "phone" | "whatsapp">;

export function primaryMirror({ name, email, phone, whatsapp }: PrimaryContact) {
  return { contactName: name, email, phone, whatsapp };
}

// Compare each mirrored field to its old source. An independently stored value is not ours to clear.
export async function clearPrimaryMirror(tx: Prisma.TransactionClient, contact: PrimaryContact) {
  const parent = await tx.customer.findUniqueOrThrow({where:{id:contact.customerId}});
  const fields = primaryMirror(contact);
  const clear: Partial<Record<keyof typeof fields,null>> = {};
  for (const key of Object.keys(fields) as (keyof typeof fields)[]) {
    if (fields[key] !== null && parent[key] === fields[key]) clear[key] = null;
  }
  if (Object.keys(clear).length) await tx.customer.update({where:{id:parent.id},data:clear});
}
