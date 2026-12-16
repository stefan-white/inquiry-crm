import { z } from "zod";

export const ContactSchema = z.object({
  customerId: z.string().min(1),
  name: z.string().min(1).max(128),
  email: z.string().max(128).optional().nullable(),
  phone: z.string().max(64).optional().nullable(),
  whatsapp: z.string().max(64).optional().nullable(),
  position: z.string().max(128).optional().nullable(),
  department: z.string().max(128).optional().nullable(),
  decisionRole: z.string().max(64).optional().nullable(),
  workStatus: z.string().max(64).optional().nullable(),
  isPrimary: z.boolean().optional(),
});

export const UpdateContactSchema = ContactSchema.omit({ customerId: true }).partial({ name: true });
