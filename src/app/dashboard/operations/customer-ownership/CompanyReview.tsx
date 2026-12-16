import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Prisma } from "@/generated/prisma/client";
import { createCompanyReview, uniqueAddresses } from "@/lib/customer-mail/company-evidence";
import { emailAddress } from "@/lib/customer-mail/identity";
import { formatMailTime, withMailReturn } from "@/lib/customer-mail/original-navigation";
import { operationsAccess } from "@/lib/customer-mail/query";
import { matchCustomerAddresses } from "@/lib/customers/address-book";
import { prisma } from "@/lib/prisma";
import type { TeamUserContext } from "@/lib/team-permissions";

const path = "/dashboard/operations/customer-ownership";
const list = path + "?status=company";
const batchSize = 64;
const pageSize = 20;

async function readEvidence(userId: bigint, ids: bigint[]) {
  const contacts = await prisma.customerContact.findMany({
    where: { customerId: { in: ids }, deletedAt: null }, select: { email: true },
  });
  const customers = await prisma.customer.findMany({
    where: { id: { in: ids }, deletedAt: null }, select: { email: true },
  });
  const peers = [...new Set([...customers, ...contacts].map(row => emailAddress(row.email ?? "")).filter(Boolean))];
  const matches = await matchCustomerAddresses(prisma, peers, null);
  const addresses = uniqueAddresses(matches);
  const senders = peers.filter(peer => {
    const id = addresses.get(peer);
    return id && ids.includes(id);
  });
  const review = createCompanyReview(addresses);
  const evidence: ReturnType<typeof review> = [];
  if (!senders.length) return { evidence, scanned: 0, excluded: peers.length };
  const scope = Prisma.sql`
    FROM mail_folder_messages mail JOIN mail_accounts box ON box.id=mail.account_id AND box.user_id=mail.user_id
      AND box.archive_generation=mail.connection_version AND box.status=1 AND box.deleted_at IS NULL
    WHERE mail.user_id=${userId} AND mail.kind='inbox'
      AND LOWER(TRIM(mail.sender)) COLLATE utf8mb4_bin IN (${Prisma.join(senders)})`;
  const order = Prisma.sql`ORDER BY COALESCE(mail.mailbox_at, mail.occurred_at), mail.id`;
  const originals = await prisma.$queryRaw<{ id: bigint }[]>`SELECT mail.id ${scope} ${order}`;
  let scanned = 0;
  for (let offset = 0; offset < originals.length; offset += batchSize) {
    const batch = originals.slice(offset, offset + batchSize).map(row => row.id);
    const rows = await prisma.$queryRaw<{
      id: bigint; sender: string; recipients: string; at: Date; subject: string; text: string; messageId: string; bodyKey: string;
    }[]>`
      SELECT mail.id, mail.sender, CAST(mail.recipients AS CHAR) recipients, mail.subject,
        COALESCE(mail.mailbox_at, mail.occurred_at) at, LEFT(mail.text,65536) text,
        mail.message_id messageId, SHA2(mail.text,256) bodyKey
      ${scope} AND mail.id IN (${Prisma.join(batch)}) ${order}`;
    scanned += rows.length;
    evidence.push(...review(rows.map(row => ({ ...row, recipients: JSON.parse(row.recipients) }))));
  }
  return { evidence: evidence.reverse(), scanned, excluded: peers.length - senders.length };
}

export default async function CompanyReview({ context, customer, page }: { context: TeamUserContext; customer?: string; page?: string }) {
  if (!await operationsAccess(context)) redirect("/dashboard/operations");
  const customers = await prisma.customer.findMany({
    where: { deletedAt: null, companyName: { not: null } },
    select: { id: true, companyName: true, contactName: true, country: true, email: true },
    orderBy: [{ companyName: "asc" }, { id: "asc" }],
  });
  const groups = new Map<string, typeof customers>();
  for (const record of customers) {
    const key = record.companyName?.trim().toLowerCase();
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(record);
  }
  const entries = [...groups.values()].filter(group => group.length > 1);
  const selected = entries.find(group => group.some(record => String(record.id) === customer));
  if (customer !== undefined && !selected) notFound();
  const result = selected && await readEvidence(context.userId, selected.map(record => record.id));
  const pages = Math.max(1, Math.ceil((result?.evidence.length ?? 0) / pageSize));
  const current = typeof page === "string" && /^[1-9]\d{0,8}$/.test(page) ? Math.min(Number(page), pages) : 1;
  const pageUrl = (number: number) => list + "&customer=" + customer + (number > 1 ? "&page=" + number : "");
  const returnTo = pageUrl(current);
  const archive = (id: bigint) => withMailReturn("/dashboard/mail/archive?id=" + id, returnTo + "#mail-" + id);
  return <main className="mx-auto max-w-4xl space-y-4">
    <Link className="text-[#422874]" href={selected ? list : path}>← {selected ? "同名公司清单" : "历史客户归属核对"}</Link>
    <h1 className="text-2xl font-semibold">{selected ? selected[0].companyName : `同名公司核对（${entries.length} 组）`}</h1>
    <p className="border-l-4 border-[#EE9000] pl-3 text-sm">按登记的公司全名分组。请核对采购法人、联系人和项目范围。这里仅展示依据，档案、负责人和成交状态保持原样。</p>
    {selected && result ? <>
      <ul className="grid gap-3 sm:grid-cols-2">{selected.map(record => <li key={String(record.id)} className="rounded-lg border bg-white p-4">
        <Link prefetch={false} className="font-semibold text-[#422874]" href={`/dashboard/customers/${record.id}?${new URLSearchParams({ returnTo })}`}>
          客户档案 #{String(record.id)} · {record.contactName || "联系人待核"}</Link>
        <p className="break-words text-sm">{record.country || "国家待核"} · {record.email || "主邮箱待核"}</p>
      </li>)}</ul>
      <h2 className="text-lg font-semibold">多份档案共同参与的来信（{result.evidence.length} 封）</h2>
      <p className="text-sm text-gray-600">仅核对当前账号可读的收件。发件人和收件或抄送地址须各自唯一匹配不同档案。正文对照仅比较前 65,536 字符，时间按北京时间显示。</p>
      {result.excluded > 0 && <p role="status">{result.excluded} 个地址未能唯一匹配，未作为关联依据。</p>}
      <p className="text-sm">已检查 {result.scanned} 份发件人匹配的归档副本。</p>
      {pages > 1 && <nav aria-label="共同来信分页" className="flex gap-4 text-[#422874]">
        {current > 1 && <Link prefetch={false} href={pageUrl(current - 1)}>上一页</Link>}
        <span>第 {current} / {pages} 页</span>
        {current < pages && <Link prefetch={false} href={pageUrl(current + 1)}>下一页</Link>}
      </nav>}
      {!result.evidence.length && <p>当前范围内未找到符合条件的来信。</p>}
      <ol className="space-y-3">{result.evidence.slice((current - 1) * pageSize, current * pageSize).map(mail => <li key={String(mail.id)} id={"mail-" + mail.id} className="scroll-mt-20 space-y-2 rounded-lg border bg-white p-4">
        <p className="text-sm">{formatMailTime(mail.at)} · 发件 #{String(mail.customer)}
          {mail.recipients.map(([id, role]) => <span key={String(id)}> · {role} #{String(id)}</span>)}</p>
        <Link prefetch={false} href={archive(mail.id)} className="block break-words font-semibold text-[#422874]">原件 #{String(mail.id)} · {mail.subject || "无主题"}</Link>
        <p className="break-words text-sm leading-6">{mail.excerpt || "请打开原件核对正文。"}</p>
        {mail.quotedId && <Link prefetch={false} className="block text-sm text-[#422874]"
          href={withMailReturn("/dashboard/mail/archive?id=" + mail.quotedId, returnTo + "#mail-" + mail.id)}>
          正文包含较早来信 #{String(mail.quotedId)} 的开头 400 个字符（合并空白后）</Link>}
      </li>)}</ol>
    </> : <ul className="divide-y rounded-lg border bg-white px-4">{entries.map(group => <li key={String(group[0].id)} className="py-3">
      <Link prefetch={false} className="font-semibold text-[#422874]" href={list + "&customer=" + group[0].id}>
        {group[0].companyName} · {group.length} 份档案</Link>
      <p className="text-sm text-gray-600">{group.map(record => "#" + record.id).join("、")}</p>
    </li>)}</ul>}
  </main>;
}
