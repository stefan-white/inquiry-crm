"use client";

import { FileTextOutlined, LoadingOutlined, TranslationOutlined } from "@ant-design/icons";
import { useEffect, useRef, useState } from "react";
import { readTranslationPart } from "@/lib/customer-mail/translation-reader";
import MailReview from "./MailReview";
import styles from "./MailReader.module.css";

type Reference = { source: "inbox" | "event" | "archive"; id: string; account: string; generation: number };
type Props = { reference: Reference; body: string };

export default function MailReader(props: Props) {
  const { source, id, account, generation } = props.reference;
  return <Reader key={[source, id, account, generation].join("/")} {...props} />;
}

function Reader({ reference, body }: Props) {
  const [translation, setTranslation] = useState<{ subject: string; body: string } | null>(null);
  const [preview, setPreview] = useState<{ subject: string; body: string } | null>(null);
  const [showChinese, setShowChinese] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const completed = useRef<{ subject: string; body: string }[]>([]);
  useEffect(() => () => request.current?.abort(), []);

  async function toggle() {
    if (translation) return setShowChinese(!showChinese);
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setError("");
    setProgress("翻译中…");
    setShowChinese(true);
    try {
      const parts = completed.current;
      while (!controller.signal.aborted) {
        const response = await fetch("/api/mail/translate", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...reference, part: parts.length }),
          signal: controller.signal,
        });
        if (!response.ok) {
          const { message } = await response.json();
          setError(message || "翻译失败，请稍后重试");
          return;
        }
        const total = Number(response.headers.get("X-Translation-Parts"));
        if (!Number.isInteger(total) || total <= parts.length) throw Error();
        const hasSubject = response.headers.get("X-Translation-Subject") === "1";
        const previous = parts.map(part => part.body).join("\n\n");
        function current(text: string) {
          const line = hasSubject ? text.indexOf("\n") : -1;
          return {
            subject: hasSubject ? text.split("\n", 1)[0] : parts[0]?.subject || "",
            body: hasSubject && line < 0 ? "" : text.slice(line + 1).trimStart(),
          };
        }
        if (total > 1) setProgress(`翻译中 ${parts.length + 1}/${total}`);
        const text = await readTranslationPart(response, partial => {
          const draft = current(partial);
          setPreview({ subject: draft.subject, body: previous ? previous + "\n\n" + draft.body : draft.body });
        });
        parts.push(current(text));
        if (parts.length === total) {
          setTranslation({ subject: parts[0].subject, body: parts.map(part => part.body).join("\n\n") });
          completed.current = [];
          return;
        }
      }
    } catch {
      if (!controller.signal.aborted) setError("翻译未完成，请检查网络后重试");
    } finally {
      request.current = null;
      setPreview(null);
      setProgress("");
    }
  }

  if (!body.trim()) return <p>该原件未保存可显示的正文。</p>;
  const visible = showChinese && (translation || preview);
  return (
    <section className={styles.reader} aria-label="邮件阅读">
      <div className={`${styles.toolbar} ${visible ? styles.translated : ""}`}>
        <strong role="status">{visible ? "中文译文" : "邮件原文"}</strong>
        <MailReview reference={reference}>
        <button type="button" disabled={!!progress} onClick={toggle}>
          {progress ? <LoadingOutlined aria-hidden /> : visible ? <FileTextOutlined aria-hidden /> : <TranslationOutlined aria-hidden />}
          {progress || (error ? "重试翻译" : visible ? "查看原文" : translation ? "查看译文" : "翻译成中文")}
        </button>
        </MailReview>
      </div>
      {error && <p role="alert" className={styles.error}>{error}</p>}
      {visible && <p className={styles.note}>{progress ? "正在逐段显示译文，全文尚未译完。" : "AI 译文仅供参考，联系方式、链接和关键参数请核对原文。"}</p>}
      <pre className={styles.text} lang={visible ? "zh-CN" : undefined} dir="auto">
        {visible && visible.subject && <strong className={styles.subject}>{visible.subject}</strong>}
        {visible ? visible.body : body}
      </pre>
    </section>
  );
}
