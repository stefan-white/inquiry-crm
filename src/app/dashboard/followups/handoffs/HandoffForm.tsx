"use client";
import styles from "./handoff.module.css";
import { useState } from "react";
import { useRouter } from "next/navigation";
import type { prepareHandoff } from "@/lib/customer-mail/dossier-handoff";
type Proposal = Pick<NonNullable<Awaited<ReturnType<typeof prepareHandoff>>>,
  "sales" | "stamp" | "previousOwner" | "previousReceipt" | "customerId" | "dossierId">;
export default function HandoffForm({
  proposal,
  receipt,
}: {
  proposal?: Proposal;
  receipt?: string;
}) {
  const router = useRouter();
  const [target, setTarget] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [key, setKey] = useState("");
  async function submit() {
    setBusy(true);
    setError("");
    try {
      const operationKey = key || crypto.randomUUID();
      setKey(operationKey);
      const body = proposal
        ? {
            action: "assign",
            target,
            operationKey,
            dossierId: proposal.dossierId,
            stamp: proposal.stamp,
            previousOwner: proposal.previousOwner,
            previousReceipt: proposal.previousReceipt,
            customerId: proposal.customerId,
          }
        : { action: "accept", id: receipt };
      const response = await fetch("/api/followups/handoffs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const result = await response.json();
      if (!response.ok) throw Error(result.message);
      if (proposal) router.push("/dashboard/followups/handoffs");
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存结果待核实，请刷新");
    } finally {
      setBusy(false);
    }
  }
  return (
    <fieldset disabled={busy} className={styles.form}>
      {proposal && (
        <>
          <label className={styles.field}>
            接手业务员{" "}
            <select
              value={target}
              onChange={(e) => {
                setTarget(e.target.value);
                setConfirmed(false);
                setKey("");
              }}
            >
              <option value="">请选择在岗业务员</option>
              {proposal.sales.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>
          </label>
          {target && (
            <label className={styles.confirm}>
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
              />{" "}
              我已核对客户，同意交给 {proposal.sales.find(person => person.id === target)?.name}，并
              {proposal.customerId
                ? "更新这份登记客户及其关联档案的负责人"
                : "用所列邮箱新建登记客户"}
              。
            </label>
          )}
        </>
      )}
      {proposal && !target && <small>{proposal.sales.length ? "选择业务员并核对后即可确认交接。" : "当前没有可接手的在岗业务员。"}</small>}
      <button
        type="button"
        disabled={busy || (!!proposal && (!target || !confirmed))}
        onClick={submit}
      >
        {busy ? "正在保存…" : proposal ? "确认指定接手人" : "确认我已接手"}
      </button>
      {error && <p role="alert">{error}</p>}
    </fieldset>
  );
}
