"use client";

import Link from "next/link";
import { ArrowLeftOutlined } from "@ant-design/icons";
import styles from "@/components/MailReader.module.css";
import { use, useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Alert, Button, Card, Descriptions, List, Spin, Typography } from "antd";
import { formatMailTime, mailReturnPath, withMailReturn } from "@/lib/customer-mail/original-navigation";
import MailReturn from "@/components/MailReturn";
import MailReader from "@/components/MailReader";
import MailEvidenceFacts from "@/components/MailEvidenceFacts";

const { Title, Text } = Typography;

type MailMessage = {
  id: string;
  accountId: string;
  generation: number;
  accountEmail: string | null;
  customer: { id: string; name: string } | null;
  fromAddress: string;
  fromName: string | null;
  toAddress: unknown;
  ccAddress: unknown;
  subject: string | null;
  body: string;
  receivedAt: string;
  deliveryAt: string | null;
  dateHeader: string | null;
  attachmentCount: number | null;
  attachmentDetails: unknown;
  isRead: number;
  recentConversationMessages: Array<{ id: string; subject: string | null; receivedAt: string; isRead: number }>;
};

function addresses(value: unknown) {
  if (!Array.isArray(value)) return "";
  return value
    .flatMap((item) => item && typeof item === "object" && "address" in item ? [String(item.address)] : [])
    .join("、");
}

export default function MailMessagePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const back = mailReturnPath(useSearchParams().get("returnTo"));
  const [mail, setMail] = useState<MailMessage | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      const response = await fetch(`/api/mail/messages/${id}`, { cache: "no-store" });
      const body = await response.json();
      if (!response.ok || body.code !== 0) throw new Error("read_failed");
      setMail(body.data);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading && !mail) return <div className="flex min-h-64 items-center justify-center"><Spin /></div>;
  if (failed || !mail) return <Alert type="warning" showIcon title="邮件原件读取失败" action={<Button onClick={() => void load()}>重试</Button>} />;

  return (
    <section aria-label="收件原件">
      {back ? <MailReturn href={back} label="返回来源" />
        : <button type="button" className={styles.back} onClick={() => router.back()}><ArrowLeftOutlined aria-hidden />返回</button>}
      <Title level={2}>{mail.subject || "（无主题）"}</Title>
      <Card className="mb-4">
        <Descriptions column={1}>
          <Descriptions.Item label="收件邮箱">{mail.accountEmail || "未知邮箱"}</Descriptions.Item>
          <Descriptions.Item label="发件人">{mail.fromName ? `${mail.fromName} <${mail.fromAddress}>` : mail.fromAddress}</Descriptions.Item>
          <Descriptions.Item label="收件人">{addresses(mail.toAddress) || "未记录"}</Descriptions.Item>
          {addresses(mail.ccAddress) && <Descriptions.Item label="抄送">{addresses(mail.ccAddress)}</Descriptions.Item>}
          <Descriptions.Item label="邮件记录时间"><time dateTime={mail.receivedAt}>{formatMailTime(mail.receivedAt)} 北京时间</time></Descriptions.Item>
          {mail.customer && (
            <Descriptions.Item label="关联客户"><Link href={`/dashboard/customers/${mail.customer.id}`}>{mail.customer.name}</Link></Descriptions.Item>
          )}
        </Descriptions>
      </Card>
      <Card className="mb-4">
        <MailEvidenceFacts mailboxAt={mail.deliveryAt} dateHeader={mail.dateHeader}
          attachmentCount={mail.attachmentCount} attachmentDetails={mail.attachmentDetails} />
        <MailReader reference={{ source: "inbox", id: mail.id, account: mail.accountId, generation: mail.generation }}
          body={mail.body} />
      </Card>
      <Card title="同一主题的最近来信">
        <List
          dataSource={mail.recentConversationMessages}
          locale={{ emptyText: "没有其他来信" }}
          renderItem={(item) => (
            <List.Item>
              <Link href={back ? withMailReturn(`/dashboard/mail/${item.id}`, back) : `/dashboard/mail/${item.id}`}>{item.subject || "（无主题）"}</Link>
              <Text type="secondary">{formatMailTime(item.receivedAt)}</Text>
            </List.Item>
          )}
        />
      </Card>
    </section>
  );
}
