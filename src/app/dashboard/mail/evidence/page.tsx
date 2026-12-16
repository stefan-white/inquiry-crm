import MailReturn from "@/components/MailReturn";
import MailReader from "@/components/MailReader";
import { notFound, redirect } from "next/navigation";
import { getUserFromCookie } from "@/lib/auth";
import { readMailEvidence } from "@/lib/customer-mail/original-evidence";
import { formatMailTime, mailReturnPath } from "@/lib/customer-mail/original-navigation";
import { prisma } from "@/lib/prisma";
import MailEvidenceFacts from "@/components/MailEvidenceFacts";

export default async function MailEvidence({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await getUserFromCookie();
  if (!user) redirect("/login");
  const { source, id, account, generation, returnTo } = await searchParams;
  if (
    (source !== "inbox" && source !== "event") ||
    typeof id !== "string" ||
    !/^[1-9]\d{0,19}$/.test(id) || BigInt(id) > BigInt("18446744073709551615") ||
    typeof account !== "string" ||
    !/^[1-9]\d{0,19}$/.test(account) || BigInt(account) > BigInt("18446744073709551615") ||
    typeof generation !== "string" ||
    !/^\d{1,10}$/.test(generation) || Number(generation) > 4294967295
  )
    notFound();
  const data = await prisma.$transaction((tx) => readMailEvidence(tx, {
    source, id: BigInt(id), accountId: BigInt(account), userId: BigInt(user.userId), generation: Number(generation),
  }));
  if (!data) notFound();
  const back = mailReturnPath(returnTo);
  return (
    <main className="mx-auto max-w-4xl space-y-4">
      <MailReturn href={back ?? "/dashboard/mail/archive"} label={back ? "返回来源" : "返回历史邮件"} />
      <p>
        {data.kind === "index" ? "索引事件" : data.kind === "archive" ? "归档原件" : "收件原件"} ·{" "}
        <time dateTime={data.at.toISOString()}>{formatMailTime(data.at)} 北京时间</time>
      </p>
      <h1 className="text-xl font-semibold">{data.subject || "无主题"}</h1>
      {data.reason && <p>索引分类 · {data.reason}</p>}
      {"notice" in data&&data.notice&&<aside className="space-y-1 border-l-4 border-[#EE9000] bg-white p-4">
        <strong className="text-[#422874]">{data.notice.category}</strong>
        <p>{data.notice.reason}{data.notice.action}</p>
      </aside>}
      {data.kind === "index"
        ? <p>当前邮箱归档中未能核实对应原件。</p>
        : <>
          <MailEvidenceFacts mailboxAt={data.mailboxAt} dateHeader={data.dateHeader}
            attachmentCount={data.attachmentCount} attachmentDetails={data.attachmentDetails} />
          <MailReader reference={{ source, id, account, generation: Number(generation) }} body={data.body} />
        </>}
    </main>
  );
}
