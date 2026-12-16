"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import type { WhatsAppWorklist } from "@/lib/customer-mail/whatsapp-followup";

const states = { our_reply: "待我方答复", customer_info: "等客户资料", verify_other: "其它渠道待核实", resolved: "已处理" };
const receipts = { suggested: "仅有建议，未发起接手", requested: "等待本人接手", accepted: "本人已接手", declined: "已退回待核实" };
const date = (value: string | null) => value ? new Date(value).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false }) : "尚未记录";
const inputStyle = "mt-1 block w-full rounded-lg border border-slate-300 bg-white p-2 text-sm";

export default function WhatsAppFollowup({ data, candidateLabel }: { data: WhatsAppWorklist; candidateLabel?: string }) {
  const router = useRouter();
  const [selected, setSelected] = useState(data.items[0]?.id);
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const row = data.items.find(item => item.id === selected) || data.items[0];
  if (!row) return null;
  const review = row.review;
  const stale = row.stale;
  async function send(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    const action = values.action as string;
    const body: Record<string, unknown> = { ...values, stamp: row.stamp };
    if (action === "request" || action === "progress") body.dueAt = values.dueAt ? new Date(String(values.dueAt)).toISOString() : null;
    if (action === "progress") {
      body.contactAt = values.contactAt ? new Date(String(values.contactAt)).toISOString() : null;
      body.channel = values.channel || null;
    }
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch("/api/whatsapp/reviews/" + row.id, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const result = await response.json();
      setNotice(response.ok ? "已保存回执。客户归属保持原状。" : result.message || result.error || "未保存，请刷新后核对");
      if (response.ok) router.refresh();
    } catch { setNotice("连接失败，请刷新后确认是否已保存，避免重复提交。"); }
    finally { setBusy(false); }
  }
  return <section className="my-5 rounded-2xl border border-slate-200 bg-slate-50 p-4 md:p-6">
    {candidateLabel && <p className="mb-4 rounded-lg bg-amber-100 p-3 text-sm font-medium text-amber-950">{candidateLabel} · 独立测试库；这里的回执仅用于候选演示</p>}
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div><p className="text-xs font-semibold uppercase tracking-widest text-[#553486]">WhatsApp × CRM · 第一期</p><h2 className="mt-1 text-2xl font-semibold text-slate-900">客户关联与接手核对</h2></div>
      <p className="text-sm text-slate-600">{data.items.length} 位可见客户 · {data.items.filter(item => !item.customerId).length} 位待关联 · {data.items.filter(item => item.review.handoff.state === "accepted").length} 位有本人回执</p>
    </div>
    <p className="mt-3 text-sm text-slate-600">业务判断与接手回执分别记录。聊天转交、归档和摘要更新都不会自动完成首联。</p>
    <div className="mt-5 grid gap-5 lg:grid-cols-[260px_minmax(0,1fr)]">
      <nav aria-label="本期客户" className="flex gap-2 overflow-x-auto lg:flex-col">
        {data.items.map(item => <button key={item.id} type="button" aria-pressed={row.id === item.id} onClick={() => { setSelected(item.id); setNotice(""); }}
          className={"min-w-52 rounded-xl border p-3 text-left lg:min-w-0 " + (row.id === item.id ? "border-[#422874] bg-[#f5f2fb]" : "border-slate-200 bg-white")}>
          <span className="block font-medium text-slate-900">{item.title}</span><span className="mt-1 block text-xs text-slate-600">{item.customerId ? "CRM #" + item.customerId : "待确认身份"} · {states[item.review.status]}</span>
        </button>)}
      </nav>
      <div key={row.id} className="min-w-0 rounded-xl border border-slate-200 bg-white p-4 md:p-5">
        <h3 className="text-xl font-semibold">{row.title}</h3>
        <p className="mt-2 text-sm">建议接手：{review.suggestedName} · <strong>{receipts[review.handoff.state]}</strong></p>
        <p className="mt-1 text-sm text-slate-600">档案归属：{row.customerId ? row.ownerName : "尚未建档"} · 当前事项：{states[review.status]}</p>
        <p className={"mt-3 rounded-lg p-2 text-xs " + (stale ? "bg-amber-50 text-amber-900" : "bg-slate-100 text-slate-600")}>证据截至 {date(review.sourceThrough)} · 审核于 {date(review.checkedAt)}（北京时间）{stale ? " · 快照已超过 24 小时，后续情况待复核" : " · 按本次快照判断"}</p>
        <div className="my-4 grid grid-cols-3 gap-2" role="tablist" aria-label="核对步骤">
          {["关联与原件", "摘要对照", "接手与结果"].map((label, index) => <button role="tab" aria-selected={step === index} key={label} onClick={() => setStep(index)} className={"rounded-lg border px-2 py-3 text-sm " + (step === index ? "border-[#422874] bg-[#422874] text-white" : "border-slate-200")}>{index + 1}. {label}</button>)}
        </div>
        {step === 0 && <div className="space-y-4">
          <p>{review.identity}</p>
          {row.customerHref && <Link className="text-[#422874] underline" href={row.customerHref}>查看现有 CRM 客户 #{row.customerId} ↗</Link>}
          <p className="rounded-lg bg-slate-50 p-3 text-sm">{review.scope}</p>
          <div className="space-y-2">{review.evidence.map(proof => <details key={proof.key} className="rounded-lg border border-slate-200 p-3">
            <summary className="cursor-pointer text-sm font-medium">{proof.channel} · {date(proof.at)} · {proof.label}</summary>
            <p className="mt-3 whitespace-pre-wrap break-words text-sm text-slate-700">{proof.text}</p><p className="mt-2 break-all text-xs text-slate-500">来源引用：{proof.key}</p>
          </details>)}</div>
          {row.proofs.length > 0 && <div className="flex flex-wrap gap-3 text-sm">{row.proofs.map(proof => <Link key={proof.href} href={proof.href} className="text-[#422874] underline">{proof.label} ↗</Link>)}</div>}
          {!row.customerId && row.canRequest && <details className="rounded-lg border border-amber-200 p-3"><summary>人工确认关联到现有档案</summary>
            <p className="my-2 text-sm text-slate-600">核实身份后填入档案编号及确认依据。不会按姓名、同公司或 LID 自动合并，也不会新建客户。</p>
            <form onSubmit={send} className="space-y-3"><input type="hidden" name="action" value="link" /><label className="block text-sm">已确认的 CRM 客户编号<input name="customerId" required pattern="[1-9][0-9]*" className={inputStyle} /></label>
              <label className="block text-sm">身份确认依据<textarea name="note" required maxLength={2000} className={inputStyle} /></label><button disabled={busy} className="rounded-lg bg-slate-900 px-4 py-2 text-sm text-white">确认关联</button></form>
          </details>}
        </div>}
        {step === 1 && <div className="space-y-4">
          <div className="rounded-lg border border-[#ddd6ef] bg-[#f5f2fb] p-4"><h4 className="font-semibold">本次核实结论</h4><p className="mt-2">{review.finding}</p><p className="mt-3 text-sm"><strong>下一步：</strong>{review.next}</p></div>
          <div className="rounded-lg border border-slate-200 p-4"><h4 className="font-semibold">原摘要（保留对照）</h4><p className="mt-2 text-sm">{review.previous.note || "尚无旧摘要"}</p><p className="mt-2 text-sm">{review.previous.next}</p></div>
          <p className="text-sm text-slate-600">需求：{row.need}</p><p className="text-xs text-slate-500">审核版本 {review.revision} · 原件保留，更新按同一线索键处理。</p>
        </div>}
        {step === 2 && <div className="space-y-4">
          <dl className="grid gap-2 rounded-lg bg-slate-50 p-3 text-sm"><div>接手人：{row.targetName}</div><div>请求时间：{date(review.handoff.requestedAt)}</div><div>本人回执：{date(review.handoff.respondedAt)}</div><div>处理期限：{date(review.dueAt)}</div><div>回执说明：{review.handoff.note || "暂无正式回执"}</div></dl>
          {review.progress && <div className="rounded-lg border p-3 text-sm"><p>处理记录：{review.progress.note}</p><p className="mt-2">依据：{review.progress.proof || "尚未补充结果依据"}</p><p className="mt-2">实际联系：{review.progress.channel || "未声明"} · {date(review.progress.contactAt)}</p></div>}
          {row.canRequest && review.handoff.state !== "accepted" && <form onSubmit={send} className="space-y-3">
            <h4 className="font-semibold">发起接手请求</h4><input type="hidden" name="action" value="request" />
            <label className="block text-sm">指定在岗业务员<select name="targetId" required defaultValue={review.suggestedUserId || ""} className={inputStyle}><option value="">请选择</option>{data.users.map(user => <option key={user.id} value={user.id}>{user.name}</option>)}</select></label>
            <label className="block text-sm">要处理的具体事项<textarea name="note" required maxLength={2000} defaultValue={review.next} className={inputStyle} /></label>
            <label className="block text-sm">处理期限（本机时区，可留空）<input type="datetime-local" name="dueAt" className={inputStyle} /></label>
            <button disabled={busy} className="rounded-lg bg-[#422874] px-4 py-2 text-sm text-white">请求本人确认接手</button><p className="text-xs text-slate-500">仅记录 CRM 内部请求；接手人通过本页查看。不发送消息，不改变客户归属或邮箱原件权限。</p>
          </form>}
          {row.canRespond && <form onSubmit={send} className="space-y-3"><h4 className="font-semibold">由你本人确认</h4><label className="block text-sm">处理方式<select name="action" className={inputStyle}><option value="accept">确认接手</option><option value="decline">退回并说明原因</option></select></label><label className="block text-sm">回执说明<textarea name="note" required maxLength={2000} className={inputStyle} /></label><button disabled={busy} className="rounded-lg bg-[#422874] px-4 py-2 text-sm text-white">保存本人回执</button></form>}
          {row.canProgress && <form onSubmit={send} className="space-y-3"><h4 className="font-semibold">补充处理结果</h4><input type="hidden" name="action" value="progress" />
            <label className="block text-sm">当前事项状态<select name="status" defaultValue={review.status} className={inputStyle}>{Object.entries(states).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
            <label className="block text-sm">处理说明与下一步<textarea name="note" required maxLength={2000} className={inputStyle} /></label>
            <label className="block text-sm">结果依据（已处理或实际联系时必填）<textarea name="proof" maxLength={2000} placeholder="原邮件编号、报价版本或客户确认内容" className={inputStyle} /></label>
            <div className="grid gap-3 md:grid-cols-2"><label className="block text-sm">实际联系渠道<select name="channel" className={inputStyle}><option value="">本次仅补充内部进展</option>{["WhatsApp", "邮件", "微信", "电话"].map(channel => <option key={channel}>{channel}</option>)}</select></label><label className="block text-sm">实际联系发生时间<input type="datetime-local" name="contactAt" className={inputStyle} /></label></div>
            <label className="block text-sm">下一步期限<input type="datetime-local" name="dueAt" className={inputStyle} /></label><button disabled={busy} className="rounded-lg bg-[#422874] px-4 py-2 text-sm text-white">保存处理结果</button>
          </form>}
          {!row.canRespond && !row.canProgress && <p className="text-sm text-slate-600">只有指定接手人本人能接受和提交处理结果；运营不能代签。</p>}
        </div>}
        {notice && <p role="status" className="mt-4 rounded-lg bg-amber-50 p-3 text-sm">{notice}</p>}
      </div>
    </div>
  </section>;
}
