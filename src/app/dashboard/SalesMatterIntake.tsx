"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import type { getMatterHistory, SalesMatterView } from "@/lib/sales-matters";
import styles from "./sales-matter.module.css";

type History = NonNullable<Awaited<ReturnType<typeof getMatterHistory>>>;
const clock = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
export const formatMatterTime = (value: string) => clock.format(new Date(value));
export const asChinaTime = (local: string) => `${local}:00+08:00`;
export const contactChannels = ["邮件", "电话", "WhatsApp", "微信", "面谈", "其他"];

export default function SalesMatterIntake({ history, matters, onSaved, onCancel }: {
  history: History | null;
  matters: SalesMatterView["matters"];
  onSaved: (id: string, message: string) => void;
  onCancel: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const existing = matters.filter(row => row.mine && !row.proposed && !row.legacyTaskId);
  const [targetId, setTargetId] = useState(() => existing.find(row => row.id === history?.suggestedMatterId)?.id ?? "");
  const selected = existing.find(row => row.id === targetId);
  const follows = selected?.events.filter(event => event.kind === "follow") ?? [];
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const value = (name: string) => String(form.get(name) ?? "").trim();
    const description = { title: value("title"), summary: value("summary") };
    const payload = history ? {
      type: "history", taskId: history.id, basis: value("basis"),
      target: selected ? { mode: "existing", id: selected.id, revision: selected.revision, follow: value("historyFollow") || undefined }
        : { mode: "new", ...description },
    } : {
      type: "intake", ...description, counterparty: value("counterparty"), contactEmail: value("contactEmail") || undefined,
      receivedAt: asChinaTime(value("receivedAt")), at: asChinaTime(value("occurred")), channel: value("channel"),
      note: value("note"), evidence: value("evidence"),
    };
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/followups/sales-matters", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
      });
      const result = await response.json();
      if (!response.ok) { setMessage(result.message || "保存失败"); return; }
      onSaved(result.data.id, result.message);
    } catch {
      setMessage("保存结果待核，请查看工作台后重试。");
    } finally {
      setBusy(false);
    }
  }
  return <form className={`${styles.form} ${styles.entry}`} onSubmit={submit}
    aria-label={history ? "接续历史首联" : "补记直收事项"}>
    <h4>{history ? "接续历史首联" : "补记直收事项"}</h4>
    {history && <div className={`${styles.wide} ${styles.notice}`}>
      <p><strong>{history.peer}</strong> · {formatMatterTime(history.at)} · {history.channel}</p>
      <p>{history.note}</p>
      {history.follow && <p>历史跟进登记于 {formatMatterTime(history.follow.at)} · {history.follow.note}</p>}
      <Link href={`/dashboard/followups/first-contact?task=${history.id}`}>查看原首联任务</Link>
    </div>}
    {history && <label className={styles.wide}>接续到<select name="target" value={targetId} onChange={event => setTargetId(event.target.value)}>
      <option value="">新建待核事项</option>
      {existing.map(row => <option key={row.id} value={row.id}>{row.title}</option>)}
    </select></label>}
    {!selected && <>
      <label>采购事项名称<input name="title" maxLength={140} required /></label>
      {history === null && <label>对方称呼<input name="counterparty" maxLength={140} required /></label>}
      <label className={styles.wide}>采购需求摘要<textarea name="summary" maxLength={1000} required /></label>
    </>}
    {history ? <>
      {history.follow && follows.length > 0 && <label className={styles.wide}>历史跟进对应<select name="historyFollow" key={targetId} defaultValue="" required>
        <option value="" disabled>核对沟通记录</option>
        {follows.map(item => <option key={item.id} value={item.id}>{item.note}</option>)}
        <option value="separate">另一次跟进</option>
      </select></label>}
      <label className={styles.wide}>接续核对依据<textarea name="basis" maxLength={500} required /></label>
    </> : <>
      <label className={styles.wide}>对方邮箱（选填）<input name="contactEmail" type="email" maxLength={128} /></label>
      <label>收到需求时间（北京时间）<input name="receivedAt" type="datetime-local" required /></label>
      <label>实际首联时间（北京时间）<input name="occurred" type="datetime-local" required /></label>
      <label>沟通渠道<select name="channel">{contactChannels.map(channel => <option key={channel}>{channel}</option>)}</select></label>
      <label className={styles.wide}>沟通结果<textarea name="note" maxLength={1000} required /></label>
      <label className={styles.wide}>沟通依据<input name="evidence" maxLength={500} required /></label>
    </>}
    {message && <p className={`${styles.wide} ${styles.notice}`} role="status">{message}</p>}
    <div className={`${styles.buttons} ${styles.wide}`}>
      <button className={styles.primary} type="submit" disabled={busy}>{busy ? "保存中…" : history ? "确认接续" : "保存直收登记"}</button>
      {history ? <Link className={styles.button} href="/dashboard">返回事项工作台</Link>
        : <button type="button" className={styles.button} onClick={onCancel} disabled={busy}>取消</button>}
    </div>
  </form>;
}

type CustomerMatch = { id: string; customerName: string; email: string | null; publicSeaStatus: string };
export function MatterCustomerField({ initialKeyword = "", omitCustomerId }: { initialKeyword?: string; omitCustomerId?: string }) {
  const [keyword, setKeyword] = useState(initialKeyword);
  const [options, setOptions] = useState<CustomerMatch[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  async function search() {
    if (!keyword.trim() || busy) return;
    setBusy(true);
    setOptions([]);
    setMessage("");
    try {
      const response = await fetch("/api/customers?" + new URLSearchParams({ keyword: keyword.trim(), pageSize: "20" }));
      if (!response.ok) throw new Error();
      const result: { data: { list: CustomerMatch[] } } = await response.json();
      const matches = result.data.list.filter(row => row.publicSeaStatus === "private" && row.id !== omitCustomerId);
      setOptions(matches);
      if (!matches.length) setMessage("暂无可关联的现有客户");
    } catch {
      setMessage("查询失败，请重试");
    } finally {
      setBusy(false);
    }
  }
  return <>
    <label>搜索客户名称或邮箱<input value={keyword} maxLength={100} onChange={event => setKeyword(event.target.value)} /></label>
    <div className={styles.buttons}><button className={styles.button} type="button" disabled={busy || !keyword.trim()} onClick={search}>查询客户</button></div>
    <label className={styles.wide}>现有客户档案<select key={options.map(row => row.id).join(",")} name="customer" defaultValue="" required>
      <option value="" disabled>请选择客户</option>
      {options.map(row => <option key={row.id} value={row.id}>{row.customerName}{row.email && ` · ${row.email}`}</option>)}
    </select></label>
    {message && <p className={styles.wide} role="status">{message}</p>}
    <label className={styles.wide}>身份核对依据<textarea name="basis" required maxLength={500} /></label>
  </>;
}
