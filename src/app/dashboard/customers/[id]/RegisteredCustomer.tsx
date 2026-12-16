"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Alert, Button, Card, Descriptions, Empty, Space, Spin, Tag, Timeline, Typography } from "antd";
import dayjs from "dayjs";
import { customerTitle, customerNextStep, customerWorkflow, type ContactDates } from "@/lib/customers/service";
import CustomerFormModal, { type TeamOptions } from "../CustomerFormModal";
import FollowupFormModal from "./FollowupFormModal";
import CustomerMailRecords from "./CustomerMailRecords";

const { Title, Text } = Typography;

type Contact = {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  whatsapp: string | null;
  position: string | null;
  isPrimary: boolean;
};

type Customer = {
  id: string;
  customerName: string;
  companyName: string | null;
  contactName: string | null;
  email: string | null;
  phone: string | null;
  whatsapp: string | null;
  website: string | null;
  country: string | null;
  city: string | null;
  sourceChannel: string | null;
  customerSource: string | null;
  interestedProduct: string | null;
  status: string;
  followupStatus: string | null;
  nextAction: string | null;
  level: string | null;
  category: string | null;
  remark: string | null;
  nextFollowupAt: string | null;
  ownerId: string | null;
  owner: { id: string; username: string; nickname: string | null } | null;
  collaborators: Array<{ id: string; username: string; nickname: string | null }>;
  contactDates: ContactDates;
  contacts: Contact[];
};

type Followup = {
  id: string;
  followupAt: string;
  followupMethod: string | null;
  content: string | null;
  customerFeedback: string | null;
  followupResult: string | null;
  nextFollowupAt: string | null;
};

export default function RegisteredCustomer({ id, embedded = false, showMatchedFirst = false }: {
  id: string;
  embedded?: boolean;
  showMatchedFirst?: boolean;
}) {
  const router = useRouter();
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [followups, setFollowups] = useState<Followup[]>([]);
  const [teamOptions, setTeamOptions] = useState<TeamOptions | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [followupOpen, setFollowupOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      const response = await fetch(`/api/customers/${id}`, { cache: "no-store" });
      const body = await response.json();
      if (!response.ok || body.code !== 0) throw new Error("read_failed");
      if (body.data.canonicalId) {
        router.replace(`/dashboard/customers/${body.data.canonicalId}`);
        return;
      }
      setCustomer(body.data);
      const [followupResponse, teamResponse] = await Promise.all([
        fetch(`/api/followups?customerId=${id}&pageSize=50`, { cache: "no-store" }),
        fetch("/api/team/options", { cache: "no-store" }),
      ]);
      const followupBody = await followupResponse.json();
      if (followupResponse.ok && followupBody.code === 0) setFollowups(followupBody.data.list);
      const teamBody = await teamResponse.json();
      if (teamResponse.ok && teamBody.code === 0) setTeamOptions(teamBody.data);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, [id, router]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading && !customer)
    return (
      <div className="flex min-h-64 items-center justify-center">
        <Spin />
      </div>
    );
  if (failed || !customer) {
    return (
      <Alert
        type="warning"
        showIcon
        title="客户档案读取失败"
        action={<Button onClick={() => void load()}>重试</Button>}
      />
    );
  }

  const flow = customerWorkflow(customer, customer.contactDates, Boolean(customer.owner));
  const contact = customer.contactName || customer.contacts[0]?.name || null;
  const email = customer.email || customer.contacts.find((c) => c.email)?.email || null;
  const title = customerTitle(customer.companyName, customer.customerName, contact, email);
  const next = customerNextStep({
    manual: customer.nextAction,
    appointment: customer.contactDates?.nextAppointmentAt,
    status: flow.followup,
    last: customer.contactDates?.lastContactAt ?? null,
  });
  return (
    <section aria-label="客户档案">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          {!embedded && (
            <Button type="link" className="!px-0" onClick={() => router.push("/dashboard/customers?follow=全部")}>
              ← 返回客户列表
            </Button>
          )}
          {!embedded && (
            <Title level={2} className="!mb-1">
              {title}
            </Title>
          )}
          {!embedded && (
            <p className="mb-2 text-sm text-gray-600">
              {[contact, email].filter((v, i, a) => v && v !== title && a.indexOf(v) === i).join(" · ")}
            </p>
          )}
          <Space wrap>
            <Tag color="#422874">{flow.deal}</Tag>
            <Tag>{flow.followup}</Tag>
          </Space>
        </div>
        <Space>
          <Button onClick={() => setEditOpen(true)}>编辑档案</Button>
          <Button type="primary" onClick={() => setFollowupOpen(true)}>
            新增跟进
          </Button>
        </Space>
      </div>

      <Card className="mb-4">
        <Descriptions column={{ xs: 1, sm: 2 }}>
          <Descriptions.Item label="客户要什么">{customer.interestedProduct || "待确认"}</Descriptions.Item>
          <Descriptions.Item label="谁在跟">
            {customer.owner?.nickname || customer.owner?.username || "待交接"}
          </Descriptions.Item>
          <Descriptions.Item label="聊到哪">
            {customer.contactDates?.lastContactAt
              ? dayjs(customer.contactDates.lastContactAt).format("YYYY-MM-DD") + " · "
              : ""}
            {followups[0]?.followupResult || followups[0]?.content || flow.followup}
          </Descriptions.Item>
          <Descriptions.Item label="下一步">{next || "—"}</Descriptions.Item>
        </Descriptions>
      </Card>
      <CustomerMailRecords id={id} archiveOnly={embedded} showMatchedFirst={showMatchedFirst} />
      <details className="mb-4">
        <summary className="cursor-pointer">登记资料与联系方式</summary>
        <Card className="my-4">
          <Descriptions column={{ xs: 1, sm: 2 }}>
            <Descriptions.Item label="客户名称">{customer.customerName}</Descriptions.Item>
            <Descriptions.Item label="联系人">{customer.contactName || "待补充"}</Descriptions.Item>
            <Descriptions.Item label="邮箱">{customer.email || "待补充"}</Descriptions.Item>
            <Descriptions.Item label="电话">{customer.phone || customer.whatsapp || "待补充"}</Descriptions.Item>
            <Descriptions.Item label="国家 / 地区">
              {[customer.country, customer.city].filter(Boolean).join(" · ") || "待补充"}
            </Descriptions.Item>
            <Descriptions.Item label="来源">
              {customer.customerSource || customer.sourceChannel || "未记录"}
            </Descriptions.Item>
            {customer.website && (
              <Descriptions.Item label="网站">
                <a href={customer.website} target="_blank" rel="noreferrer">
                  {customer.website}
                </a>
              </Descriptions.Item>
            )}
          </Descriptions>
          {customer.remark && <p className="mt-4 whitespace-pre-wrap text-gray-600">{customer.remark}</p>}
        </Card>
        <Card title="联系人" className="mb-4">
          {customer.contacts.length ? (
            customer.contacts.map((contact) => (
              <div key={contact.id} className="border-b border-gray-100 py-2 last:border-0">
                <Space wrap>
                  <Text strong>{contact.name}</Text>
                  {contact.isPrimary && <Tag color="#422874">主要联系人</Tag>}
                  <Text type="secondary">
                    {[contact.position, contact.email, contact.phone, contact.whatsapp].filter(Boolean).join(" · ")}
                  </Text>
                </Space>
              </div>
            ))
          ) : (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无联系人" />
          )}
        </Card>
      </details>

      <details className="mb-4">
        <summary className="cursor-pointer">人工跟进记录</summary>
        <Card title="人工跟进" extra={<Button onClick={() => setFollowupOpen(true)}>新增跟进</Button>}>
          {followups.length ? (
            <Timeline
              items={followups.map((item) => ({
                children: (
                  <div>
                    <Text strong>
                      {dayjs(item.followupAt).format("YYYY-MM-DD HH:mm")} · {item.followupMethod || "人工跟进"}
                    </Text>
                    {item.content && <p className="mb-1 whitespace-pre-wrap">{item.content}</p>}
                    {item.customerFeedback && <p className="mb-1 text-gray-600">客户反馈：{item.customerFeedback}</p>}
                    {item.followupResult && <Tag>{item.followupResult}</Tag>}
                    {item.nextFollowupAt && (
                      <Text type="secondary"> 下次：{dayjs(item.nextFollowupAt).format("YYYY-MM-DD HH:mm")}</Text>
                    )}
                  </div>
                ),
              }))}
            />
          ) : (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无人工跟进记录" />
          )}
        </Card>
      </details>
      <CustomerFormModal
        open={editOpen}
        customer={customer}
        teamOptions={teamOptions}
        onClose={() => setEditOpen(false)}
        onSuccess={() => {
          setEditOpen(false);
          void load();
        }}
      />
      <FollowupFormModal
        open={followupOpen}
        customerId={id}
        customerName={customer.customerName}
        onClose={() => setFollowupOpen(false)}
        onSuccess={() => {
          setFollowupOpen(false);
          void load();
        }}
      />
    </section>
  );
}
