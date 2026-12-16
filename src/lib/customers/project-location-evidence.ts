import { beforeIdentityQuote, originalParts } from "@/lib/customer-mail/identity";
import { attachmentPreviewLength, storedAttachmentDetails } from "@/lib/imap/attachment-details";
import { marketCode, marketName } from "./markets";

const countryField = /^[ \t]*(?:project (?:site )?country(?: or region)?|installation(?: site)? country(?: or region)?|项目落地(?:国家或地区|国家)|安装(?:地点)?(?:国家或地区|国家))[ \t]*[:：][ \t]*(.*)$/gim;
const assemblyLocationField = /(?:^|[。；;！!])[ \t]*(?:[組组][裝装](?:地[點点]|[國国]家)|assembly (?:site )?country)[ \t]*[:：][ \t]*([^。\r\n；;]*?)(?=[ \t]+[數数][ \t\r\n]*量[ \t]*[:：]|[。\r\n；;]|$)/gim;

function explicitMarketCode(value: string) {
  const country = value.trim();
  if (/^[a-z]{2}$/i.test(country) && country !== country.toUpperCase()) return null;
  return marketCode(country);
}

export function projectLocationFromOriginal(source: {
  text: string | null;
  html: string | null;
  attachments: unknown;
}) {
  const body = beforeIdentityQuote(originalParts(beforeIdentityQuote(source.text ?? ""), source.html ?? "").content);
  const documents = [{ text: body, attachment: null as number | null }];
  for (const [index, item] of storedAttachmentDetails(source.attachments).entries()) {
    if (item.mime === "text/plain" && item.status === "preview" && item.preview && item.preview.length < attachmentPreviewLength) {
      documents.push({ text: originalParts(beforeIdentityQuote(item.preview)).content, attachment: index + 1 });
    }
  }
  const claims = documents.flatMap(document => [
    ...Array.from(document.text.matchAll(countryField), match => explicitMarketCode(match[1])),
    ...Array.from(document.text.matchAll(assemblyLocationField), match => /[?？]/.test(match[1]) ? null : explicitMarketCode(match[1])),
  ].map(code => ({ code, attachment: document.attachment })));
  const first = claims[0];
  if (!first) return { state: "unknown" } as const;
  if (!first.code || claims.some(claim => claim.code !== first.code)) return { state: "review" } as const;
  return { state: "located", country: marketName(first.code), attachment: first.attachment } as const;
}

export type ProjectLocationClaim = Exclude<ReturnType<typeof projectLocationFromOriginal>, { state: "unknown" }>;

export function reconcileProjectLocationClaims(claims: ProjectLocationClaim[]): ProjectLocationClaim | undefined {
  const first = claims[0];
  if (!first || first.state === "review") return first;
  if (claims.some(claim => claim.state === "review" || claim.country !== first.country)) return { state: "review" };
  return first;
}
