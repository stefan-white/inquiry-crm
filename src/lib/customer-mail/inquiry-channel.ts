export type InquiryChannel = "direct" | "platform";

export const platformSources = {
  "platform:alibaba": "阿里巴巴国际站",
  "platform:made-in-china": "中国制造网",
} as const;

const platformLabels = new Set<string>(Object.values(platformSources));

export function isPlatformInquiry(item: { key: string; source: string }) {
  return item.key.startsWith("platform/") || platformLabels.has(item.source);
}

export function channelOf(item: { key: string; source: string }): InquiryChannel {
  return isPlatformInquiry(item) ? "platform" : "direct";
}

export function inquiryChannel(value: unknown): InquiryChannel {
  return value === "platform" ? "platform" : "direct";
}
