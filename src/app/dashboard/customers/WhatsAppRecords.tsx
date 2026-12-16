import Link from "next/link";
import { reviewedWhatsApp } from "@/lib/customer-mail/whatsapp";

type Rows = Awaited<ReturnType<typeof reviewedWhatsApp>>;
const day = (at: string) => new Date(at).toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai" });

export function WhatsAppEvidence({ rows }: { rows: Rows }) {
  return rows.map(r => <section key={r.id} id={"whatsapp-" + r.id} className="my-5 scroll-mt-5 rounded-xl border border-gray-200 bg-white p-5">
    <h2 className="font-semibold">WhatsApp 询盘 · {day(r.at)}</h2>
    <p className="mt-2">{r.title} · {r.historical ? "历史询盘，已说明不承接" : r.mailStatus}</p>
    <p className="mt-2">{r.need}</p><p className="mt-2">{r.next}</p>
    <p className="my-2 text-sm text-gray-600">{r.mailStatus} · {r.note}</p>
    {r.phaseOne && <p className="my-2 rounded-lg bg-[#f5f2fb] p-3 text-sm">本期复核：{r.phaseOne.finding}<br />下一步：{r.phaseOne.next}<br /><Link href="/dashboard/customers?view=whatsapp" className="underline">查看摘要对照与接手回执 ↗</Link></p>}
    {r.proofs.map(p => <Link className="mr-4 underline" key={p.href} href={p.href}>{p.label} ↗</Link>)}
    <details className="mt-3"><summary className="cursor-pointer">查看 WhatsApp 对话依据（{r.originals.length}）</summary>
      {r.originals.map((o,i) => <p className="mt-2 whitespace-pre-wrap break-words border-l-2 pl-3 text-sm" key={i}>{o}</p>)}</details>
  </section>);
}

export function WhatsAppDirectory({ rows }: { rows: Rows }) {
  const sections = ["本次仅见 WhatsApp", "邮件关联待核实", "已核到客户直接来信", "已核到网站或平台通知"];
  return <section className="space-y-5">
    <Link href="/dashboard/customers?view=board">← 全部客户档案</Link>
    <h1 className="text-2xl font-semibold">WhatsApp 客户与邮件核对</h1>
    <p>核对截至本次备份与本机已入库的邮件。网站表单通知、平台站内信和客户直接来信分别注明。</p>
    {sections.map(s => {
      const group = rows.filter(r => r.mailStatus === s);
      return <section key={s} className="rounded-xl border border-gray-200 bg-white p-5">
        <h2 className="font-semibold">{s} · {group.length}</h2>
        <ul className="divide-y divide-gray-100">{group.map(r => <li key={r.id} className="py-3">
          <Link className="underline" href={r.href}>{r.title}</Link>　<small>{day(r.at)}{r.historical && " · 已说明不承接"}</small>
          <p className="text-sm">{r.note}</p>
        </li>)}</ul>
      </section>;
    })}
  </section>;
}
