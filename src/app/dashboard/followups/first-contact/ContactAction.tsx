"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { assignmentAdvice } from "@/lib/customer-mail/assignment-review";
import styles from "../work.module.css";
import ai from "./AssignmentReview.module.css";

type Action = "assign" | "accept" | "complete" | "follow" | "customer_deadline";
const labels = { assign: "确认指派", accept: "确认接手询盘", complete: "确认已首联", follow: "保存跟进结果", customer_deadline: "保存客户截止时间" };
type Review = ReturnType<typeof assignmentAdvice>;
type Props = { review?: Review | null; id: string; action: Action; sales?: { id: string; name: string }[]; previous?: string };
export default function ContactAction({ id, action, sales, previous, review }: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [brief, setBrief] = useState("");
  const form = (
    <form className={styles.disposition} onSubmit={async (event) => {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(event.currentTarget));
      setBusy(true);
      setMessage("");
      try {
        for (const field of ["contactedAt", "nextAt", "at"]) {
          if (data[field]) data[field] = new Date(String(data[field]) + ":00+08:00").toISOString();
        }
        const response = await fetch("/api/followups/first-contact", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...data, id, action, ...(action === "customer_deadline" ? { previous: previous ?? null } : {}) }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.message || "保存失败");
        setMessage("已保存");
        if (action === "accept") router.replace("/dashboard/followups/first-contact?task=" + id);
        router.refresh();
      } catch (error) {
        setMessage(error instanceof Error ? error.message : "连接失败，请重试");
      } finally {
        setBusy(false);
      }
    }}>
      {action === "assign" && <>
        <label>接手业务员
          <select name="salesId" required defaultValue="">
            <option value="" disabled>选择在岗业务员</option>
            {sales?.map(user => <option key={user.id} value={user.id}>{user.name}</option>)}
          </select>
        </label>
        <label>交给业务员的需求摘要<textarea name="brief" rows={4} maxLength={500} required value={brief} onChange={event => setBrief(event.target.value)} /></label>
      </>}
      {action === "complete" && <>
        <label>实际联系时间（北京时间）<input type="datetime-local" name="contactedAt" required /></label>
        <label>联系方式<select name="method" required defaultValue="">
          <option value="" disabled>选择方式</option>
          {["邮件", "电话", "WhatsApp", "微信", "面谈", "其他"].map(method => <option key={method}>{method}</option>)}
        </select></label>
        <label>联系记录<textarea name="note" required maxLength={500} placeholder="记录实际沟通及客户反馈" /></label>
        <label>下一步<textarea name="nextStep" required maxLength={500} /></label>
        <label>下次跟进时间（北京时间）<input type="datetime-local" name="nextAt" required /></label>
      </>}
      {action === "follow" && <label>本次跟进结果<textarea name="note" maxLength={500} required /></label>}
      {action === "customer_deadline" && <>
        <label>客户截止时间（北京时间）<input type="datetime-local" name="at" required /></label>
        <label>客户明确说明的依据<textarea name="evidence" maxLength={500} required /></label>
      </>}
      <button disabled={busy || sales?.length === 0} type="submit">{labels[action]}</button>
      {message && <span role="status">{message}</span>}
    </form>
  );
  if (action !== "assign" || !review) return form;
  const ready = review.status === "已审查";
  const draft = ready ? [review.product, review.action].join("\n") : "";
  return <div className={ai.layout}>
    {form}
    <aside className={ai.panel} aria-label="AI 指派建议">
      <div className={ai.heading}>
        <strong>AI 审查</strong>
        {ready && <span className={ai.priority} data-level={review.priority}>{review.priority}</span>}
        {ready && review.priority !== "非采购" && draft.length <= 500 && !brief.trim() &&
          <button type="button" disabled={busy} onClick={() => setBrief(draft)}>填入需求摘要</button>}
      </div>
      {ready ? <>
        <div className={ai.action}>{review.action}</div>
        <dl className={ai.facts}>
          <dt>客户情况</dt><dd>{review.customer}</dd>
          <dt>产品需求</dt><dd>{review.product}</dd>
          <dt>建议分配</dt><dd><b>{review.assignment.name}</b>　{review.assignment.reason}</dd>
        </dl>
        <details>
          <summary>回复要点与原文依据</summary>
          <p>{review.clarify}</p>
          {review.evidence && <blockquote>{review.evidence}</blockquote>}
          {review.assignment.proof && review.assignment.proof !== review.evidence &&
            <blockquote>{review.assignment.proof}</blockquote>}
          <small>{review.excerpt ? "根据主题和正文节选整理" : "根据主题和正文自动审查"}，未读取附件。请核对原件后指派。</small>
        </details>
        {!review.excerpt && review.truncated && <small>长邮件仅审查了首尾片段。</small>}
      </> : <div className={ai.pending}>{review.status}
        {review.status !== "缺少正文，请核对原件" && <button type="button" onClick={() => router.refresh()}>刷新结果</button>}
      </div>}
    </aside>
  </div>;
}
