import { z } from "zod";
const id = z.string().regex(/^[1-9]\d{0,19}$/).refine(v => BigInt(v) <= BigInt("18446744073709551615"));
const identityName = z.string().trim().min(2).max(128).refine(v => !/^(voice\s*visitor|visitor|unknown|未提供|待补资料|主联系人)$/i.test(v));
export const WebsiteCustomerInput = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("create"), operationKey: z.string().regex(/^[A-Za-z0-9:_-]{8,160}$/),
    expectedReviewerId: id, expectedVersion: z.number().int().min(1).max(2147483646),
    companyName: identityName, contactName: identityName,
    email: z.union([z.email().max(128), z.literal("")]), phone: z.string().trim().max(64)
      .refine(v => !v || (/^[+\d][\d+\s().#xX-]*$/.test(v) && (v.match(/\d/g) || []).length >= 6)),
    identityEvidence: z.string().trim().min(3).max(1000), confirmIdentity: z.literal(true),
  }).strict().refine(v => !!(v.email || v.phone), { message: "A contact channel is required" }),
  z.object({ mode: z.literal("link"), operationKey: z.string().regex(/^[A-Za-z0-9:_-]{8,160}$/),
    expectedReviewerId: id, expectedVersion: z.number().int().min(1).max(2147483646),
    customerId: id, identityEvidence: z.string().trim().min(3).max(1000), confirmIdentity: z.literal(true),
  }).strict(),
]);
export type WebsiteCustomerData = z.infer<typeof WebsiteCustomerInput>;
// Shared, deterministic comparison for browser receipt recovery and server hashing.
export function canonicalCustomerInput(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalCustomerInput).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${canonicalCustomerInput(v)}`).join(",")}}`;
  return JSON.stringify(value);
}
