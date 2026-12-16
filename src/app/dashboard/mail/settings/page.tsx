"use client";

import { useCrmRead } from "@/hooks/use-crm-read";
import ReadFailure from "@/components/ReadFailure";

import { useState } from "react";
import { type TableColumnsType, App, Table, Button, Tag, Space, Card, Popconfirm } from "antd";
import {
  PlusOutlined,
  DeleteOutlined,
  EditOutlined,
  ApiOutlined,
} from "@ant-design/icons";
import dayjs from "dayjs";
import Link from "next/link";
import MailAccountFormModal from "./MailAccountFormModal";
import CollectionPanel from "../../CollectionPanel";

interface MailAccount {
  id: string;
  email: string;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  status: number;
  lastSyncAt: string | null;
  createdAt: string;
}

export default function MailSettingsPage() {
  const { message } = App.useApp();
  const [accounts, setAccounts] = useState<MailAccount[]>([]);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<MailAccount | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);

  const { loading, failed, refresh: fetchAccounts } = useCrmRead<MailAccount[]>("/api/mail/accounts", setAccounts);

  const handleDelete = async (id: string) => {
    const res = await fetch(`/api/mail/accounts/${id}`, { method: "DELETE" });
    const data = await res.json();
    if (data.code === 0) {
      message.success("删除成功");
      fetchAccounts();
    } else {
      message.error(data.message);
    }
  };

  const handleTest = async (id: string) => {
    setTestingId(id);
    try {
      const res = await fetch(`/api/mail/accounts/${id}/test`, {
        method: "POST",
      });
      const data = await res.json();
      if (data.code === 0) {
        message.success("连接测试成功");
      } else {
        message.error(data.message);
      }
    } catch {
      message.error("连接测试失败");
    } finally {
      setTestingId(null);
    }
  };

  const columns: TableColumnsType<MailAccount> = [
    {
      title: "邮箱地址",
      dataIndex: "email",
      render: (text: string, record) => (
        <div className="break-all"><span className="font-medium">{text}</span><small className="mt-1 block text-[13px] leading-6 text-[var(--crm-muted)] md:hidden">{record.imapHost}:{record.imapPort} · {record.imapSecure ? "SSL" : "无 SSL"} · {record.status === 1 ? "已启用" : "禁用"}<br/>上次同步 · {record.lastSyncAt ? dayjs(record.lastSyncAt).format("YYYY-MM-DD HH:mm") : "从未同步"}</small></div>
      ),
    },
    {
      title: "IMAP 服务器",
      responsive: ["md"],
      dataIndex: "imapHost",
      render: (text: string, record: MailAccount) =>
        `${text}:${record.imapPort}`,
    },
    {
      title: "SSL",
      responsive: ["md"],
      dataIndex: "imapSecure",
      render: (v: boolean) =>
        v ? <Tag className="!border-[#ddd5ee] !bg-[#f3effa] !text-[#422874]">开启</Tag> : <Tag>关闭</Tag>,
    },
    {
      title: "状态",
      responsive: ["md"],
      dataIndex: "status",
      render: (s: number) =>
        s === 1 ? (
          <Tag className="!border-0 !text-[#422874] !bg-[#f3effa]">已启用</Tag>
        ) : (
          <Tag color="red">禁用</Tag>
        ),
    },
    {
      title: "上次收件箱同步",
      responsive: ["md"],
      dataIndex: "lastSyncAt",
      render: (t: string | null) =>
        t ? dayjs(t).format("YYYY-MM-DD HH:mm") : "从未同步",
    },
    {
      title: "操作",
      key: "action",
      render: (_: unknown, record: MailAccount) => (
        <Space wrap size="small">
          <Link className="whitespace-nowrap" href={"/dashboard/mail/archive?account="+record.id}>历史邮件</Link>
          <Button
            type="link"
            size="small"
            icon={<ApiOutlined />}
            loading={testingId === record.id}
            onClick={() => handleTest(record.id)}
          >
            测试
          </Button>
          <Button
            type="link"
            size="small"
            aria-label="编辑邮箱" icon={<EditOutlined />}
            onClick={() => {
              setEditingAccount(record);
              setModalOpen(true);
            }}
          />
          <Popconfirm
            title="确定删除该邮箱？"
            onConfirm={() => handleDelete(record.id)}
          >
            <Button type="link" size="small" aria-label="删除邮箱" icon={<DeleteOutlined />} danger />
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <div className="grid min-w-0 gap-[18px]">
      <div className="flex items-center justify-between">
        <h1>邮箱设置</h1>
        <Button
          type="primary"
          aria-label="添加邮箱"
          icon={<PlusOutlined />}
          onClick={() => {
            setEditingAccount(null);
            setModalOpen(true);
          }}
        >
          添加邮箱
        </Button>
      </div>

      <CollectionPanel />

      {failed ? <ReadFailure label="邮箱列表" retry={fetchAccounts} /> : (
      <Card title="邮箱账户" className="min-w-0" data-view="mail-accounts">
        <Table scroll={{ x: "max-content" }}
          dataSource={accounts}
          columns={columns}
          rowKey="id"
          loading={loading}
          pagination={false}
        />
      </Card>
      )}

      <MailAccountFormModal
        open={modalOpen}
        account={editingAccount}
        onClose={() => {
          setModalOpen(false);
          setEditingAccount(null);
        }}
        onSuccess={() => {
          setModalOpen(false);
          setEditingAccount(null);
          fetchAccounts();
        }}
      />
    </div>
  );
}
