import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getUserFromCookie } from "@/lib/auth";
import { getTeamUserContext } from "@/lib/team-permissions";
import { prepareHandoff } from "@/lib/customer-mail/dossier-handoff";
import styles from "../handoff.module.css";
import HandoffForm from "../HandoffForm";
const time = (value: string | Date) => new Date(value).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });

export default async function Page({
  params, searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ mailPage?: string; followPage?: string }>;
}) {
  const { id } = await params;
  const user = await getUserFromCookie();
  if (!user) redirect("/login");
  const ctx = await getTeamUserContext(user);
  if (!ctx?.isCompanyManager || !/^[a-f0-9]{24,64}$/.test(id)) notFound();
  const { mailPage, followPage } = await searchParams;
  const proposal = await prepareHandoff(ctx, id, mailPage, followPage);
  if (!proposal)
    return (
      <section>
        <h1>暂不能交接这份邮件档案</h1>
        <p>请核对原件权限，或在档案整理完成后重试。</p>
        <Link href="/dashboard/followups">返回看板</Link>
      </section>
    );
  const {profile, contacts, followups, timeline, sales, stamp, previousOwner, previousReceipt, customerId, dossierId} = proposal;
  const pager = (mail: number, follow: number) => "?mailPage=" + mail + "&followPage=" + follow;
  const history = proposal.followPage;
  return (
    <section className={styles.page}>
      <Link className={styles.back} href="/dashboard/followups?queue=former">← 返回交接清单</Link>
      <header className={styles.hero}>
        <p className={styles.context}>客户交接{customerId && " · 登记客户 #" + customerId}</p>
        <h1>{proposal.title}</h1>
        <p>核对客户资料和往来记录，再为这位客户指定接手人。</p>
        {proposal.need && <p><strong>询盘需求</strong> · {proposal.need}</p>}
        <div className={styles.actions}>
          <Link href={proposal.original} target="_blank">查看建档原件 ↗</Link>
          {proposal.candidates.map(c => <Link key={c.id} href={"/dashboard/customers/" + c.id}>
            打开登记档案 #{c.id}
          </Link>)}
        </div>
      </header>
      <nav className={styles.jump} aria-label="本页导航">
        <a href="#profile">客户资料</a><a href="#mail">邮件往来</a>
        <a href="#followups">人工跟进</a><a href="#handoff">指定接手人 ↓</a>
      </nav>
      <div className={styles.columns}>
      <div className={styles.records}>
      <section id="profile" className={styles.panel}>
        <h2>客户资料</h2>
        <dl className={styles.profile}>
          {Object.entries({
            往来邮箱: proposal.peers.join("、"),
            历史经办: proposal.historical.join("、"),
            公司: profile?.companyName || proposal.identifiedCompany,
            联系人: profile?.contactName || proposal.mailContacts.join("、"),
            国家及城市: [profile?.country, profile?.city].filter(Boolean).join(" · "),
            登记邮箱: profile?.email, 电话: profile?.phone, WhatsApp: profile?.whatsapp,
            网站: profile?.website, 来源渠道: profile?.sourceChannel, 意向产品: profile?.interestedProduct,
            登记跟进状态: profile?.followupStatus, 下一步计划: profile?.nextAction,
            下次跟进: profile?.nextFollowupAt && time(profile.nextFollowupAt), 客户备注: profile?.remark,
          }).filter(([,value]) => value).map(([label,value]) =>
            <div key={label}><dt className="text-sm text-gray-500">{label}</dt><dd className="whitespace-pre-wrap break-words">{value}</dd></div>
          )}
        </dl>
        {!profile && <p className="mt-2 text-sm">尚无可唯一引用的登记资料，以下按本份邮件档案核对。</p>}
        {contacts.length > 0 && <><h3>登记联系人</h3><ul className={styles.contacts}>{contacts.map((c,i) => <li key={i} className="break-words">
          {[c.name,c.position,c.email,c.phone,c.whatsapp && "WhatsApp " + c.whatsapp].filter(Boolean).join(" · ")}
        </li>)}</ul></>}
      </section>
      <section id="mail" className={styles.panel}>
        <h2 className="text-lg font-semibold">询盘与邮件往来</h2>
        <p className={styles.meta}>建档依据日期 {time(proposal.intakeAt)} · 北京时间</p>
        {timeline?.count ? <ol className={styles.events}>{timeline.timeline.map(event => {
          const href = event.refs.find(ref => ref.href)?.href;
          return <li key={event.key} className="py-3">
            <time>{time(event.at)}</time> · {event.labels.join("、")}
            {event.topic && <p className="font-medium break-words">{event.topic}</p>}
            {event.excerpt && <p className="my-1 whitespace-pre-wrap break-words">{event.excerpt}</p>}
            {href && <Link href={href} target="_blank">查看往来原件 ↗</Link>}
          </li>;
        })}</ol> : <p className={styles.empty}>{timeline ? "本档案暂无可查看的邮件往来。" : "邮件索引正在准备，请稍后刷新。"}</p>}
        {timeline && timeline.pages > 1 && <nav aria-label="邮件往来分页" className="flex gap-4">
          {timeline.page > 1 && <Link href={pager(timeline.page-1, history.page)}>上一页</Link>}
          <span>{timeline.page} / {timeline.pages} 页 · 共 {timeline.count} 条</span>
          {timeline.page < timeline.pages && <Link href={pager(timeline.page+1, history.page)}>下一页</Link>}
        </nav>}
      </section>
      <section id="followups" className={styles.panel}>
        <h2 className="text-lg font-semibold">人工跟进记录</h2>
        {followups.length > 0 ? <ol className={styles.events}>{followups.map(f => <li key={String(f.id)} className="py-3">
          <p>{time(f.followupAt)} · {f.followupMethod || "人工跟进"}</p>
          {f.content && <p className="whitespace-pre-wrap break-words">{f.content}</p>}
          {f.customerFeedback && <p>客户反馈 · {f.customerFeedback}</p>}
          {f.followupResult && <p>跟进结果 · {f.followupResult}</p>}
          {f.nextFollowupAt && <p>下次跟进 · {time(f.nextFollowupAt)}</p>}
        </li>)}</ol> : <p className={styles.empty}>{profile ? "该登记客户暂无人工跟进记录。" : "未关联唯一的登记客户，无法列出人工跟进记录。"}</p>}
        {history.pages > 1 && <nav aria-label="人工跟进分页" className="flex gap-4">
          {history.page > 1 && <Link href={pager(timeline?.page ?? 1, history.page-1)}>上一页</Link>}
          <span>{history.page} / {history.pages} 页 · 共 {history.total} 条</span>
          {history.page < history.pages && <Link href={pager(timeline?.page ?? 1, history.page+1)}>下一页</Link>}
        </nav>}
      </section>
      </div>
      <aside className={styles.rail} id="handoff" aria-label="指定接手人">
      <h2>指定接手人</h2>
      {proposal.completed ? (
        <Link href="/dashboard/followups/handoffs">已指定，查看交接回执</Link>
      ) : proposal.ambiguous ? (
        <p>同一邮箱匹配多份登记，请先核实上述客户的联系人。</p>
      ) : proposal.nonAssignableCustomer ? (
        <p>该登记属于公海或测试数据，请先核实登记类别与归属。</p>
      ) : (
        <>
          <p className={styles.hint}>
            {proposal.customerId
              ? "当前登记负责人 · " +
                (proposal.ownerName || proposal.previousOwner)
              : "当前无匹配登记。确认后系统将以这些邮箱建立一份客户档案。"}
          </p>
          <HandoffForm proposal={{sales, stamp, previousOwner, previousReceipt, customerId, dossierId}} />
        </>
      )}
      </aside>
      </div>
    </section>
  );
}
