import Link from "next/link";
import { bodyText } from "@/lib/customer-mail/original-evidence";
import { notFound, redirect } from "next/navigation";
import { getUserFromCookie } from "@/lib/auth";
import { formatMailTime, mailReturnPath, withMailReturn } from "@/lib/customer-mail/original-navigation";
import { noticeGuidance } from "@/lib/customer-mail/notice-guidance";
import { readRecallContext } from "@/lib/customer-mail/recall-context";
import { readMailSupplementReview } from "@/lib/customer-mail/first-contact";
import { prisma } from "@/lib/prisma";
import { getTeamUserContext } from "@/lib/team-permissions";
import MailEvidenceFacts from "@/components/MailEvidenceFacts";
import MailReturn from "@/components/MailReturn";
import MailReader from "@/components/MailReader";
import LinkMailSupplement from "./LinkMailSupplement";
const route = "/dashboard/mail/archive";
const labels: Record<string, string> = {
  inbox: "收件箱",
  sent: "已发送",
  drafts: "草稿",
  trash: "已删除",
  junk: "垃圾邮件",
  custom: "自建文件夹",
  archive: "归档",
};
type Params = Promise<Record<string, string | string[] | undefined>>;
function value(v: string | string[] | undefined) {
  return typeof v === "string" ? v : "";
}
export default async function Archive({
  searchParams,
}: {
  searchParams: Params;
}) {
  const session = await getUserFromCookie();
  if (!session) redirect("/login");
  const userId = BigInt(session.userId);
  const qs = await searchParams,
    boxes = await prisma.mailAccount.findMany({
      where: { userId, deletedAt: null },
      orderBy: { id: "asc" },
      select: { id: true, email: true, archiveGeneration: true },
    });
  const account = value(qs.account),
    kind = value(qs.kind),
    query = value(qs.q).trim().slice(0, 100);
  const chosen = boxes.filter((b) => !account || String(b.id) === account);
  const scope = {
    userId,
    OR: chosen.map((b) => ({ accountId: b.id, version: b.archiveGeneration })),
  };
  const where = {
    ...scope,
    ...(Object.hasOwn(labels, kind) ? { kind } : {}),
    ...(query ? { subject: { contains: query } } : {}),
  };
  const link = (p: number, id?: bigint) =>
    route +
    "?" +
    new URLSearchParams({
      account,
      kind,
      q: query,
      page: String(p),
      ...(id ? { id: String(id) } : {}),
    });
  const selected = value(qs.id);
  if (qs.id !== undefined) {
    if (!/^[1-9]\d{0,19}$/.test(selected) || BigInt(selected) > BigInt("18446744073709551615")) notFound();
    const detail = await prisma.mailFolderMessage.findFirst({
      where: { ...where, id: BigInt(selected) },
      select: {
        accountId:true,version:true,
        subject: true,
        sender: true,
        kind: true,
        recipients: true,
        text: true,
        html: true,
        occurredAt: true,
        folder: true,
        mailboxAt: true,
        dateHeader: true,
        attachmentCount: true,
        attachmentDetails: true,
      },
    });
    if (!detail) notFound();
    const notice=detail.kind==="inbox"?noticeGuidance({fromAddress:detail.sender,subject:detail.subject,textContent:detail.text}):null;
    const recall=notice?.rule==="recall_result"?await readRecallContext(prisma,userId,detail):null;
    const context = detail.kind === "inbox" ? await getTeamUserContext(session) : null;
    const review = context?.isCompanyManager ? await readMailSupplementReview(userId, BigInt(selected)) : null;
    const body = bodyText(detail.text, detail.html);
    const back = mailReturnPath(value(qs.returnTo));
    const source=link(Math.max(1,Number.parseInt(value(qs.page))||1),BigInt(selected));
    const related=(id:bigint)=>withMailReturn(route+"?id="+id,back?withMailReturn(source,back):source);
    return (
      <main className="mx-auto max-w-4xl">
        <section aria-label="邮件正文" className="rounded-xl bg-white p-5">
          <MailReturn href={back ?? link(Math.max(1, Number.parseInt(value(qs.page)) || 1))}
            label={back ? "返回来源" : "返回历史邮件"} />
          <h1 className="mt-4 text-xl font-semibold">{detail.subject || "无主题"}</h1>
          {notice&&<aside className="my-3 space-y-2 border-l-4 border-[#EE9000] bg-gray-50 p-4 text-sm">
            <strong className="text-[#422874]">{notice.category}</strong>
            <p>{notice.reason}{notice.action}</p>
            {recall&&<>
              <p>同邮箱前后十分钟内有相同主题的发件，回执所列地址在其中是{recall.copied?"抄送人":"收件人"}。请核对原文，回执未指明发件编号。</p>
              <div className="flex flex-wrap gap-4 text-[#422874] underline">
                <Link prefetch={false} href={related(recall.prior)}>查看此前发件 #{String(recall.prior)}</Link>
                {recall.after&&<Link prefetch={false} href={related(recall.after)}>查看随后转给他人的相同正文 #{String(recall.after)}</Link>}
              </div>
            </>}
          </aside>}
          <p className="my-2 break-all">
            <time dateTime={detail.occurredAt.toISOString()}>{formatMailTime(detail.occurredAt)} 北京时间</time> · {detail.sender} · {detail.folder}
          </p>
          <p className="break-all">
            收件人：
            {((detail.recipients as { to?: { address: string }[] })?.to ?? [])
              .map((v) => v.address)
              .join("、") || "未提供"}
          </p>
          {!!(detail.recipients as { cc?: { address: string }[] })?.cc?.length && (
            <p className="break-all">抄送：{(detail.recipients as { cc: { address: string }[] }).cc.map(v => v.address).join("、")}</p>
          )}
          <MailEvidenceFacts mailboxAt={detail.mailboxAt} dateHeader={detail.dateHeader}
            attachmentCount={detail.attachmentCount} attachmentDetails={detail.attachmentDetails} />
          <MailReader reference={{ source: "archive", id: selected, account: String(detail.accountId), generation: detail.version }}
            body={body} />
          {review?.state === "linked" && <section aria-label="采购补充邮件" className="mt-4 border-t border-purple-100 pt-4">
            <Link className="font-semibold text-[#422874]" href={`/dashboard/followups/first-contact?task=${review.taskId}`}>
              已关联首联任务 #{String(review.taskId)}
            </Link>
            {review.evidence && <p className="mt-1 break-words">{review.evidence}</p>}
            {review.confirmedAt && <p className="text-sm text-gray-600">确认时间 {formatMailTime(review.confirmedAt)} 北京时间</p>}
          </section>}
          {review?.state === "review" && review.candidates.length > 0 && <LinkMailSupplement
            archiveId={selected}
            candidates={review.candidates.map(task => ({
              id: String(task.id), label: `#${task.id} · ${formatMailTime(task.at)} · ${task.subject || "无主题"}`,
            }))}
          />}
        </section>
      </main>
    );
  }
  const total = await prisma.mailFolderMessage.count({ where }),
    size = 25;
  const page = Math.min(
    Math.max(1, Number.parseInt(value(qs.page)) || 1),
    Math.max(1, Math.ceil(total / size)),
  );
  const rows = await prisma.mailFolderMessage.findMany({
    where,
    skip: (page - 1) * size,
    take: size,
    orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
    select: {
      id: true,
      accountId: true,
      folder: true,
      kind: true,
      subject: true,
      occurredAt: true,
    },
  });
  return (
    <main className="mx-auto max-w-6xl space-y-5">
      <Link href="/dashboard/mail/settings">← 邮箱设置</Link>
      <h1 className="text-2xl font-semibold">历史邮件</h1>
      <Link className="text-[#422874] underline" prefetch={false} href="/dashboard/mail/coverage">收件归档核对</Link>
      <p>
        按邮箱和原文件夹查看全量同步时的邮件。正文仅自己可见，附件仍在原邮箱。
      </p>
      <form
        action={route}
        className="flex flex-wrap items-end gap-4 rounded-xl bg-white p-4"
      >
        <label>
          邮箱
          <select
            aria-label="邮箱"
            name="account"
            className="block border p-2"
            defaultValue={account}
          >
            <option value="">所有邮箱</option>
            {boxes.map((b) => (
              <option key={String(b.id)} value={String(b.id)}>
                {b.email}
              </option>
            ))}
          </select>
        </label>
        <label>
          文件夹
          <select
            aria-label="文件夹"
            name="kind"
            className="block border p-2"
            defaultValue={kind}
          >
            <option value="">所有文件夹</option>
            {Object.entries(labels).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <label>
          主题
          <input
            aria-label="主题"
            name="q"
            defaultValue={query}
            maxLength={100}
            className="block border p-2"
          />
        </label>
        <button className="rounded bg-[#493068] px-4 py-2 text-white">
          筛选邮件
        </button>
      </form>
      <div className="rounded-xl bg-white p-4">
        <p>
          共 {total} 封 · 第 {page} 页
        </p>
        {rows.map((m) => (
          <article key={String(m.id)} className="border-b border-gray-200 py-3">
            <Link
              className="break-words font-semibold"
              href={link(page, m.id)}
              prefetch={false}
              scroll={false}
            >
              {m.subject}
            </Link>
            <p className="text-sm text-gray-600">
              {formatMailTime(m.occurredAt)} ·{" "}
              {boxes.find((b) => b.id === m.accountId)?.email} ·{" "}
              {m.kind === "custom" ? m.folder : labels[m.kind] || m.folder}
            </p>
          </article>
        ))}
        {!total && <p className="py-4">没有匹配的历史邮件。</p>}
        <nav aria-label="历史邮件分页" className="mt-3 flex gap-4">
          {page > 1 && <Link href={link(page - 1)}>上一页</Link>}
          {page * size < total && <Link href={link(page + 1)}>下一页</Link>}
        </nav>
      </div>
    </main>
  );
}
