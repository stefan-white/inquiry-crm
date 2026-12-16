"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import styles from "./InquiryReviewButtons.module.css";

// Lets operations settle an AI verdict. A saved manual review always overrides the AI.
export default function InquiryReviewButtons({
  mkey,
  seal,
  suggestion,
}: {
  mkey: string;
  seal: string;
  suggestion: string;
}) {
  const router = useRouter();
  const [note, setNote] = useState(suggestion);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save(action: "include" | "exclude") {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/inquiry-reviews", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mkey, seal, action, note: action === "include" ? note : "" }),
      });
      if (!response.ok) throw Error((await response.json().catch(() => null))?.message || "保存失败，请重试");
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败，请重试");
    } finally {
      setBusy(false);
    }
  }
  return (
    <fieldset className={styles.box} disabled={busy}>
      <legend>运营核对</legend>
      <label>
        客户需求（确认时保存）
        <textarea value={note} maxLength={240} rows={2} onChange={(e) => setNote(e.target.value)} />
      </label>
      <div className={styles.actions}>
        <button type="button" disabled={busy || !note.trim()} onClick={() => save("include")}>
          确认询盘
        </button>
        <button type="button" className={styles.secondary} disabled={busy} onClick={() => save("exclude")}>
          不是询盘
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
    </fieldset>
  );
}
