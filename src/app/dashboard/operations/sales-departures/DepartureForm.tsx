"use client";

import { type FormEvent, useState } from "react";
import { useRouter } from "next/navigation";

export default function DepartureForm({ people, today }: {
  people: { id: string; name: string }[];
  today: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const userId = String(form.get("userId"));
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/followups/sales-departures", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, day: form.get("day") }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message);
      router.push(`/dashboard/operations/sales-departures?person=${encodeURIComponent(userId)}`);
      router.refresh();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "保存结果待核实，请刷新");
    } finally {
      setBusy(false);
    }
  }

  if (!people.length) return null;
  return <form onSubmit={submit} className="space-y-2">
    <fieldset disabled={busy} className="flex flex-wrap items-end gap-3">
      <label className="grid gap-1">离职业务员
        <select name="userId" required defaultValue="" className="rounded border p-2">
          <option value="" disabled>选择 CRM 业务员账号</option>
          {people.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
        </select>
      </label>
      <label className="grid gap-1">生效日期
        <input name="day" type="date" max={today} required className="rounded border p-2" />
      </label>
      <button type="submit" className="rounded bg-[#422874] px-3 py-2 text-white">
        {busy ? "正在登记…" : "登记离职生效日期"}
      </button>
    </fieldset>
    {error && <p role="alert" className="text-sm">{error}</p>}
  </form>;
}
