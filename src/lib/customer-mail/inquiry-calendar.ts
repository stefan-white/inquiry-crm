import type { InquiryChannel } from "./inquiry-channel";

const dayMs = 86_400_000;
export const inquiryCalendarModes = { new: "新增询盘", communication: "沟通动态", due: "到期事项" } as const;
export type InquiryCalendarMode = keyof typeof inquiryCalendarModes;

export const shanghaiDay = (value: Date) => new Date(+value + 8 * 3_600_000).toISOString().slice(0, 10);
const midnight = (day: string) => new Date(day + "T00:00:00+08:00");
const shiftDay = (day: string, days: number) => shanghaiDay(new Date(+midnight(day) + days * dayMs));

export function dailyWindow(date?: string, now = new Date(), requestedYear?: string, upcoming = false) {
  const today = shanghaiDay(now);
  const latest = upcoming ? shiftDay(today, 365) : today;
  const recentStart = shiftDay(today, -364);
  const validDate =
    date &&
    /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    date >= "2000-01-01" &&
    date <= latest &&
    Number.isFinite(+midnight(date)) &&
    shanghaiDay(midnight(date)) === date
      ? date
      : null;
  const validYear =
    requestedYear &&
    /^\d{4}$/.test(requestedYear) &&
    requestedYear >= "2000" &&
    requestedYear <= latest.slice(0, 4);
  const year = validYear
    ? requestedYear
    : validDate && (validDate < recentStart || validDate > today)
      ? validDate.slice(0, 4)
      : null;
  const first = year ? year + "-01-01" : recentStart;
  const yearEnd = year ? year + "-12-31" : today;
  const last = yearEnd < latest ? yearEnd : latest;
  const selected = validDate && validDate >= first && validDate <= last ? validDate : null;
  const start = midnight(first);
  const end = midnight(shiftDay(last, 1));
  const days = Array.from({ length: (+end - +start) / dayMs }, (_, i) => shiftDay(first, i));
  const defaultDay = first > today ? first : last > today ? today : last;
  return { today, latest, year, start, end, days, selected: selected ?? defaultDay, pickLatest: !selected && last < today };
}

export function inquiryDateHref(day: string, today: string, year: string | null, page = 1, channel: InquiryChannel = "direct", sales = false,
  mode: InquiryCalendarMode = "new") {
  const params = new URLSearchParams();
  if (sales) params.set("view", "inquiries");
  if (day !== today) params.set("date", day);
  if (year) params.set("year", year);
  if (page > 1) params.set("page", String(page));
  if (channel === "platform") params.set("channel", channel);
  if (mode !== "new") params.set("mode", mode);
  return "/dashboard" + (params.size ? "?" + params.toString() : "");
}
