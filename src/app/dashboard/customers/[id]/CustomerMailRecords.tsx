"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { Alert, Button, Card, Empty, Pagination, Segmented, Spin } from "antd";
import { formatMailTime, withMailReturn } from "@/lib/customer-mail/original-navigation";

type Event = { id: string; title: string; content: string; occurredAt: string; originalHref: string | null };

export default function CustomerMailRecords({ id, archiveOnly = false, showMatchedFirst = false }: {
  id: string;
  archiveOnly?: boolean;
  showMatchedFirst?: boolean;
}) {
  const pathname = usePathname();
  const search = useSearchParams();
  const savedChannel = search.get("mailView");
  const activeState = savedChannel === "archive" ? archiveOnly : !archiveOnly && (savedChannel === "mail" || savedChannel === "matched");
  const savedPage = activeState ? Number(search.get("mailPage")) : 1;
  const [page, setPage] = useState(Number.isSafeInteger(savedPage) && savedPage > 0 && savedPage <= 100000 ? savedPage : 1);
  const [channel, setChannel] = useState<"mail" | "matched">(
    savedChannel === "mail" || savedChannel === "matched" ? savedChannel : showMatchedFirst ? "matched" : "mail",
  );
  const [revision, setRevision] = useState(0);
  const [data, setData] = useState<{ list: Event[]; total: number } | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setData(null);
    setError(false);
    fetch(`/api/customers/${id}/activities?channel=${archiveOnly ? "archive" : channel}&pageSize=10&page=${page}`, {
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("read_failed");
        const body = await response.json();
        if (!controller.signal.aborted) setData(body.data);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true);
      });
    return () => controller.abort();
  }, [id, page, revision, archiveOnly, channel]);

  if (archiveOnly && !error && !data?.total && !activeState) return null;
  const returnQuery = new URLSearchParams(search.toString());
  returnQuery.set("mailView", archiveOnly ? "archive" : channel);
  returnQuery.set("mailPage", String(page));
  const anchor = archiveOnly ? "customer-mail-archive" : "customer-mail-records";
  const returnTo = pathname + "?" + returnQuery + "#" + anchor;

  return (
    <Card
      id={anchor}
      role="region"
      aria-label="客户邮件往来"
      className="mb-4"
      title={archiveOnly ? "已核实的历史询盘原件" : "客户邮件往来"}
    >
      {!archiveOnly && <>
        <Segmented<"mail" | "matched"> aria-label="邮件记录来源" value={channel} options={[
          { value: "mail", label: "已登记往来" }, { value: "matched", label: "自动匹配往来" },
        ]} onChange={value => { setChannel(value); setPage(1); }} />
        {channel === "matched" && <p className="my-2 text-sm">按业务员绑定邮箱与客户联系人唯一匹配。相同邮件的多个副本合并显示。</p>}
      </>}
      {error ? (
        <Alert type="warning" title="邮件记录读取失败" action={<Button onClick={() => setRevision((value) => value + 1)}>重试</Button>} />
      ) : !data ? (
        <Spin />
      ) : data.list.length ? (
        <>
          {data.list.map((event) => (
            <article className="border-b border-gray-200 py-2" key={event.id}>
              <strong>{event.title}</strong>
              <p><time dateTime={event.occurredAt}>{formatMailTime(event.occurredAt)} 北京时间</time> · {event.content}</p>
              {event.originalHref ? <Link href={withMailReturn(event.originalHref, returnTo)} prefetch={false}>
                {event.originalHref.includes("source=event") ? "查看邮件依据" : "查看原件"}
              </Link> : <small>当前账号无可打开的原件</small>}
            </article>
          ))}
          <Pagination
            hideOnSinglePage
            current={page}
            total={data.total}
            pageSize={10}
            showSizeChanger={false}
            onChange={setPage}
          />
        </>
      ) : (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无已匹配的往来邮件" />
      )}
    </Card>
  );
}
