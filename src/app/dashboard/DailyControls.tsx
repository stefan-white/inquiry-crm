"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { ReloadOutlined } from "@ant-design/icons";
import { useVisibleRefresh } from "@/hooks/useVisibleRefresh";
import styles from "./daily.module.css";
import { inquiryDateHref, type InquiryCalendarMode } from "@/lib/customer-mail/inquiry-calendar";
import type { InquiryChannel } from "@/lib/customer-mail/inquiry-channel";

export default function DailyControls({
  day,
  today,
  year,
  channel,
  sales,
  latest = today,
  mode = "new",
}: {
  day: string;
  today: string;
  year: string | null;
  channel: InquiryChannel;
  sales: boolean;
  latest?: string;
  mode?: InquiryCalendarMode;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  useVisibleRefresh();
  return (
    <div className={styles.controls}>
      <input
        type="date"
        aria-label="选择询盘日期"
        min="2000-01-01"
        max={latest}
        value={day}
        onChange={(e) => {
          const date = e.currentTarget.value;
          if (date && e.currentTarget.validity.valid)
            router.push(inquiryDateHref(date, today, year === date.slice(0, 4) ? year : null, 1, channel, sales, mode), {
              scroll: false,
            });
        }}
      />
      {(day !== today || year) && (
        <button type="button" onClick={() => router.push(inquiryDateHref(today, today, null, 1, channel, sales, mode), { scroll: false })}>
          今天
        </button>
      )}
      <button
        type="button"
        disabled={pending}
        aria-label="刷新询盘"
        onClick={() => start(() => router.refresh())}
      >
        <ReloadOutlined spin={pending} /> 刷新
      </button>
    </div>
  );
}
