"use client";

import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { CalendarOutlined } from "@ant-design/icons";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { inquiryCalendarModes, inquiryDateHref, type InquiryCalendarMode } from "@/lib/customer-mail/inquiry-calendar";
import type { InquiryChannel } from "@/lib/customer-mail/inquiry-channel";
import { salesMailHref, type SalesMailView } from "@/lib/customer-mail/sales-mail-period";
import s from "./calendar.module.css";

type Day = { day: string; count: number };
type Props = { days: Day[]; selected: string; today: string; year: string | null; years: string[] } &
  ({ mailView: SalesMailView; sales?: never; channel?: never; workbench?: never } |
   { mailView?: never; sales: boolean; channel: InquiryChannel; workbench?: boolean }) & { mode?: InquiryCalendarMode };
const level = (count: number) => (count <= 2 ? count : count <= 4 ? 3 : 4);
const shortDate = (date: string) => date.replaceAll("-", "/");

function showColumn(view: HTMLElement, cell: HTMLElement) {
  if (view.scrollWidth <= view.clientWidth) return;
  const box = view.getBoundingClientRect(),
    tile = cell.getBoundingClientRect();
  if (tile.left < box.left + 3 || tile.right > box.right - 3)
    view.scrollLeft += (tile.left + tile.right - box.left - box.right) / 2;
}

export default function InquiryCalendar({ days, selected, today, year, years, channel, sales, workbench = false, mailView, mode = "new" }: Props) {
  const router = useRouter();
  const scroll = useRef<HTMLDivElement>(null);

  const [canScroll, setCanScroll] = useState(false);
  const [hoverDay, setHoverDay] = useState<string | null>(null);
  const [focusDay, setFocusDay] = useState<string | null>(null);
  const first = days[0].day,
    last = days[days.length - 1].day;
  const offset = new Date(first + "T00:00:00Z").getUTCDay();
  const weeks = Math.ceil((days.length + offset) / 7);
  const total = days.reduce((sum, d) => sum + d.count, 0);
  const title = mailView ? "邮件往来日历" : mode === "new" ? "询盘日历" : `${inquiryCalendarModes[mode]}日历`;
  const unit = mailView ? "封" : mode === "due" ? "项" : "条";
  const item = mailView ? "邮件" : mode === "new" ? "询盘" : inquiryCalendarModes[mode];
  const yearLabel = mailView ? "选择邮件年份" : "选择询盘年份";
  const ranges = [`0 ${unit}`, `1 ${unit}`, `2 ${unit}`, `3 至 4 ${unit}`, `5 ${unit}及以上`];
  const dayLabel = ({ day, count }: Day) => `${day}，${count} ${unit}${item}`;
  const preview = days.find((d) => d.day === (hoverDay || focusDay)) ?? days.find((d) => d.day === selected)!;
  const tabbable = focusDay && focusDay >= first && focusDay <= last ? focusDay : selected;
  const marks: { column: number; month: string }[] = [];
  days.forEach(({ day }, i) => {
    if (i && !day.endsWith("-01")) return;
    if (days.length>60 && i>0 && days.length-i<13) return;
    const column = Math.floor((i + offset) / 7) + 1;
    if (marks.length && column - marks[marks.length - 1].column < 3) marks.pop();
    marks.push({ column, month: Number(day.slice(5, 7)) + "月" });
  });

  function periodHref(period: string | null, selectedChannel: InquiryChannel) {
    if (mailView) return salesMailHref(mailView, period);
    if (workbench) return period ? "/dashboard?view=workbench&year=" + period : "/dashboard";
    return inquiryDateHref(today, today, period, 1, selectedChannel, sales, mode);
  }

  useEffect(() => {
    const view = scroll.current;
    if (!view) return;
    const reveal = () => {
      const tile = view.querySelector<HTMLElement>('[aria-current="date"]');
      if (tile) showColumn(view, tile);
    };
    reveal();
    const observer = new ResizeObserver(() => {
      setCanScroll(view.scrollWidth > view.clientWidth + 1);
      reveal();
    });
    observer.observe(view);
    return () => observer.disconnect();
  }, [selected, first, last, year]);

  function moveFocus(event: KeyboardEvent<HTMLElement>) {
    const current = event.target;
    if (!(current instanceof HTMLAnchorElement) || event.altKey || event.metaKey || event.ctrlKey) return;
    const index = Number(current.dataset.index);
    const step: Record<string, number> = {
      ArrowLeft: -7,
      ArrowRight: 7,
      ArrowUp: -1,
      ArrowDown: 1,
      Home: -index,
      End: days.length - 1 - index,
    };
    if (!Object.hasOwn(step, event.key)) return;
    event.preventDefault();
    const next = Math.max(0, Math.min(days.length - 1, index + step[event.key]));
    const link = event.currentTarget.querySelector<HTMLAnchorElement>('[data-index="' + next + '"]');
    if (link && scroll.current) {
      link.focus({ preventScroll: true });
      showColumn(scroll.current, link);
    }
  }

  return (
    <section className={workbench || mailView ? `${s.calendar} ${s.workbench}` : s.calendar} aria-label={title}>
      <header className={s.header}>
        <div className={s.heading}>
          <h2><CalendarOutlined aria-hidden/> {title}</h2>
          <p>
            {workbench && "直接询盘 · "}
            {year ? year + " 年" : "近一年"}共 <strong>{total.toLocaleString("zh-CN")}</strong> {unit}{item}
          </p>
          {sales && mode === "new" && <p>包含已指派给你的首联询盘，按原始收件日期统计。</p>}
        </div>
        <div className={s.range}>
          <span className={s.period}>
            {shortDate(first)} – {shortDate(last)}
          </span>
          {canScroll && <span className={s.swipe}>左右滑动查看月份</span>}
        </div>
        <select
          className={s.yearPicker}
          aria-label={yearLabel}
          value={year ?? ""}
          onChange={(e) =>
            router.push(periodHref(e.target.value || null, channel ?? "direct"), {
              scroll: false,
            })
          }
        >
          <option value="">近一年</option>
          {years.map((y) => (
            <option key={y} value={y}>
              {y} 年
            </option>
          ))}
        </select>
      </header>
      <div className={s.layout}>
        <div className={s.panel}>
          <div className={s.chart} style={{ "--weeks": weeks } as CSSProperties}>
            <div className={s.weekdays} aria-hidden="true">
              <span>周一</span>
              <span>周三</span>
              <span>周五</span>
            </div>
            <div ref={scroll} className={s.scroll}>
              <div className={s.months} aria-hidden="true">
                {marks.map(({ column, month }) => (
                  <span key={column} style={{ gridColumn: column }}>
                    {month}
                  </span>
                ))}
              </div>
              <nav
                className={s.grid}
                aria-label="选择统计日期"
                onKeyDown={moveFocus}
                onPointerLeave={() => setHoverDay(null)}
                onBlur={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget)) setFocusDay(null);
                }}
              >
                {days.map((d, i) => (
                  <Link
                    key={d.day}
                    href={mailView ? salesMailHref(mailView, year, d.day) + "#mail-details" :
                      inquiryDateHref(d.day, today, year, 1, channel, sales, mode) + (workbench ? "#inquiry-details" : "")}
                    prefetch={false}
                    scroll={workbench || !!mailView}
                    className={s.tile}
                    aria-label={dayLabel(d)}
                    aria-current={d.day === selected ? "date" : undefined}
                    title={dayLabel(d)}
                    data-day={d.day}
                    data-index={i}
                    data-level={level(d.count)}
                    style={i === 0 ? { gridRowStart: offset + 1 } : undefined}
                    tabIndex={d.day === tabbable ? 0 : -1}
                    onPointerEnter={(e) => {
                      if (e.pointerType !== "touch") setHoverDay(d.day);
                    }}
                    onFocus={() => {
                      setHoverDay(null);
                      setFocusDay(d.day);
                    }}
                  />
                ))}
              </nav>
            </div>
          </div>
          <div className={s.caption}>
            <span className={s.readout}>
              <i className={s.swatch} data-level={level(preview.count)} aria-hidden="true" />
              <time dateTime={preview.day}>{shortDate(preview.day)}</time>
              <span>·</span>
              {preview.count} {unit}{item}
            </span>
            <span className={s.legend} role="img" aria-label={item + "色阶，由少到多为" + ranges.join("、")}>
              少{" "}
              {ranges.map((label, i) => (
                <i key={label} className={s.swatch} data-level={i} title={label} />
              ))}{" "}
              多
            </span>
          </div>
        </div>

      </div>
    </section>
  );
}
