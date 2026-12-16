export const salesMailViews = {
  all: "全部往来",
  received: "本人收件",
  sent: "本人发件",
  forwarded: "运营转发",
  managed: "托管往来",
} as const;

export type SalesMailView = keyof typeof salesMailViews;

export function salesMailHref(view: SalesMailView = "all", year: string | null = null, date?: string, page = 1) {
  const params = new URLSearchParams({ view: "mail" });
  if (view !== "all") params.set("kind", view);
  if (year) params.set("year", year);
  if (date) params.set("date", date);
  if (page > 1) params.set("page", String(page));
  return "/dashboard?" + params.toString();
}
