"use client";
import { useEffect, useState } from "react";
import { Drawer, Button, Alert, Pagination, Switch, Empty } from "antd";
import MailAccountFormModal from "@/app/dashboard/mail/settings/MailAccountFormModal";
type Data = {
  boxes: {
    id: string;
    email: string;
    enabled: boolean;
    status: number;
    result: string;
    sent: string;
  }[];
  events: {
    id: string;
    customer: string;
    at: string;
    title: string;
    operator: string;
  }[];
  total: number;
};
export default function SalesMail({
  user,
  close,
}: {
  user: { id: string; username: string; nickname: string };
  close: () => void;
}) {
  const api = "/api/admin/users/" + user.id + "/mailboxes",
    name = user.nickname || user.username;
  const [newBox, N] = useState(false),
    [rev, R] = useState(0),
    [page, P] = useState(1),
    [data, D] = useState<Data | null>(null),
    [error, E] = useState(""),
    [busy, B] = useState(false);
  useEffect(() => {
    const c = new AbortController();
    fetch(api + "?pageSize=10&page=" + page, { signal: c.signal })
      .then(async (r) => {
        if (!r.ok) throw Error();
        const j = await r.json();
        if (!c.signal.aborted) {
          D(j.data);
          E("");
        }
      })
      .catch(() => {
        if (!c.signal.aborted) E("读取失败，请刷新。");
      });
    return () => c.abort();
  }, [api, page, rev]);
  async function toggle(accountId: string, enabled: boolean) {
    B(true);
    try {
      const r = await fetch(api, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ accountId, enabled }),
      });
      if (!r.ok) throw Error();
      R((i) => i + 1);
    } catch {
      E("未能更改收集设置，请刷新核对。");
    } finally {
      B(false);
    }
  }
  return (
    <Drawer
      open
      title={name + " · 业务邮箱"}
      onClose={close}
      size="large"
      extra={<Button onClick={() => R((i) => i + 1)}>刷新</Button>}
    >
      <Button type="primary" onClick={() => N(true)}>
        为该业务员添加邮箱
      </Button>
      {error && <Alert title={error} type="warning" />}
      {data?.boxes.map((b) => (
        <div key={b.id} className="my-4 flex justify-between gap-2">
          <span>
            {b.email}
            {b.result === "failed" || b.result === "history_failed"
              ? " · 同步异常"
              : b.sent === "missing"
                ? " · 暂无已发送文件夹"
                : ""}
          </span>
          <Switch
            aria-label={"自动收集 " + b.email}
            checked={b.enabled}
            disabled={busy || (!b.status && !b.enabled)}
            onChange={(v) => toggle(b.id, v)}
          />
        </div>
      ))}
      <h3 className="mt-6 mb-2 text-lg font-semibold">客户邮件跟进记录</h3>
      <p className="mb-3 text-gray-600">
        按业务员汇总已关联客户的收发记录，不显示邮件正文。
      </p>
      {data?.events.map((e) => (
        <article key={e.id} className="border-b border-gray-200 py-3">
          <b>{e.customer}</b>
          <p>{e.title}</p>
          <small>
            {new Date(e.at).toLocaleString("zh-CN")} · {e.operator}
          </small>
        </article>
      ))}
      {data && !data.events.length && (
        <Empty description="暂无已匹配客户的邮件" />
      )}
      {data && (
        <Pagination
          hideOnSinglePage
          current={page}
          pageSize={10}
          total={data.total}
          onChange={P}
          showSizeChanger={false}
        />
      )}
      <MailAccountFormModal
        open={newBox}
        account={null}
        createEndpoint={api}
        ownerName={name}
        onClose={() => N(false)}
        onSuccess={() => {
          N(false);
          R((i) => i + 1);
        }}
      />
    </Drawer>
  );
}
