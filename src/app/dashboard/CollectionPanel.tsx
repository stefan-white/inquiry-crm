"use client";

import { useEffect, useState } from "react";
import { Alert, Button, Switch, Spin } from "antd";
import Link from "next/link";
import { formatMailTime } from "@/lib/customer-mail/original-navigation";

const scopes = {
  collected: "当前已采集收件",
  inbox: "收件归档",
  sent: "发件归档",
  other: "其他文件夹归档",
} as const;
type Box = {
  id: string;
  email: string;
  enabled: boolean;
  ready: boolean;
  result: string;
  lastRun: string | null;
  handled: number;
  sent: string;
  coverage: Partial<Record<keyof typeof scopes, { count: number; first: string; last: string }>>;
};

const label: Record<string, string> = {
  off: "未开启",
  waiting: "等待首次收集",
  running: "收集中",
  ok: "本轮已完成",
  busy: "已有同步任务，稍后继续",
  baseline: "邮箱编号已变更，下一轮自动恢复",
  failed: "收集失败，系统将退避重试",
  history_failed: "收信完成，往来记录稍后重试",
  paused: "已暂停",
};

export default function CollectionPanel() {
  const [data, setData] = useState<{ online: boolean; boxes: Box[] } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const timer = setInterval(() => {
      if (!document.hidden) setRevision((value) => value + 1);
    }, 30000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/mail/collection", { signal: controller.signal, cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("read_failed");
        const body = await response.json();
        if (!controller.signal.aborted) {
          setData(body.data);
          setError("");
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setError("邮箱状态读取失败");
      });
    return () => controller.abort();
  }, [revision]);

  async function change(box: Box) {
    setBusy(true);
    try {
      const response = await fetch("/api/mail/collection", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ accountId: box.id, enabled: !box.enabled }),
      });
      if (!response.ok) throw new Error((await response.json()).message);
      setRevision((value) => value + 1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "操作未完成，请刷新核对");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rounded-[14px] border border-[var(--crm-line)] bg-white p-5 shadow-[var(--crm-elevation)]">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-lg font-semibold">自动收集</h2>
        <Link href="/dashboard/mail/settings">管理邮箱</Link>
      </div>
      {error && <Alert type="warning" title={error} action={<Button size="small" onClick={() => setRevision((value) => value + 1)}>重试</Button>} />}
      {!data ? !error && <Spin /> : (
        <>
          <p className={data.online ? "text-[#422874] font-medium" : "text-gray-500"}>{data.online ? "● 后台服务在线" : "○ 后台服务离线"}</p>
          <p className="text-sm text-[var(--crm-muted)]">已开启 {data.boxes.filter((box) => box.enabled).length} / {data.boxes.length} 个邮箱 · 每 5 分钟检查</p>
          <details className="mt-3">
            <summary className="cursor-pointer font-medium text-[#422874]">查看各邮箱状态</summary>
            {!data.boxes.length && <Link href="/dashboard/mail/settings">添加我的业务邮箱 →</Link>}
            {data.boxes.map((box) => (
              <div className="mt-3 rounded-lg border border-gray-100 p-3" key={box.id}>
                <div className="flex items-center justify-between gap-3">
                  <b>{box.email}</b>
                  <Switch
                    aria-label={`自动收集 ${box.email}`}
                    checked={box.enabled}
                    disabled={busy || (!box.enabled && !box.ready)}
                    onChange={() => void change(box)}
                  />
                </div>
                <small>{label[box.result] ?? box.result}{box.lastRun ? ` · ${formatMailTime(box.lastRun)} 北京时间` : ""}</small>
                {box.enabled && box.sent === "missing" && <small className="block">邮箱未提供“已发送”文件夹，暂只记录来信。</small>}
                {box.enabled && box.sent !== "ok" && box.sent !== "missing" && (
                  <small className="block">最新发件同步尚未确认 · {label[box.sent] ?? box.sent}</small>
                )}
                <dl className="mt-2 space-y-1 text-sm">
                  {Object.entries(scopes).map(([scope, name]) => {
                    const saved = box.coverage[scope as keyof typeof scopes];
                    return <div key={scope}>
                      <dt className="inline font-medium">{name}　</dt>
                      <dd className="inline">{saved ? `${saved.count} 封 · ${formatMailTime(saved.first)} 至 ${formatMailTime(saved.last)}` : "本机暂无记录，覆盖待核"}</dd>
                    </div>;
                  })}
                </dl>
                <small>时间范围来自本机记录（北京时间），邮箱实际历史覆盖需另行核对。收件与归档可能包含同一邮件副本。</small>
              </div>
            ))}
          </details>
        </>
      )}
    </section>
  );
}
