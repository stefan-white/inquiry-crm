"use client";

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";

export default function LinkMailSupplement({ archiveId, candidates }: {
  archiveId: string; candidates: { id: string; label: string }[];
}) {
  const router = useRouter();
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  return <details className="mt-4 border-t border-purple-100 pt-4">
    <summary className="cursor-pointer font-semibold text-[#422874]">归入已有采购</summary>
    <form className="mt-3 grid gap-3" onSubmit={async event => {
      event.preventDefault();
      const evidence = new FormData(event.currentTarget).get("evidence");
      setBusy(true);
      setMessage("");
      try {
        const response = await fetch("/api/followups/first-contact", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "link_supplement", id: target, archiveId, evidence }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.message ?? "保存失败，请稍后重试");
        setMessage("已归入该采购的沟通动态");
        router.refresh();
      } catch (error) {
        setMessage(error instanceof Error ? error.message : "保存失败，请稍后重试");
      } finally {
        setBusy(false);
      }
    }}>
      <label>已有首联任务
        <select className="mt-1 block w-full rounded border border-purple-200 p-2" required value={target}
          onChange={event => setTarget(event.target.value)}>
          <option value="" disabled>选择同一采购的首联任务</option>
          {candidates.map(task => <option key={task.id} value={task.id}>{task.label}</option>)}
        </select>
      </label>
      {target && <Link className="w-fit text-[#422874]" href={`/dashboard/followups/first-contact?task=${target}`} prefetch={false}>
        核对首联任务与采购原信
      </Link>}
      <label>同一采购的依据
        <textarea className="mt-1 block w-full rounded border border-purple-200 p-2" name="evidence" required maxLength={500}
          placeholder="填写询价号、设备范围或原文中明确的接续关系" />
      </label>
      <button type="submit" disabled={busy || !target} className="w-fit rounded bg-[#422874] px-4 py-2 text-white disabled:opacity-50">
        确认为采购补充邮件
      </button>
      {message && <p role="status">{message}</p>}
    </form>
  </details>;
}
