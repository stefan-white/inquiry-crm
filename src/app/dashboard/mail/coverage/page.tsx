import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getUserFromCookie } from "@/lib/auth";
import { coverageLabels, readInboxCoverage, coverageNotices } from "@/lib/customer-mail/inbox-coverage";
import { readInboxAlternatives } from "@/lib/customer-mail/inbox-alternatives";
import { folderComparisonLabels } from "@/lib/customer-mail/folder-body";
import { prisma } from "@/lib/prisma";
import { formatMailTime, withMailReturn } from "@/lib/customer-mail/original-navigation";
import { getTeamUserContext } from "@/lib/team-permissions";

const path="/dashboard/mail/coverage";
const size=20;
const styles="text-[#422874] underline underline-offset-4";
const tab="rounded-md border border-[#422874]/20 px-3 py-2 text-sm text-[#422874] aria-[current=page]:bg-[#422874] aria-[current=page]:text-white";
type Params=Promise<{account?:string;reason?:string;page?:string}>;

export default async function InboxCoverage({searchParams}:{searchParams:Params}) {
  const session=await getUserFromCookie();
  const context=session && await getTeamUserContext(session);
  if(!context)redirect("/login");
  const {account="",reason="",page="1"}=await searchParams;
  if(typeof account!=="string" || typeof reason!=="string" || typeof page!=="string" ||
    (reason && !["separate","verified","counterpart","folders","notices","inspect"].includes(reason) && !Object.hasOwn(coverageLabels,reason)) || !/^[1-9]\d{0,7}$/.test(page))notFound();
  const rows=await readInboxCoverage(context.userId);
  const boxes=new Map(rows.map(row=>[String(row.box),row.email]));
  if(account && !boxes.has(account))notFound();
  const scoped=rows.filter(row=>!account||String(row.box)===account);
  const variants=scoped.filter(row=>row.reason==="variant");
  const grouped=variants.filter(row=>row.grouped===true).length;
  const separate=variants.filter(row=>row.grouped===false);
  const verified=variants.filter(row=>row.verified);
  const missing=scoped.filter(row=>row.reason==="missing");
  const notices=await coverageNotices(context.userId,missing.map(r=>r.id));
  const inspect=missing.filter(r=>notices.get(r.id)?.inspect);
  const alternatives=await readInboxAlternatives(prisma,context.userId,missing.map(row=>row.id));
  const counterparts=missing.filter(row=>alternatives.get(row.id)?.counterpart);
  const folders=missing.filter(row=>alternatives.get(row.id)?.folders.length);
  const selected=reason==="inspect"?inspect:reason==="notices"?missing.filter(r=>notices.has(r.id)):
    reason==="counterpart" ? counterparts : reason==="folders" ? folders :
    reason==="separate" ? separate : reason==="verified" ? verified : scoped.filter(row=>!reason||row.reason===reason);
  const pages=Math.max(1,Math.ceil(selected.length/size));
  const current=Math.min(pages,Number(page));
  const url=(box:string,filter:string,n=1)=>path+"?"+new URLSearchParams({account:box,reason:filter,page:String(n)});
  return <main className="mx-auto max-w-4xl space-y-4">
    <nav className="flex flex-wrap gap-4 text-sm">
      <Link className={styles} href={context.isCompanyManager?"/dashboard/operations/customer-ownership":"/dashboard?view=forwards"}>返回{context.isCompanyManager?"历史客户归属核对":"运营转发"}</Link>
      <Link className={styles} href="/dashboard/mail/archive">历史邮件</Link>
    </nav>
    <h1 className="text-2xl font-semibold text-[#422874]">收件归档核对</h1>
    <p className="border-l-2 border-[#EE9000] pl-3 text-sm">按当前账号可见的邮箱、收件箱有效期和 UID 对照收件记录与归档。缺归档的邮件仍可查看收件原件。这里的数量按待核记录统计，不计为新增询盘。</p>
    <nav aria-label="核对邮箱" className="flex flex-wrap gap-2">
      <Link className={tab} aria-current={!account?"page":undefined} href={url("","")} prefetch={false}>全部邮箱</Link>
      {[...boxes].map(([id,email])=><Link key={id} className={tab} aria-current={id===account?"page":undefined} href={url(id,"")} prefetch={false}>{email}</Link>)}
    </nav>
    <nav aria-label="差异类型" className="flex flex-wrap gap-2">
      {[["","全部"],...Object.entries(coverageLabels)].map(([key,label])=><Link key={key} prefetch={false}
        aria-current={reason===key?"page":undefined} className={tab} href={url(account,key)}>
        {label} {key?scoped.filter(row=>row.reason===key).length:scoped.length}</Link>)}
    </nav>
    {notices.size>0 && <section aria-label="通知核对" className="space-y-2 rounded-lg border-l-4 border-[#422874] bg-white p-4 text-sm">
      <h2 className="font-semibold text-[#422874]">通知核对</h2>
      <p>按现有收件内容提示下一步。通知仍保留在归档缺口中，站内消息需查看原始留言后再判断。</p>
      <nav className="flex flex-wrap gap-2">
        <Link prefetch={false} className={tab} aria-current={reason==="inspect"?"page":undefined} href={url(account,"inspect")}>需进一步核实 {inspect.length} 条</Link>
        <Link prefetch={false} className={tab} aria-current={reason==="notices"?"page":undefined} href={url(account,"notices")}>全部通知 {notices.size} 条</Link>
      </nav>
    </section>}
    {alternatives.size>0 && <section aria-label="缺收件归档的其他证据" className="space-y-2 rounded-lg border-l-4 border-[#EE9000] bg-white p-4 text-sm">
      <h2 className="font-semibold text-[#422874]">缺收件归档的其他证据</h2>
      <p>当前 {missing.length} 条缺收件归档中，{alternatives.size} 条有其他记录可核对。以下两类可能重叠。其他文件夹的副本保留在原位置，收件箱缺口仍单列。副本附件数和文件夹时间不能证明原收件的附件完整或实际到达时间。</p>
      <nav aria-label="查看其他证据" className="flex flex-wrap gap-2">
        {counterparts.length>0 && <Link className={tab} aria-current={reason==="counterpart"?"page":undefined}
          href={url(account,"counterpart")} prefetch={false}>同邮箱另一绑定有收件归档 {counterparts.length} 条</Link>}
        {folders.length>0 && <Link className={tab} aria-current={reason==="folders"?"page":undefined}
          href={url(account,"folders")} prefetch={false}>本人可查的其他文件夹 {folders.length} 条</Link>}
      </nav>
    </section>}
    {variants.length>0 && <section className="space-y-2 rounded-lg border-l-4 border-[#EE9000] bg-white p-4 text-sm">
      <h2 className="font-semibold text-[#422874]">历史档案中的标识差异</h2>
      <p>同一邮箱和 UID 下，邮件标识相差一对尖括号。历史档案按邮件计数，两条收件记录和归档原件均保留。附件仍需单独核对。</p>
      <div className="flex flex-wrap items-center gap-3">
        <Link className={styles} href={url(account,"variant")} prefetch={false}>查看全部 {variants.length} 组</Link>
        <span>合计一封 {grouped} 组</span>
        {verified.length>0 && <Link className={tab} aria-current={reason==="verified"?"page":undefined}
          href={url(account,"verified")} prefetch={false}>原信核实乱码 {verified.length} 组</Link>}
        {separate.length>0 && <Link className={tab} aria-current={reason==="separate"?"page":undefined}
          href={url(account,"separate")} prefetch={false}>仍分开统计 {separate.length} 组</Link>}
        {variants.length>grouped+separate.length && <span>等待档案更新 {variants.length-grouped-separate.length} 组</span>}
      </div>
    </section>}
    <p className="text-sm">共 {selected.length} 条 · 第 {current} / {pages} 页 · 北京时间</p>
    <ul className="divide-y rounded-lg border bg-white px-4">{selected.slice((current-1)*size,current*size).map(row=>{
      const id=String(row.id),anchor="inbox-check-"+id;
      const back=url(account,reason,current)+"#"+anchor;
      const alternative=alternatives.get(row.id);
      const notice=notices.get(row.id);
      const inbox=(value:bigint)=>withMailReturn("/dashboard/mail/evidence?"+new URLSearchParams({
        source:"inbox",account:String(row.box),generation:String(row.generation),id:String(value)}),back);
      return <li id={anchor} key={id} className="scroll-mt-16 space-y-2 py-4 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <strong className="rounded bg-[#422874]/10 px-2 py-1 text-[#422874]">{coverageLabels[row.reason]}</strong>
          <span>{row.email}</span><time dateTime={row.at.toISOString()}>{formatMailTime(row.at)}</time>
        </div>
        <h2 className="break-all font-medium">{row.title||"无主题"}</h2>
        {notice&&<p className="break-words"><strong className="text-[#422874]">{notice.category}</strong> · {notice.reason}{notice.action}</p>}
        {alternative?.counterpart && <p className="text-[#422874]">同邮箱另一绑定留有对应收件归档，UID、收发信息和正文一致。下方只提供当前账号的原件。</p>}
        {alternative?.folders.map(copy=><p key={String(copy.archive)} className="flex flex-wrap gap-2">
          <Link prefetch={false} className={styles} href={withMailReturn("/dashboard/mail/archive?id="+copy.archive,back)}>
            {copy.kind==="trash"?"已删除":copy.kind==="junk"?"垃圾邮件":copy.kind==="archive"?"归档文件夹":"自建文件夹"}副本 #{String(copy.archive)}
          </Link>
          <span>{folderComparisonLabels[copy.comparison]}</span>
          <span className="text-xs text-gray-600">{copy.attachments===null?"副本附件数待核":`副本附件 ${copy.attachments} 项（含内嵌图片）`}</span>
        </p>)}
        {row.twin && <p className="text-sm">{row.verified ?
          "档案已按原信核实，合计一封。收件副本中有乱码，可查看正文完整的收件和归档。" : row.grouped===null ? "等待档案更新" :
          row.grouped ? "历史档案合计一封，保留三份来源。" : "仍分开统计，请核对正文、收发方和附件。"}</p>}
        <div className="flex flex-wrap gap-x-5 gap-y-2">
          <Link className={styles} prefetch={false} href={inbox(row.id)}>{row.verified?"乱码副本":"收件原件"} #{id}</Link>
          {row.twin && <Link className={styles} prefetch={false} href={inbox(row.twin)}>{row.verified?"正文完整的收件":"同 UID 收件"} #{String(row.twin)}</Link>}
          {row.archive && <Link className={styles} prefetch={false} href={withMailReturn("/dashboard/mail/archive?id="+row.archive,back)}>核对归档 #{String(row.archive)}</Link>}
        </div>
      </li>;
    })}</ul>
    <nav aria-label="核对分页" className="flex gap-5">
      {current>1 && <Link prefetch={false} className={styles} href={url(account,reason,current-1)}>上一页</Link>}
      {current<pages && <Link prefetch={false} className={styles} href={url(account,reason,current+1)}>下一页</Link>}
    </nav>
  </main>;
}
