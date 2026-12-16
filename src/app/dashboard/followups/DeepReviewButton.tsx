"use client";

import { useRef, useState } from "react";
import { Modal } from "antd";
import type { DeepReview } from "@/lib/customer-mail/deep-review";
import type { Disposition } from "@/lib/customer-mail/disposition-options";
import DispositionEditor, { type BoardScope } from "./DispositionEditor";
import { useVisibleRefresh } from "@/hooks/useVisibleRefresh";
import styles from "./work.module.css";

type Props = {
  choices: {
    id: string;
    title: string;
    when: string;
    need: string;
    editable: boolean;
    matched: boolean;
    disposition?: Disposition;
  }[];
  scope: BoardScope;
};
const headings = {
  industry: "行业与采购需求",
  identity: "公司与提交人身份",
  handoff: "跟进与交接",
} as const;

export default function DeepReviewButton({ choices, scope }: Props) {
  const [open, setOpen] = useState(false);
  useVisibleRefresh(!open);
  const [id, setId] = useState(choices[0]?.id || "");
  const [reports, setReports] = useState<Record<string, DeepReview>>({});
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState("");
  const report = reports[id];
  const choice = choices.find((c) => c.id === id);
  const suggested = report?.evaluation.suggestedAction;
  const available = suggested && !(choice?.matched && (suggested === "missed" || suggested === "sent"));
  const suggestion = report && available ? { action: suggested, note: report.evaluation.next.trim().slice(0, 500) } : undefined;
  async function review() {
    if (lock.current || !id) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/followups/deep-review", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...scope, id, refresh: !!report }),
      });
      const body = await response.json();
      if (!response.ok || body.code !== 0)
        throw Error(body.message || "请求失败，请重试");
      setReports((previous) => ({ ...previous, [id]: body.data }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "请求失败，请重试");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      <button
        type="button"
        disabled={!choices.length}
        onClick={() => setOpen(true)}
      >
        AI 深度审查
      </button>
      <Modal
        title="AI 深度审查"
        open={open}
        onCancel={() => setOpen(false)}
        footer={null}
        width={720}
      >
        <div className={styles.deep}>
          <label>
            审查对象
            <select
              value={id}
              disabled={busy}
              onChange={(e) => {
                setId(e.target.value);
                setError("");
              }}
            >
              {choices.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title} · {c.when} {c.need.slice(0, 32)}
                </option>
              ))}
            </select>
          </label>
          <div className={styles.deepAction}>
            <button type="button" disabled={busy || !id} onClick={review}>
              {busy ? "审查中…" : report ? "重新审查" : "查看或生成审查"}
            </button>
            <small>新审查使用 GPT-6.3 Astra</small>
          </div>
          {busy && <p role="status">正在核对询盘、相关往来和公开资料。</p>}
          {error && <p role="alert">{error}</p>}
          {report && (
            <article aria-label="审查结果">
              <small>
                {new Date(report.at).toLocaleString("zh-CN", {
                  timeZone: "Asia/Shanghai",
                  hour12: false,
                })}
                （北京时间） · {report.model}
              </small>
              {Object.entries(headings).map(([key, heading]) => {
                const f = report.evaluation[key as keyof typeof headings];
                return (
                  <section key={key}>
                    <h3>{heading}</h3>
                    <p>{f.judgment}</p>
                    <div className={styles.refs}>
                      {[...new Set(f.refs)].map((n) => (
                        <a
                          key={n}
                          href={report.sources[n - 1].href}
                          target="_blank"
                          rel="noreferrer"
                        >
                          [{n}] {report.sources[n - 1].label} ↗
                        </a>
                      ))}
                    </div>
                  </section>
                );
              })}
              <section>
                <h3>建议下一步</h3>
                <p>{report.evaluation.next}</p>
              </section>
            </article>
          )}
          {choice?.editable && report && !suggestion && <p role="status">本次建议未匹配到可用状态，可手动选择或重新审查。</p>}
          {choice?.editable && (
            <DispositionEditor
              key={choice.id + "/" + (choice.disposition?.revision || 0)}
              id={choice.id}
              scope={scope}
              current={choice.disposition}
              suggestion={suggestion}
              matched={choice.matched}
              onSaved={() => setOpen(false)}
            />
          )}
        </div>
      </Modal>
    </>
  );
}
