import Link from "next/link";
import type { VerifiedSale } from "@/lib/customer-mail/reviewed-sales";
import s from "./dossiers.module.css";

export default function SaleDetail({ sale }: { sale: VerifiedSale }) {
  return <article className={s.saleDetail} aria-label="成交核对档案">
    <header><div className={s.saleKicker}>{sale.result === "won" ? "已核成交" : "交易主体待核实"}</div>
      <h2>{sale.company || sale.contact || sale.oldLabel}</h2></header>
    <dl>{[
      ["公司名称", sale.company || "原件未披露公司全称"], ["联系人", sale.contact || "原件未具名"],
      ["国家或地区", sale.country || "待核实"], ["项目角色", sale.role],
      ["产品与项目", sale.project], ["成交依据", sale.outcome], ["尚待确认", sale.limits], ...(sale.oldLabel ? [["旧看板记录", sale.oldLabel + (sale.oldStatus ? " · " + sale.oldStatus : "")]] : []),
    ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    <h3>依据原件</h3><ul>{sale.proofs.map(ref => <li key={ref.id}>
      <Link prefetch={false} href={"/dashboard/mail/archive?id=" + ref.id}>{ref.label}</Link>
      <time dateTime={ref.at}>{new Date(ref.at).toLocaleDateString("zh-CN", {timeZone:"Asia/Shanghai"})}</time>
    </li>)}</ul>
  </article>;
}
