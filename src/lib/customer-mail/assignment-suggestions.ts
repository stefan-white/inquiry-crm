import { z } from "zod";
import { marketCode } from "@/lib/customers/markets";
import { projectLocationFromOriginal } from "@/lib/customers/project-location-evidence";
import { emailAddress, forwarded } from "./identity";

const routes = z.record(z.string(), z.array(z.email()).min(1));
type Buyer = { id: bigint; owner: bigint; visibility: string };
type Seller = { id: bigint; email: string; name: string };
type Original = Parameters<typeof projectLocationFromOriginal>[0] & { subject: string; isReply: number | boolean | null };

export function configuredProjectMarkets(value: string | undefined) {
  const markets = new Map<string, Set<string>>();
  if (!value) return markets;
  try {
    const parsed = routes.safeParse(JSON.parse(value));
    if (!parsed.success) return markets;
    for (const [country, addresses] of Object.entries(parsed.data)) {
      const code = marketCode(country);
      if (!code || markets.has(code)) return new Map<string, Set<string>>();
      markets.set(code, new Set(addresses.map(emailAddress)));
    }
  } catch {
    return new Map<string, Set<string>>();
  }
  return markets;
}

export function suggestFirstContact(
  buyers: Buyer[], sellers: Seller[], territories: ReturnType<typeof configuredProjectMarkets>, original: Original | null,
) {
  if (buyers.length) {
    if (buyers.length !== 1 || buyers[0].visibility !== "private") return { state: "buyer_review" } as const;
    const owner = sellers.find(seller => seller.id === buyers[0].owner);
    return owner ? { state: "owner", name: owner.name } as const : { state: "owner_review" } as const;
  }
  if (!original || (original.isReply !== 0 && original.isReply !== false) ||
      /^(?:re|aw|sv|答复|回复)\s*[:：]/i.test(original.subject.trim()) || forwarded.test(original.subject.trim())) return null;
  const location = projectLocationFromOriginal(original);
  if (location.state === "review") return { state: "location_review" } as const;
  if (location.state === "unknown") return null;
  const country = marketCode(location.country);
  const eligible = country ? territories.get(country) : undefined;
  const names = eligible ? sellers.filter(seller => eligible.has(emailAddress(seller.email))).map(seller => seller.name) : [];
  return { state: "territory", country: location.country, attachment: location.attachment, names } as const;
}
