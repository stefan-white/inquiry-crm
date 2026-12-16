"use client";

import type { MarketCount } from "@/lib/customers/markets";
import CustomerMarketMap from "../CustomerMarketMap";

export default function ProjectMarketMap({ buckets, summary, query, globe, wonOnly, allHref, wonHref, flatHref, globeHref }: {
  buckets: MarketCount[];
  summary: { known: number; total: number; customers: number };
  query: string;
  globe: boolean;
  wonOnly: boolean;
  allHref: string;
  wonHref: string;
  flatHref: string;
  globeHref: string;
}) {
  return <CustomerMarketMap markets={buckets} projectSummary={summary} initialGlobe={globe}
    projectFilters={{ wonOnly, allHref, wonHref, flatHref, globeHref }}
    href={(country, _won, currentGlobe) => {
      const params = new URLSearchParams(query);
      params.set("country", country);
      if (currentGlobe) params.set("map", "globe");
      if (wonOnly) params.set("deal", "won");
      return "/dashboard/customers/project-markets?" + params;
    }} />;
}
