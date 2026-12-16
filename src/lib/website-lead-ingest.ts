import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { getRequiredEnv } from "@/lib/runtime-env";

export const WEBSITE_SITES = ["primary.example.invalid", "global.example.invalid", "staff.example.invalid", "factory.example.invalid", "equipment.example.invalid"] as const;
export const UTM_KEYS = ["source", "medium", "campaign", "content", "term"] as const;
const utmValue = z.string().trim().min(1).max(128).regex(/^[\p{L}\p{N} ._-]+$/u);
const legacyWebsiteLead = z.object({
  caseId: z.string().trim().max(128).optional(), company: z.string().trim().max(255).optional(),
  country: z.string().trim().max(64).optional(), email: z.string().trim().email().max(128).transform(v => v.toLowerCase()),
  leadId: z.string().uuid().transform(v => v.toLowerCase()), message: z.string().trim().min(10).max(10000),
  name: z.string().trim().min(2).max(128), pageUrl: z.string().trim().url().max(2048).optional(),
  phone: z.string().trim().max(64).optional(), productId: z.string().trim().max(128).optional(),
  source: z.string().trim().min(1).max(64), siteKey: z.enum(WEBSITE_SITES).optional(),
  utm: z.object({ source: utmValue.optional(), medium: utmValue.optional(), campaign: utmValue.optional(),
    content: utmValue.optional(), term: utmValue.optional() }).strict().optional(),
  whatsapp: z.string().trim().max(64).optional(),
}).strict();
// Only authenticated, versioned imports from the domestic site use its form rules.
const domesticInquiry = legacyWebsiteLead.extend({
  contract: z.literal("example-site/1"),
  siteKey: z.literal("primary.example.invalid"), source: z.literal("primary.example.invalid"),
  submittedAt: z.iso.datetime(), submitPath: z.string().max(500).regex(/^\/(?!\/)[^?#\\\s]*$/),
  name: z.string().trim().min(1).max(120), message: z.string().trim().min(1).max(5000),
  phone: z.string().regex(/^\+?\d{6,20}$/),
  email: z.string().trim().max(128).regex(/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/).optional(),
  business: z.string().max(40).optional(), requirementType: z.string().max(40).optional(),
});
export const WebsiteLeadSchema = z.union([legacyWebsiteLead, domesticInquiry]);
export type WebsiteLeadPayload = z.infer<typeof WebsiteLeadSchema>;
export class WebsiteLeadError extends Error {
  constructor(public code: string, public status = 409) { super(code); }
}
export function hasValidWebsiteLeadToken(authorization: string | null) {
  if (!authorization?.startsWith("Bearer ")) return false;
  const received = Buffer.from(authorization.slice(7));
  const expected = Buffer.from(getRequiredEnv("WEBSITE_LEAD_INGEST_TOKEN"));
  return received.length === expected.length && timingSafeEqual(received, expected);
}
export function getWebsiteLeadOwnerId() {
  const value = getRequiredEnv("WEBSITE_LEAD_OWNER_USER_ID");
  if (!/^[1-9]\d{0,19}$/.test(value) || BigInt(value) > BigInt("18446744073709551615")) throw new WebsiteLeadError("integration_owner_unavailable", 503);
  return BigInt(value);
}
export function websiteHash(value: unknown): string {
  function canonical(v: unknown): string {
    if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
    if (v && typeof v === "object") return `{${Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => `${JSON.stringify(k)}:${canonical(x)}`).join(",")}}`;
    return JSON.stringify(v);
  }
  return createHash("sha256").update(canonical(value)).digest("hex");
}
export function buildWebsiteLeadNo(leadId: string, ownerId?: bigint, siteKey?: string) {
  const identity = ownerId && siteKey ? `${ownerId}:${siteKey}:${leadId.toLowerCase()}` : leadId.toLowerCase();
  return `WEB${createHash("sha256").update(identity).digest("hex").slice(0, 29).toUpperCase()}`;
}
export function normalizeWebsiteSource(payload: Pick<WebsiteLeadPayload, "pageUrl" | "siteKey" | "source" | "utm">) {
  let url: URL | null = null;
  if (payload.pageUrl) {
    url = new URL(payload.pageUrl);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.port) throw new WebsiteLeadError("invalid_source_url", 400);
  }
  const domain = url?.hostname.toLowerCase().replace(/^www\./, "") ?? null;
  const siteKey = payload.siteKey || domain || payload.source.toLowerCase().replace(/^www\./, "");
  if (!WEBSITE_SITES.includes(siteKey as typeof WEBSITE_SITES[number]) || (domain && domain !== siteKey)) throw new WebsiteLeadError("source_site_mismatch", 400);
  const utm: Record<string, string> = {};
  for (const key of UTM_KEYS) {
    const values = url?.searchParams.getAll(`utm_${key}`) ?? [];
    if (values.length > 1) throw new WebsiteLeadError("ambiguous_utm", 400);
    const fromUrl = values[0]?.trim(), explicit = payload.utm?.[key];
    if (fromUrl && !utmValue.safeParse(fromUrl).success) throw new WebsiteLeadError("invalid_utm", 400);
    if (explicit && fromUrl && explicit !== fromUrl) throw new WebsiteLeadError("utm_conflict", 400);
    const value = explicit || fromUrl;
    if (value) utm[key] = value;
  }
  if (url) {
    url.hash = ""; url.search = ""; url.hostname = siteKey;
    for (const key of UTM_KEYS) if (utm[key]) url.searchParams.set(`utm_${key}`, utm[key]);
  }
  return { siteKey: siteKey as typeof WEBSITE_SITES[number], domain, pageUrl: url?.href ?? null, utm };
}
export function buildWebsiteLeadTitle(payload: WebsiteLeadPayload) {
  return Array.from(["官网询价", payload.company || payload.name, payload.productId || payload.caseId].filter(Boolean).join(" · ")).slice(0, 255).join("");
}
export function buildWebsiteLeadRemark(payload: WebsiteLeadPayload) {
  return [`官网线索ID：${payload.leadId}`, `来源：${payload.source}`, payload.pageUrl ? `来源页面：${payload.pageUrl}` : null,
    ...("contract" in payload ? [`提交页面：${payload.submitPath}`, payload.business, payload.requirementType] : []),
    payload.whatsapp ? `WhatsApp：${payload.whatsapp}` : null, `询价内容：${payload.message}`].filter(Boolean).join("\n");
}
export function extractWebsiteLeadId(remark: string | null) {
  const raw = remark?.match(/^官网线索ID：([^\r\n]+)$/mu)?.[1]?.trim();
  const parsed = z.string().uuid().safeParse(raw);
  return parsed.success ? parsed.data.toLowerCase() : null;
}
