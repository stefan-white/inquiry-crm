"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  dispositionLabels,
  dispositionQueue,
  type Disposition,
  type DispositionAction,
} from "@/lib/customer-mail/disposition-options";
import type { Queue } from "@/lib/customer-mail/followup-work";
import type { InquiryChannel } from "@/lib/customer-mail/inquiry-channel";
import styles from "./work.module.css";

export type BoardScope = {
  channel: InquiryChannel;
  queue: Queue;
  period: string;
  status: string;
  page: number;
  handler: string;
  q: string;
};
type Props = {
  id: string;
  scope: BoardScope;
  current?: Disposition;
  suggestion?: Pick<Disposition, "action" | "note">;
  matched: boolean;
  onSaved?: () => void;
};

export default function DispositionEditor({
  id,
  scope,
  current,
  suggestion,
  matched,
  onSaved,
}: Props) {
  const router = useRouter();
  const [draft, setDraft] = useState<Pick<Disposition, "action" | "note">>();
  const { action, note } = draft ?? current ?? suggestion ?? { action: "automatic", note: "" };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const unchanged =
    action === (current?.action || "automatic") &&
    note.trim() === (current?.note || "");
  const needsNote = action === "closed" || action === "qualified";
  async function save() {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/followups/disposition", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...scope,
          id,
          action,
          note,
          revision: current?.revision || 0,
        }),
      });
      if (!response.ok) throw Error((await response.json()).message);
      onSaved?.();
      const destination = dispositionQueue(action, matched);
      if (destination === "decisions" && scope.queue !== destination)
        router.push("/dashboard/followups?queue=decisions" + (scope.channel === "platform" ? "&channel=platform" : ""));
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败，请重试");
    } finally {
      setBusy(false);
    }
  }
  return (
    <fieldset className={styles.disposition} disabled={busy}>
      <legend>人工处理</legend>
      {current && (
        <small>
          上次登记于{" "}
          {new Date(current.at).toLocaleString("zh-CN", {
            timeZone: "Asia/Shanghai",
            hour12: false,
          })}
          （北京时间）
        </small>
      )}
      {suggestion && (
        <div className={styles.suggestion}>
          {draft || current ? (
            <>
              <p>AI 建议 · {dispositionLabels[suggestion.action]}</p>
              <button type="button" onClick={() => setDraft(suggestion)}>采用 AI 建议</button>
            </>
          ) : <small>AI 已预填，可修改后保存</small>}
        </div>
      )}
      <label>
        处理状态
        <select
          value={action}
          onChange={(e) => setDraft({ action: e.target.value as DispositionAction, note })}
        >
          {Object.entries(dispositionLabels)
            .filter(([key]) => !matched || (key !== "missed" && key !== "sent"))
            .map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
        </select>
      </label>
      <label>
        处理备注{needsNote ? "（必填）" : "（选填）"}
        <textarea
          value={note}
          maxLength={500}
          rows={2}
          onChange={(e) => setDraft({action, note:e.target.value})}
        />
      </label>
      <button
        type="button"
        disabled={busy || unchanged || (needsNote && !note.trim())}
        onClick={save}
      >
        {busy ? "保存中…" : "保存处理结果"}
      </button>
      {error && <p role="alert">{error}</p>}
    </fieldset>
  );
}
