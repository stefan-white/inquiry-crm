"use client";

import { useId, useState, type ReactNode } from "react";
import { DownOutlined } from "@ant-design/icons";
import s from "./briefing.module.css";
export { ReadOutlined, FlagOutlined, ExclamationCircleOutlined } from "@ant-design/icons";

export default function BriefingSections({
  sections, initial,
}: {
  initial: string | null;
  sections: { label: string; count: number; content: ReactNode }[];
}) {
  const [active, setActive] = useState<string | null>(initial);
  const id = useId();
  return (
    <>
      <div className={s.switches}>
        {sections.map(({ label, count }, i) => (
          <button
            type="button"
            key={label}
            id={id + "-button-" + i}
            aria-controls={id + "-panel-" + i}
            aria-expanded={active === label}
            onClick={() => setActive(active === label ? null : label)}
          >
            {label}
            <span>{count}</span>
            <DownOutlined aria-hidden />
          </button>
        ))}
      </div>
      {sections.map(({ label, content }, i) => (
        <section
          key={label}
          id={id + "-panel-" + i}
          aria-labelledby={id + "-button-" + i}
          hidden={label !== active}
          className={s.panel}
        >
          {content}
        </section>
      ))}
    </>
  );
}
