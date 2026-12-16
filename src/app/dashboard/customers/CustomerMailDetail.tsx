import { marketName } from "@/lib/customers/markets";
import Link from "next/link";
import { proofLink, type readMailProfile } from "@/lib/customer-mail/query";
import type { Dossier, Proof, ReviewBox } from "@/lib/customer-mail/types";
import { withMailReturn } from "@/lib/customer-mail/original-navigation";

const day = (value: string | number) => new Date(value).toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai" });

type Profile = NonNullable<Awaited<ReturnType<typeof readMailProfile>>>;

function Proofs({ proofs, boxes }: { proofs: Proof[]; boxes: ReviewBox[] }) {
  return (
    <>
      {proofs.map((proof, index) => {
        const href = proofLink(proof, boxes);
        const ref = proof.refs.find((item) => boxes.some((box) => box.id === item.box)) ?? proof.refs[0];
        return (
          <span key={`${ref.source}-${ref.id}-${index}`} className="mr-3 inline-block text-sm text-gray-500">
            {day(proof.at)}{" "}
            {href ? (
              <Link prefetch={false} href={href}>
                原件 #{ref.id}
              </Link>
            ) : (
              `原件 #${ref.id}（业务员邮箱留存）`
            )}
          </span>
        );
      })}
    </>
  );
}

function Summary({ dossier, item }: { dossier: Dossier; item: Profile["item"] }) {
  if (!dossier.hasBusiness) return <p>其他往来，尚无可归属的客户询盘、人工转交或在办项目依据。</p>;
  const business = dossier.business;
  return (
    <dl className="grid gap-3 sm:grid-cols-2">
      <div>
        <dt className="text-sm text-gray-500">客户要什么</dt>
        <dd>{item.need || "需求待确认"}</dd>
      </div>
      <div>
        <dt className="text-sm text-gray-500">谁在跟</dt>
        <dd>
          {item.handler}
          {item.historical.length > 0 && (
            <small className="ml-2 text-gray-500">历史经办 {item.historical.join("、")}</small>
          )}
        </dd>
      </div>
      <div>
        <dt className="text-sm text-gray-500">聊到哪</dt>
        <dd>
          {business.last ? `${day(business.last.at)} · ${business.last.label}` : "暂无可核对的直接邮件"} ·{" "}
          {business.follow}
        </dd>
      </div>
      <div>
        <dt className="text-sm text-gray-500">下一步</dt>
        <dd>{item.nextAction || "—"}</dd>
      </div>
    </dl>
  );
}

export default function CustomerMailDetail({ detail }: { detail: Profile }) {
  const { item, boxes, dossiers } = detail;
  const dossier = dossiers[0];
  const peers = [...new Set(dossiers.flatMap((d) => d.peers))];
  const contacts = [...new Set([item.contact, ...dossiers.flatMap((d) => d.contacts)].filter(Boolean))];
  const pageHref = (value: number) => "/dashboard/customers/" + item.key + "?ep=" + value;

  return (
    <section aria-label="客户邮件档案" className="space-y-4 [overflow-wrap:anywhere]">
      <Link href="/dashboard/customers?follow=全部">← 返回客户列表</Link>
      <article className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
        <h1 className="mb-2 text-2xl font-semibold">{item.title}</h1>
        <p className="text-gray-600">
          {[item.companyPending ? "公司待核实" : "", item.contact === item.email ? "" : item.contact, item.email].filter(Boolean).join(" · ")}
        </p>
        {item.ambiguous && (
          <p>
            关联待核实 · 此邮箱匹配多份登记档案。
            {detail.candidates.map((id) => (
              <Link className="ml-2" key={id} href={"/dashboard/customers/" + id}>
                登记档案 #{id}
              </Link>
            ))}
          </p>
        )}
        <div className="mt-4">
          <Summary dossier={dossier} item={item} />
        </div>
        <p className="mt-3 text-sm text-gray-600">
          成交状态　{item.commercial}　·　跟进状态　{item.progress}
        </p>
        <details className="mt-4">
          <summary className="cursor-pointer font-medium">联系人、来源与交接依据</summary>
          <p>联系人　{contacts.join("、") || "待确认"}</p>
          <p>往来邮箱　{peers.join("、")}</p>
          {dossier.intake && (
            <div className="mt-3">
              <p>
                建档依据　{dossier.intake.reason} <Proofs proofs={[dossier.intake.proof]} boxes={boxes} />
              </p>
              <p>
                项目　{dossier.intake.project || "待核实"} · 需求类型　{dossier.intake.needType}
              </p>
            </div>
          )}
          <p>往来来源　{detail.sources.join("、") || "邮箱往来记录"}</p>
          {item.country && <p>档案国家或地区　{marketName(item.country)}</p>}
          <p>来信所述国家或地区　{detail.countries.join("、") || "待核实"}</p>
          <p>机构　{[dossier.organization.type, dossier.organization.role, dossier.organization.buyer].join(" · ")}</p>
          <p>待补信息　{dossier.missing.join("、") || "当前展示字段均有依据"}</p>
          <p>{dossier.business.handlerBasis}</p>
          <p>{dossier.organization.basis || dossier.organization.missingReason}</p>
          <Proofs proofs={dossier.organization.proofs} boxes={boxes} />
          <Proofs proofs={dossier.business.pair} boxes={boxes} />
        </details>
      </article>

      <article id="customer-mail-timeline" className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
        <h2 className="mb-4 text-xl font-semibold">完整往来时间线 · {detail.count} 封去重邮件</h2>
        <ol className="space-y-4">
          {detail.timeline.map((item) => (
            <li key={item.key} className="border-l-2 border-[#d9ceef] pl-4">
              <strong>
                {day(item.at)} · {item.labels.join("、")}
              </strong>
              {item.occurrence && <small className="ml-2 text-gray-500">{item.occurrence}</small>}
              {item.excerpt && <p className="my-1 whitespace-pre-wrap">{item.excerpt}</p>}
              {item.refs.map(({ ref, href }) => (
                <span key={`${ref.source}-${ref.id}`} className="mr-3 text-sm">
                  {href ? (
                    <Link prefetch={false} href={withMailReturn(href, pageHref(detail.page) + "#customer-mail-timeline")}>
                      {ref.source === "archive" ? "归档" : "收件"}原件 #{ref.id}
                    </Link>
                  ) : (
                    `邮箱留存原件 #${ref.id}`
                  )}
                </span>
              ))}
            </li>
          ))}
        </ol>
        <nav className="mt-5 flex items-center gap-4" aria-label="时间线分页">
          {detail.page > 1 && <Link href={pageHref(detail.page - 1)}>较早邮件</Link>}
          <span>
            第 {detail.page} / {detail.pages} 页
          </span>
          {detail.page < detail.pages && <Link href={pageHref(detail.page + 1)}>较晚邮件</Link>}
        </nav>
      </article>
    </section>
  );
}
