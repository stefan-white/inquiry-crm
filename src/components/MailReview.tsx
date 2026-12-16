"use client";

import Link from "next/link";
import { AuditOutlined, LoadingOutlined, UpOutlined } from "@ant-design/icons";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Assessment } from "@/lib/customer-mail/mail-review";
import type { reviewContext } from "@/lib/customer-mail/review-context";
import styles from "./MailReader.module.css";

type Result = Omit<Assessment, "siteCountry" | "siteQuote"> & { truncated: boolean }
  & Awaited<ReturnType<typeof reviewContext>>;

export default function MailReview({ reference, children }: {
  reference: { source: string; id: string; account: string; generation: number };
  children: ReactNode;
}) {
  const [result, setResult] = useState<Result | null>(null);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  async function toggle() {
    if (open && !error) return setOpen(false);
    if (pending.current) return;
    setOpen(true);
    setError("");
    setLoading(true);
    const controller = new AbortController();
    pending.current = controller;
    try {
      const response = await fetch("/api/mail/review", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(reference), signal: controller.signal,
      });
      const { data, message } = await response.json();
      if (!response.ok || !data?.action) setError(message || "审查暂不可用，请重试");
      else setResult(data);
    } catch {
      if (!controller.signal.aborted) setError("审查未完成，请检查网络后重试");
    } finally {
      pending.current = null;
      setLoading(false);
    }
  }

  return <>
    <div className={styles.actions}>
      {children}
      <button type="button" className={styles.audit} onClick={toggle} disabled={loading} aria-expanded={open}>
        {loading ? <LoadingOutlined aria-hidden /> : open && !error ? <UpOutlined aria-hidden /> : <AuditOutlined aria-hidden />}
        {loading ? "审查中…" : error ? "重试审查" : open ? "收起审查" : "AI 审查"}
      </button>
    </div>
    {open && <section className={styles.review} aria-label="AI 审查结果" aria-busy={loading}>
      {loading ? <div role="status">正在核对客户情况、采购需求和跟进建议…</div>
        : error ? <div role="alert">{error}</div> : result && <>
        <div className={styles.verdict}><span>{result.priority}</span><b>{result.action}</b></div>
        <dl>
          {result.assignment && <div><dt>建议分配</dt><dd><b>{result.assignment.name}</b>　{result.assignment.reason}</dd></div>}
          <div><dt>客户情况</dt><dd>{result.customer}
            <small>CRM · {result.customerId ? <Link href={"/dashboard/customers/" + result.customerId}>{result.record}</Link> : result.record}
              {result.history && "　" + result.history}</small>
          </dd></div>
          <div><dt>产品需求</dt><dd>{result.product}</dd></div>
          <div><dt>回复要点</dt><dd>{result.clarify}</dd></div>
        </dl>
        {(result.evidence || result.assignment?.proof) && <details>
          <summary>查看原文依据</summary>
          {result.evidence && <blockquote>{result.evidence}</blockquote>}
          {result.assignment?.proof && result.assignment.proof !== result.evidence && <blockquote>{result.assignment.proof}</blockquote>}
        </details>}
        <small>{result.truncated ? "长邮件仅审查了首尾片段。" : "基于邮件主题和正文，未读取附件。"}建议供核对，未执行指派或发信。</small>
      </>}
    </section>}
  </>;
}
