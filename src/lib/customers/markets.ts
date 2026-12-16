import { regions } from "./market-regions";

type RegionCode = keyof typeof regions;
const names = new Intl.DisplayNames(["zh-CN"], { type: "region" });
const english = new Intl.DisplayNames(["en"], { type: "region" });
const codes = Object.keys(regions) as RegionCode[];
const nameKey = (value: string) => value.normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const lookup = new Map<string, RegionCode>();
for (const code of codes) {
  for (const label of [code, String(regions[code][0]), names.of(code), english.of(code)]) {
    if (label && label !== "-99") lookup.set(nameKey(label), code);
  }
}
const aliases: Record<string, RegionCode> = {
  "United State": "US", "United States of America": "US", UK: "GB", UAE: "AE", Turkey: "TR",
  "Republic of Korea": "KR", "Russian Federation": "RU", "Czech Republic": "CZ",
  "PR China": "CN", "People's Republic of China": "CN", 中国大陆: "CN", 香港: "HK", 澳门: "MO",
  印尼: "ID", 印度尼西亞: "ID",
};
for (const [label, code] of Object.entries(aliases)) lookup.set(nameKey(label), code);

export function marketCode(value: unknown) {
  return typeof value === "string" ? lookup.get(nameKey(value)) ?? null : null;
}

export function marketName(code: string) {
  return code === "unknown" ? "国家待补充" : names.of(code) || code;
}

export function marketPoint(code: string) {
  const region = regions[code as RegionCode];
  return region ? { x: Number(region[1]), y: Number(region[2]) } : null;
}

export type MarketCount = { code: string; label: string; count: number; won: number; customers?: number };
